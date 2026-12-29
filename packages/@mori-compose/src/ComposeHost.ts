/**
 * Serves a directory of composite notebooks as one project of a core host.
 *
 * A composite notebook is a notebook whose cells run in different engines and form one
 * reactive graph. Each cell names its engine on its first line, such as `%%sql` or
 * `%%js`, and the composite evaluates each engine's cells in private notebooks on that
 * engine's host, so a stock client sees one notebook whose freshness crosses engines.
 *
 * Every file under the root whose first line is the composite signature is a notebook,
 * whatever its extension. Creating, renaming, moving, saving, and deleting a notebook
 * change its file, and each change resolves the path inside the root again and refuses
 * symbolic links. A save writes a temporary file beside the document and renames it
 * into place, and asks the client to reload or overwrite when the file changed since
 * the host read or wrote it. Deleting a notebook removes its file only while it is the
 * file the host last created, read, or wrote there, so a file another program put at
 * the path stays.
 *
 * The host owns an instance directory under `$XDG_STATE_HOME/mori/compose` for its
 * spool and its engines' files, removes it when its scope closes, and removes the
 * directories of earlier processes that have exited.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { ComposeHost, Engines } from "@mori/compose";
 *
 * const host = ComposeHost.layer({
 *   root: "notebooks",
 *   engines: Engines.engines,
 * });
 * const app = Http.toWebHandler(host, { token: "secret" });
 * ```
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Discovery from "@mori/core/Discovery";
import * as Files from "@mori/core/Files";
import * as FileHost from "@mori/core/FileHost";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Ids from "@mori/core/Ids";
import * as Guides from "./Guide.ts";
import * as Protocol from "@mori/core/Protocol";
import type { Duration } from "effect";
import { Effect, Layer, Predicate, Schema } from "effect";
import type { Grant } from "./Sources.ts";
import * as Sources from "./Sources.ts";
import * as Coordinator from "./Coordinator.ts";
import type * as Engine from "@mori/core/Engine";
import * as Engines from "./internal/engines.ts";
import * as Format from "./Format.ts";
import * as Spool from "./Spool.ts";

/** Where a composite host keeps its notebooks and how it runs them. */
export type { Grant } from "./Sources.ts";

export interface Options {
  /**
   * Source notebooks on other hosts that may publish linked values into this host. The
   * host's own composite notebooks may always link each other.
   */
  readonly grants?: ReadonlyArray<Grant> | undefined;
  /**
   * The most links a linked value may have crossed, counting each composite it passed
   * through. A sample past the bound fails its link with `link-cycle`. Defaults to 8.
   */
  readonly linkDepth?: number | undefined;
  /**
   * The longest a link waits for its source at a time, as for a run of it to finish or
   * for a value to arrive. The link then fails, naming what it waited for. Defaults to
   * five minutes.
   */
  readonly linkTimeout?: Duration.Input | undefined;
  /** The directory of composite documents, which must exist. */
  readonly root: string;
  /**
   * The engines cells can name. An engine whose program is not installed, such as
   * Rscript for `r`, is left out, and Python runs only with {@link Options.python}.
   */
  readonly engines: ReadonlyArray<Engine.Engine>;
  /** How to run `%%python` cells: the marimo checkout whose `marimo edit` runs them. */
  readonly python?: Engines.PythonOptions | undefined;
  /**
   * Whether running a cell runs the cells that read from it, across engines. Defaults
   * to `autorun`.
   */
  readonly onCellChange?: "autorun" | "lazy" | undefined;
  /** The directory that holds instance directories. Defaults to `$XDG_STATE_HOME/mori/compose`. */
  readonly state?: string | undefined;
}

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({
    detail: Predicate.isError(cause) ? cause.message : String(cause),
  });

const Owner = Schema.Struct({ pid: Schema.Number, started_at: Schema.String });

/** When a process started, as `ps` reports it, or null when `ps` cannot tell. */
const startedAtOf = (pid: number) =>
  new Promise<number | null>((resolve) => {
    NodeChildProcess.execFile(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 1000 },
      (error, stdout) => {
        const time = Date.parse(`${stdout.trim()} UTC`);

        resolve(error || !Number.isFinite(time) ? null : time);
      },
    );
  });

/**
 * Whether the process `owner` names has exited. Another process may have taken its id,
 * which started at another time. A process whose start `ps` cannot tell counts as the
 * owner, since a directory that stays costs less than one taken from a running host.
 */
async function exited(owner: typeof Owner.Type) {
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if (Predicate.hasProperty(error, "code") && error.code === "ESRCH") {
      return true;
    }
  }

  const started = await startedAtOf(owner.pid);

  return started !== null && Math.abs(started - Date.parse(owner.started_at)) > 1000;
}

/**
 * Removes instance directories whose owning process has exited. One the disk does not
 * let go of yet is left to the next host that starts.
 */
async function sweep(base: string) {
  for (const entry of await NodeFs.readdir(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }

    const directory = NodePath.join(base, entry.name);
    const text = await Files.read(directory, "owner.json").then(
      (found) => found?.text ?? null,
      () => null,
    );
    const owner =
      text === null
        ? undefined
        : Schema.decodeUnknownOption(Schema.fromJsonString(Owner))(text);

    if (owner?._tag === "Some" && (await exited(owner.value))) {
      await NodeFs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/** Creates this process's instance directory, removed when the scope closes. */
const instance = (state: string | undefined) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const base =
        state ??
        NodePath.join(NodePath.dirname(Discovery.stateDir()), "mori", "compose");
      const started = yield* Discovery.startedAt;

      return yield* Effect.tryPromise({
        try: async () => {
          await NodeFs.mkdir(base, { recursive: true, mode: 0o700 });
          const real = await NodeFs.realpath(base);

          await sweep(real);
          const directory = NodePath.join(real, Ids.make("i"));

          await NodeFs.mkdir(directory, { mode: 0o700 });
          await Files.create(
            directory,
            "owner.json",
            JSON.stringify({ pid: process.pid, started_at: started }),
          );

          return directory;
        },
        catch: internal,
      });
    }),
    (directory) =>
      Effect.promise(() => NodeFs.rm(directory, { recursive: true, force: true })),
  );

/** Builds a host whose project serves the composite documents under `options.root`. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const directory = yield* instance(options.state);
  const spool = yield* Spool.make({ directory: NodePath.join(directory, "spool") });
  const root = yield* Effect.tryPromise({
    try: () => NodeFs.realpath(options.root),
    catch: internal,
  });
  const python = options.python;
  const languages = new Map(
    options.engines.map(({ kind, language }) => [kind, language]),
  );
  const declared = yield* Effect.forEach(options.engines, (declaration) =>
    declaration.load === undefined
      ? Effect.succeed(
          declaration.kind === "python" && python !== undefined
            ? Engines.python(declaration, python)
            : undefined,
        )
      : Engines.embed(declaration),
  );
  const running = declared.flatMap((engine) =>
    engine === undefined || "hint" in engine ? [] : [engine],
  );
  const missing = new Map(
    declared.flatMap((engine) =>
      engine !== undefined && "hint" in engine ? [[engine.kind, engine.hint]] : [],
    ),
  );
  const engines = yield* Effect.forEach(running, (engine) =>
    Effect.map(
      engine.launch({
        root,
        directory: NodePath.join(directory, "engines", engine.kind),
        spool: spool.engine,
        files: spool.files,
      }),
      (connection) => ({ engine, connection }),
    ),
  );
  const host = yield* Host.make({
    operations: Host.operationsOf(Coordinator.commandsOf(engines)),
    guides: [Guides.guide(running), ...running.map((engine) => engine.guide)],
  });
  // Composite notebooks link each other through the host's own API, served in process
  // to a token only the host holds, as any granted source is.
  const token = Ids.make("own");
  /** Names this host's cells in the ancestry of values that cross links. */
  const instanceId = Ids.make("host");
  const api = yield* Effect.acquireRelease(
    Effect.map(Effect.context<never>(), (context) =>
      Http.toWebHandler(Layer.succeed(Host.Service, host), { token, context }),
    ),
    (handler) => Effect.promise(() => handler.dispose()),
  );
  const own: Sources.Own = {
    name: "mori-compose",
    waits: Sources.waitList(),
    url: "http://127.0.0.1/api/marimo/v1",
    token,
    root,
    fetch: (input, init) => {
      const request = new Request(input, init);
      const headers = new Headers(request.headers);

      headers.set("host", "127.0.0.1");

      return api.handler(new Request(request, { headers }), {
        remoteAddress: "127.0.0.1",
        localPort: 80,
      });
    },
  };
  yield* FileHost.serve({
    host,
    project: "compose",
    root,
    formats: [Format],
    cells: [],
    backend: (ctx, save) =>
      Coordinator.make({
        languages,
        missing,
        // The coordinator publishes engine markers before asking the private Python
        // host to analyze them, so browsing the catalog needs no Python process.
        engines: engines.map(({ engine, connection }) =>
          engine.kind === "python" && "open" in connection
            ? {
                engine,
                connection: {
                  operations: connection.operations,
                  open: (options) =>
                    Effect.andThen(
                      ctx.awaitUse ?? Effect.void,
                      connection.open(options),
                    ),
                },
              }
            : { engine, connection },
        ),
        grants: options.grants,
        own,
        instance: instanceId,
        linkDepth: options.linkDepth,
        linkTimeout: options.linkTimeout,
        root,
        spool,
        onCellChange: options.onCellChange ?? "autorun",
        save,
      })(ctx),
  });

  return host;
});

/** Provides a core host serving the composite documents under `options.root`. */
export const layer = (
  options: Options,
): Layer.Layer<Host.Service, Protocol.Problems.InternalProblem> =>
  Layer.effect(Host.Service, make(options));
