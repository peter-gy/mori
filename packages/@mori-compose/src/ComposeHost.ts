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
import type * as Backend from "@mori/core/Backend";
import * as Discovery from "@mori/core/Discovery";
import * as Files from "@mori/core/Files";
import * as FileStore from "@mori/core/FileStore";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Ids from "@mori/core/Ids";
import * as Guides from "./Guide.ts";
import * as Protocol from "@mori/core/Protocol";
import { Features } from "@mori/sql/host";
import { Effect, Layer, Predicate, Schema } from "effect";
import type { Grant } from "./Sources.ts";
import type * as Sources from "./Sources.ts";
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

/** The operations a composite host offers. */
export const operations = [
  ...Host.operations.filter(
    (operation) => operation !== "runtime.execute" && operation !== "notebook.open",
  ),
  "mori.sql.selection",
  "mori.binding.commit",
  "mori.value.read",
];

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({
    detail: Predicate.isError(cause) ? cause.message : String(cause),
  });

/**
 * Every composite document under `root` with the text and file it held when found,
 * the files it could not read, and whether the scan stopped early.
 */
async function discover(root: string) {
  const found: Array<{
    readonly path: string;
    readonly text: string;
    readonly file: Files.Identity;
  }> = [];
  const failures: Array<string> = [];
  let files = 0;
  let partial = false;

  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 16) {
      partial = true;

      return;
    }

    const entries = await NodeFs.readdir(directory, { withFileTypes: true });

    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (
        entry.name.startsWith(".") ||
        entry.name === "node_modules" ||
        Files.reserved(entry.name)
      ) {
        continue;
      }

      const path = NodePath.join(directory, entry.name);

      if (entry.isDirectory()) {
        await visit(path, depth + 1);
      } else if (entry.isFile()) {
        if (++files > 10_000) {
          partial = true;

          return;
        }

        const relative = NodePath.relative(root, path);
        const document = await Files.read(root, relative, Format.isDocument).catch(
          (error: unknown) => {
            failures.push(
              `${relative}: ${Predicate.isError(error) ? error.message : String(error)}`,
            );

            return null;
          },
        );

        if (document !== null) {
          found.push({ path: relative, ...document });
        }
      }
    }
  };

  await visit(root, 0);

  return { found, failures, partial };
}

const Owner = Schema.Struct({ pid: Schema.Number, started_at: Schema.String });

/** When a process started, as `ps` reports it, or null when it is not running. */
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

/** Removes instance directories whose owning process has exited. */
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

    if (owner === undefined || owner._tag === "None") {
      continue;
    }

    const started = await startedAtOf(owner.value.pid);

    if (
      started === null ||
      Math.abs(started - Date.parse(owner.value.started_at)) > 1000
    ) {
      await NodeFs.rm(directory, { recursive: true, force: true });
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
  const running = (yield* Effect.forEach(options.engines, (declaration) =>
    declaration.load === undefined
      ? Effect.succeed(
          declaration.kind === "python" && python !== undefined
            ? Engines.python(declaration, python)
            : undefined,
        )
      : Engines.embed(declaration),
  )).filter((engine) => engine !== undefined);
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
    operations,
    features: [Features.sql],
    guides: [Guides.guide, ...running.map((engine) => engine.guide)],
  });
  const projectId = Protocol.Schemas.ProjectId.make("compose");
  // Composite notebooks link each other through the host's own API, served in process
  // to a token only the host holds, as any granted source is.
  const token = Ids.make("own");
  /** Names this host's cells in the ancestry of values that cross links. */
  const instanceId = Ids.make("host");
  const api = yield* Effect.acquireRelease(
    Effect.sync(() => Http.toWebHandler(Layer.succeed(Host.Service, host), { token })),
    (handler) => Effect.promise(() => handler.dispose()),
  );
  const own: Sources.Own = {
    name: "mori-compose",
    waits: [],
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
  const store = yield* FileStore.make({ host, root, format: Format, cells: [] });

  const backend: Backend.Make = (ctx) =>
    Coordinator.make({
      // The coordinator publishes engine markers before asking the private Python
      // host to analyze them, so browsing the catalog needs no Python process.
      engines: engines.map(({ engine, connection }) =>
        engine.kind === "python" && "open" in connection
          ? {
              engine,
              connection: {
                open: (options) =>
                  Effect.andThen(ctx.awaitUse ?? Effect.void, connection.open(options)),
              },
            }
          : { engine, connection },
      ),
      grants: options.grants,
      own,
      instance: instanceId,
      linkDepth: options.linkDepth,
      root,
      spool,
      onCellChange: options.onCellChange ?? "autorun",
      save: store.save(ctx.notebookId),
    })(ctx);

  /** Registers the document discovery read at `relative`, from the text it verified. */
  const register = Effect.fnUntraced(function* (
    relative: string,
    text: string,
    file: Files.Identity,
  ) {
    const contents = yield* Effect.try({
      try: () => Format.decode(text),
      catch: (cause) =>
        internal(
          relative + ": " + (Predicate.isError(cause) ? cause.message : String(cause)),
        ),
    });

    yield* host
      .registerNotebook({
        projectId,
        name: NodePath.basename(relative),
        path: relative,
        saved: true,
        cells: contents.cells,
        appConfig: contents.appConfig,
        backend,
      })
      .pipe(
        Effect.mapError((cause) =>
          internal(
            relative +
              ": " +
              (Predicate.isTagged(cause, "BackendError")
                ? cause.message
                : cause.detail),
          ),
        ),
      );
    store.own(relative, text, file);
  });

  const project: Protocol.Project = {
    id: projectId,
    name: NodePath.basename(root),
    root,
    status: "indexed",
    message: null,
    operations: ["notebook.create"],
  };

  const projectOptions: Host.ProjectOptions = {
    backend,
    create: store.create,
    update: store.update,
    delete: store.delete,
  };

  yield* host.addProject(project, projectOptions);

  const scanned = yield* Effect.tryPromise({
    try: () => discover(root),
    catch: internal,
  });
  const failures = [...scanned.failures];

  for (const document of scanned.found) {
    const registered = yield* register(
      document.path,
      document.text,
      document.file,
    ).pipe(Effect.result);

    if (registered._tag === "Failure") {
      failures.push(registered.failure.detail ?? document.path);
    }
  }

  if (failures.length > 0 || scanned.partial) {
    yield* host.addProject(
      {
        ...project,
        status: "partial",
        message: [
          ...failures,
          ...(scanned.partial ? ["The scan stopped at 16 levels or 10,000 files"] : []),
        ].join("\n"),
      },
      projectOptions,
    );
  }

  return host;
});

/** Provides a core host serving the composite documents under `options.root`. */
export const layer = (
  options: Options,
): Layer.Layer<Host.Service, Protocol.Problems.InternalProblem> =>
  Layer.effect(Host.Service, make(options));
