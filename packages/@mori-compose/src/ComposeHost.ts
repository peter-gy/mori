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
 *   engines: [Engines.sql(), Engines.js()],
 * });
 * const app = Http.toWebHandler(host, { token: "secret" });
 * ```
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Backend from "@mori/core/Backend";
import * as Discovery from "@mori/core/Discovery";
import * as Document from "@mori/core/Document";
import * as Files from "@mori/core/Files";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Layer, Predicate, Schema, Semaphore } from "effect";
import type { Grant } from "./Sources.ts";
import type * as Sources from "./Sources.ts";
import * as Coordinator from "./Coordinator.ts";
import type * as Engines from "./Engines.ts";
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
  /** The engines cells can name. */
  readonly engines: ReadonlyArray<Engines.Engine>;
  /**
   * Whether running a cell runs the cells that read from it, across engines. Defaults
   * to `autorun`.
   */
  readonly onCellChange?: "autorun" | "lazy" | undefined;
  /** The directory that holds instance directories. Defaults to `$XDG_STATE_HOME/mori/compose`. */
  readonly state?: string | undefined;
}

/** The operations a composite host offers: every one but scratch execution and `open`. */
export const operations = [
  ...Host.operations.filter(
    (operation) => operation !== "runtime.execute" && operation !== "notebook.open",
  ),
  "mori.value.read",
];

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({
    detail: Predicate.isError(cause) ? cause.message : String(cause),
  });

const backendError = (cause: unknown) =>
  new Backend.BackendError({
    message: Predicate.isError(cause) ? cause.message : String(cause),
  });

const errorCode = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") ? cause.code : undefined;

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
      if (entry.name.startsWith(".") || entry.name === "node_modules") {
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

/** Asks whether to reload or overwrite a document file that changed or was deleted. */
const changed = (path: string, gone: boolean) =>
  new Protocol.Problems.DecisionRequiredProblem({
    detail: gone
      ? "The notebook file was deleted since it was read."
      : "The notebook file changed on disk since it was read.",
    decisions: [
      {
        id: "file",
        prompt: "Resolve the change to " + path,
        options: gone
          ? [{ id: "overwrite", label: "Save this revision as the file" }]
          : [
              { id: "reload", label: "Reload the file" },
              { id: "overwrite", label: "Save this revision over it" },
            ],
      },
    ],
  });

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
  const engines = yield* Effect.forEach(options.engines, (engine) =>
    Effect.map(
      engine.launch({
        directory: NodePath.join(directory, "engines", engine.kind),
        spool: spool.engine,
        files: spool.files,
      }),
      (connection) => ({ engine, connection }),
    ),
  );
  const host = yield* Host.make({ operations });
  const root = yield* Effect.tryPromise({
    try: () => NodeFs.realpath(options.root),
    catch: internal,
  });
  const projectId = Protocol.Schemas.ProjectId.make("compose");
  // Composite notebooks link each other through the host's own API, served in process
  // to a token only the host holds, as any granted source is.
  const token = Ids.make("own");
  const api = yield* Effect.acquireRelease(
    Effect.sync(() => Http.toWebHandler(Layer.succeed(Host.Service, host), { token })),
    (handler) => Effect.promise(() => handler.dispose()),
  );
  const own: Sources.Own = {
    name: "mori-compose",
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
  /** The text each document file last had when the host read or wrote it, by path. */
  const known = new Map<string, string>();
  /** Where moved notebooks are now, before the catalog publishes the move. */
  const paths = new Map<string, string>();
  /** The file the store gave each notebook, and the deletions it still owes. */
  const ledger = Files.ledger();
  const changes = yield* Semaphore.make(1);
  const location = (notebookId: string) =>
    paths.get(notebookId) ?? host.record(notebookId)?.path ?? null;

  const save =
    (notebookId: () => string): Backend.Backend["save"] =>
    (document, decisions) =>
      Effect.gen(function* () {
        const path = location(notebookId());

        if (path === null) {
          return;
        }

        const text = Format.encode({
          cells: [...document.cells.values()].map(Document.cellInput),
          appConfig: document.appConfig,
        });
        const result = yield* Effect.tryPromise({
          try: () => Files.save(root, path, text, known.get(path), decisions["file"]),
          catch: backendError,
        });

        if (result.kind === "conflict") {
          return yield* changed(path, result.gone);
        }

        if (result.kind === "reloaded") {
          const contents = yield* Effect.try({
            try: () => Format.decode(result.text),
            catch: backendError,
          });

          known.set(path, result.text);
          ledger.refresh(path, result.file);

          return { cells: contents.cells, appConfig: contents.appConfig };
        }

        ledger.refresh(path, result.file);
        known.set(path, result.text);
      }).pipe(changes.withPermits(1));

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
      path: () => {
        const path = location(ctx.notebookId);

        return path === null ? null : NodePath.resolve(root, path);
      },
      linkDepth: options.linkDepth,
      root,
      spool,
      onCellChange: options.onCellChange ?? "autorun",
      save: save(() => ctx.notebookId),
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
    known.set(relative, text);
    ledger.own(relative, file);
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
    create: Effect.fnUntraced(function* ({ name, path }) {
      if (path === undefined) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: "Provide a path for the notebook file",
        });
      }

      const full = yield* Effect.tryPromise({
        try: () => Files.target(root, path),
        catch: (cause) =>
          new Protocol.Problems.InvalidRequestProblem({
            detail: Predicate.isError(cause) ? cause.message : String(cause),
          }),
      });
      const relative = NodePath.relative(root, full);
      const text = Format.encode({ cells: [] });

      yield* Effect.tryPromise({
        try: () => Files.create(root, relative, text),
        catch: (cause) =>
          errorCode(cause) === "EEXIST"
            ? new Protocol.Problems.ConflictProblem({
                detail: "A file already exists at " + path,
              })
            : internal(cause),
      }).pipe(
        Effect.map((file) => ledger.own(relative, file)),
        changes.withPermits(1),
      );
      known.set(relative, text);

      return { path: relative, name: name ?? NodePath.basename(path), cells: [] };
    }),
    update: (notebook, request) =>
      Effect.gen(function* () {
        const from = location(notebook.id);

        if (request.path === undefined || request.path === from || from === null) {
          return { path: from, name: request.name ?? notebook.name };
        }

        const requested = request.path;
        const to = yield* Effect.tryPromise({
          try: async () => NodePath.relative(root, await Files.target(root, requested)),
          catch: (cause) =>
            new Protocol.Problems.InvalidRequestProblem({
              detail: Predicate.isError(cause) ? cause.message : String(cause),
            }),
        });

        yield* Effect.tryPromise({
          try: () => Files.move(root, from, to),
          catch: (cause) =>
            errorCode(cause) === "EEXIST"
              ? new Protocol.Problems.ConflictProblem({
                  detail: "A file already exists at " + requested,
                })
              : internal(cause),
        });

        const baseline = known.get(from);

        known.delete(from);

        if (baseline !== undefined) {
          known.set(to, baseline);
        }

        paths.set(notebook.id, to);
        ledger.move(from, to);

        return {
          path: to,
          name:
            request.name ??
            (notebook.name === NodePath.basename(from)
              ? NodePath.basename(to)
              : notebook.name),
        };
      }).pipe(changes.withPermits(1)),
    delete: (notebook) =>
      Effect.gen(function* () {
        const released = yield* Effect.tryPromise({
          try: () =>
            ledger.delete(
              root,
              notebook.id,
              host.record(notebook.id) === undefined ? null : location(notebook.id),
            ),
          catch: internal,
        });

        if (released !== null) {
          known.delete(released);
        }
        paths.delete(notebook.id);
      }).pipe(changes.withPermits(1)),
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
