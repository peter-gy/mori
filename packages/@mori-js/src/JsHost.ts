/**
 * Serves a directory of JavaScript notebooks as one project of a core host.
 *
 * Every file under the root whose first line is a cell or app marker is a notebook,
 * whatever its extension. Creating, renaming, moving, saving, and deleting a notebook
 * change its file, one change at a time, and each change resolves the file's path
 * inside the root again and refuses symbolic links. Deleting a notebook removes its
 * file only while it is the file the host last created, read, or wrote there, so a
 * file another program put at the path stays. Each notebook's runtime is a
 * worker thread that holds its namespace, so a notebook's cells share values across
 * runs until the runtime stops.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { JsHost } from "@mori/js";
 *
 * const app = Http.toWebHandler(JsHost.layer({ root: "notebooks" }), { token: "secret" });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import { Effect, Layer, Predicate, Semaphore } from "effect";
import * as Format from "./Format.ts";
import * as Files from "@mori/core/Files";
import * as Runtime from "./internal/runtime.ts";

/** Where a JavaScript host keeps its notebooks and how it runs them. */
export interface Options {
  /** The directory of notebook files, which must exist. */
  readonly root: string;
  /**
   * Whether running a cell runs the cells that read from it. Defaults to `autorun`.
   *
   * With `lazy`, only the requested cells and the ancestors whose results are not
   * current run, and the dependents' results become outdated.
   */
  readonly onCellChange?: Runtime.OnCellChange | undefined;
  /**
   * Where import and export forms reach values another engine owns, as a composite
   * host provides. Without it, those forms fail with `spool-unavailable`.
   */
  readonly spool?: Transfer.Spool | undefined;
}

/** The operations a JavaScript host offers. */
const operations = Host.operations.filter((operation) => operation !== "notebook.open");

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({ detail: String(cause) });

const backendError = (cause: unknown) =>
  new Backend.BackendError({ message: String(cause) });

const errorCode = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") ? cause.code : undefined;

const invalidPath = (cause: unknown) =>
  new Protocol.Problems.InvalidRequestProblem({
    detail: Predicate.isError(cause) ? cause.message : String(cause),
  });

/** Asks whether to reload or overwrite a notebook file that changed or was deleted. */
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

/** Whether a file starts like a notebook: with a cell or app marker on its first line. */
async function isNotebook(path: string) {
  const file = await NodeFs.open(path, "r");

  try {
    const head = Buffer.alloc(512);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    const first = head.subarray(0, bytesRead).toString("utf8").split(/\r?\n/)[0] ?? "";

    return Format.isMarker(first) || first.startsWith("// @app ");
  } finally {
    await file.close();
  }
}

/** Every file under `root` that starts like a notebook, skipping hidden and `node_modules` directories. */
async function discover(root: string): Promise<Array<string>> {
  const found: Array<string> = [];
  const entries = await NodeFs.readdir(root, { withFileTypes: true, recursive: true });

  for (const entry of entries) {
    const path = NodePath.join(entry.parentPath, entry.name);
    const parts = NodePath.relative(root, path).split(NodePath.sep);

    if (
      !entry.isFile() ||
      parts.some((part) => part.startsWith(".") || part === "node_modules")
    ) {
      continue;
    }

    if (await isNotebook(path)) {
      found.push(path);
    }
  }

  return found.sort((a, b) => a.localeCompare(b));
}

/** Builds a host whose project serves the notebooks under `options.root`. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const host = yield* Host.make({ operations });
  const root = yield* Effect.tryPromise({
    try: () => NodeFs.realpath(options.root),
    catch: internal,
  });
  const projectId = Protocol.Schemas.ProjectId.make("js");
  const onCellChange = options.onCellChange ?? "autorun";
  /** The contents each notebook file last had when the host read or wrote it, by path. */
  const known = new Map<string, string>();
  /** Where moved notebooks are now, before the catalog publishes the move. */
  const paths = new Map<string, string>();
  /** The file the store gave each notebook, and the deletions it still owes. */
  const ledger = Files.ledger();
  /** Serializes the changes to notebook files. */
  const changes = yield* Semaphore.make(1);
  const location = (notebookId: string) =>
    paths.get(notebookId) ?? host.record(notebookId)?.path ?? null;

  /** Records the file `handle` holds as the file at `path`. */
  const record = (path: string, handle: NodeFs.FileHandle) =>
    Effect.tryPromise({ try: () => Files.identity(handle), catch: backendError }).pipe(
      Effect.map((file) => ledger.refresh(path, file)),
    );

  const save =
    (notebookId: () => string): Backend.Backend["save"] =>
    (document, decisions) =>
      Effect.gen(function* () {
        const path = location(notebookId());

        if (path === null) {
          return;
        }

        const text = Format.format({
          cells: [...document.cells.values()].map(Document.cellInput),
          appConfig: document.appConfig,
        });

        return yield* Effect.acquireUseRelease(
          Effect.tryPromise({ try: () => Files.open(root, path), catch: backendError }),
          (handle) =>
            Effect.gen(function* () {
              const onDisk =
                handle === null
                  ? null
                  : yield* Effect.tryPromise({
                      try: () => Files.contents(handle),
                      catch: backendError,
                    });
              const baseline = known.get(path);

              if (baseline !== undefined && onDisk !== baseline) {
                if (
                  decisions["file"] === "reload" &&
                  onDisk !== null &&
                  handle !== null
                ) {
                  const contents = yield* Effect.try({
                    try: () => Format.parse(onDisk),
                    catch: backendError,
                  });

                  known.set(path, onDisk);
                  yield* record(path, handle);

                  return { cells: contents.cells, appConfig: contents.appConfig };
                }

                if (decisions["file"] !== "overwrite") {
                  return yield* changed(path, onDisk === null);
                }
              }

              if (handle === null) {
                const file = yield* Effect.tryPromise({
                  try: () => Files.create(root, path, text),
                  catch: backendError,
                });

                ledger.refresh(path, file);
              } else {
                yield* Effect.tryPromise({
                  try: () => Files.overwrite(handle, text),
                  catch: backendError,
                });
                yield* record(path, handle);
              }
              known.set(path, text);
            }),
          (handle) => Effect.promise(async () => handle?.close()),
        );
      }).pipe(changes.withPermits(1));

  const backend: Backend.Make = (ctx) =>
    Runtime.make({
      onCellChange,
      save: save(() => ctx.notebookId),
      spool: options.spool,
    })(ctx);

  const register = Effect.fnUntraced(function* (full: string) {
    const relative = NodePath.relative(root, full);
    const found = yield* Effect.tryPromise({
      try: () => Files.read(root, relative),
      catch: internal,
    });

    if (found === null) {
      return yield* internal(relative + ": the file is gone");
    }
    const { text, file } = found;
    const contents = yield* Effect.try({
      try: () => Format.parse(text),
      catch: (cause) => internal(NodePath.relative(root, full) + ": " + String(cause)),
    });
    yield* host
      .registerNotebook({
        projectId,
        name: NodePath.basename(full),
        path: NodePath.relative(root, full),
        saved: true,
        cells: contents.cells,
        appConfig: contents.appConfig,
        fingerprint: Runtime.fingerprint,
        backend,
      })
      .pipe(
        Effect.mapError((cause) =>
          internal(
            NodePath.relative(root, full) +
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
    fingerprint: Runtime.fingerprint,
    create: Effect.fnUntraced(function* ({ name, path }) {
      if (path === undefined) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: "Provide a path for the notebook file",
        });
      }

      const full = yield* Effect.tryPromise({
        try: () => Files.target(root, path),
        catch: invalidPath,
      });
      const relative = NodePath.relative(root, full);
      const cells: ReadonlyArray<Protocol.CellInput> = [
        { id: Protocol.Schemas.CellId.make("cell-1"), code: "" },
      ];
      const text = Format.format({ cells, appConfig: {} });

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

      return { path: relative, name: name ?? NodePath.basename(path), cells };
    }),
    update: (notebook, request) =>
      Effect.gen(function* () {
        const from = location(notebook.id);

        if (request.path === undefined || request.path === from || from === null) {
          if (request.path !== undefined && from === null) {
            return yield* new Protocol.Problems.ConflictProblem({
              detail: "This notebook has no file to move",
            });
          }

          return { path: from, name: request.name ?? notebook.name };
        }

        const requested = request.path;
        const to = yield* Effect.tryPromise({
          try: async () => NodePath.relative(root, await Files.target(root, requested)),
          catch: invalidPath,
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
        const renamed =
          request.name ??
          (notebook.name === NodePath.basename(from)
            ? NodePath.basename(to)
            : notebook.name);

        return { path: to, name: renamed };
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
  const files = yield* Effect.tryPromise({
    try: () => discover(root),
    catch: internal,
  });
  const failures: Array<string> = [];

  for (const file of files) {
    const registered = yield* register(file).pipe(Effect.result);

    if (registered._tag === "Failure") {
      failures.push(registered.failure.detail ?? file);
    }
  }

  if (failures.length > 0) {
    yield* host.addProject(
      { ...project, status: "partial", message: failures.join("\n") },
      projectOptions,
    );
  }

  return host;
});

/** Provides a core host serving the notebooks under `options.root`. */
export const layer = (
  options: Options,
): Layer.Layer<Host.Service, Protocol.Problems.InternalProblem> =>
  Layer.effect(Host.Service, make(options));
