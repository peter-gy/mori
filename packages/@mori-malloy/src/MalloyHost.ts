/**
 * Serves a directory of Malloy notebooks and models as one project of a core host.
 *
 * Every `.malloynb` file under the root is a notebook in Malloy's notebook format, and
 * every `.malloy` file is a model that opens as a notebook with a cell for each
 * top-level statement. Notebooks import models with Malloy's own `import`, so several
 * models compose into one schema. Creating, renaming, moving, saving, and deleting a
 * notebook change its file, one change at a time, in the file's own format. Each
 * notebook's runtime holds an in-memory DuckDB database. A relative file path, such
 * as `duckdb.table('data/orders.parquet')`, resolves against the root, so a model
 * reads the same files whichever notebook imports it.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { MalloyHost } from "@mori/malloy";
 *
 * const app = Http.toWebHandler(MalloyHost.layer({ root: "analytics" }), {
 *   token: "secret",
 * });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Files from "@mori/core/Files";
import * as FileStore from "@mori/core/FileStore";
import * as Host from "@mori/core/Host";
import * as Guides from "./Guide.ts";
import * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import { Effect, Layer, Predicate } from "effect";
import * as Format from "./Format.ts";
import * as Runtime from "./internal/runtime.ts";

/** Where a Malloy host keeps its notebooks and how it runs them. */
export interface Options {
  /** The directory of notebooks, models, and data files, which must exist. */
  readonly root: string;
  /**
   * The directory that imports and relative data paths resolve against, and that
   * imports may read from. Defaults to the root.
   *
   * A composite host keeps its engine's notebooks in a private directory and passes
   * its own project root here, so `%%malloy` cells read the project's models and
   * data.
   */
  readonly workspace?: string | undefined;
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

/**
 * The operations a Malloy host offers. Only a value loaded from another engine shows
 * as plain text that can outgrow a preview, so a host without a spool caps no output
 * and offers no full-text read.
 */
const operationsOf = (options: Options) => [
  ...Host.operations.filter(
    (operation) =>
      operation !== "notebook.open" &&
      (options.spool !== undefined || operation !== "mori.output.read"),
  ),
  "mori.value.read",
];

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({ detail: String(cause) });

/** Whether `path` names a model file rather than a notebook. */
const isModel = (path: string) => path.endsWith(".malloy");

/** Whether `path` names a file the host serves. */
const isServed = (path: string) => isModel(path) || path.endsWith(".malloynb");

/** Visible Malloy files under the project root, in path order. */
async function discover(root: string) {
  const files: Array<string> = [];

  const visit = async (directory: string) => {
    const entries = await NodeFs.readdir(NodePath.join(root, directory), {
      withFileTypes: true,
    });

    for (const entry of entries) {
      if (
        entry.name.startsWith(".") ||
        entry.name === "node_modules" ||
        Files.reserved(entry.name)
      ) {
        continue;
      }

      const path = NodePath.join(directory, entry.name);

      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.isFile() && isServed(path)) {
        files.push(path);
      }
    }
  };

  await visit("");

  return files.sort((a, b) => a.localeCompare(b));
}

/** Builds a host whose project serves the Malloy files under `options.root`. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const host = yield* Host.make({
    operations: operationsOf(options),
    guides: [Guides.guide],
  });
  const root = yield* Effect.tryPromise({
    try: () => NodeFs.realpath(options.root),
    catch: internal,
  });
  const workspace =
    options.workspace === undefined
      ? root
      : yield* Effect.tryPromise({
          try: () => NodeFs.realpath(options.workspace ?? root),
          catch: internal,
        });
  const projectId = Protocol.Schemas.ProjectId.make("malloy");
  const onCellChange = options.onCellChange ?? "autorun";
  const cells = [{ id: Protocol.Schemas.CellId.make("cell-1"), code: "" }];
  const notebooks = yield* FileStore.make({
    host,
    root,
    format: { encode: Format.format, decode: Format.parse },
    cells,
  });
  const models = yield* FileStore.make({
    host,
    root,
    format: { encode: Format.formatModel, decode: Format.parseModel },
    cells,
  });
  const storeOf = (path: string | null | undefined) =>
    path !== null && path !== undefined && isModel(path) ? models : notebooks;
  const pathOf = (notebookId: string) => host.record(notebookId)?.path ?? null;

  const backend: Backend.Make = (ctx) =>
    Runtime.make({
      onCellChange,
      root: workspace,
      path: () => pathOf(ctx.notebookId),
      save: (document, request) =>
        storeOf(pathOf(ctx.notebookId)).save(ctx.notebookId)(document, request),
      spool: options.spool,
    })(ctx);

  const register = Effect.fnUntraced(function* (relative: string) {
    const found = yield* Effect.tryPromise({
      try: () => Files.read(root, relative),
      catch: internal,
    });

    if (found === null) {
      return;
    }
    const { text, file } = found;
    const contents = yield* Effect.try({
      try: () => (isModel(relative) ? Format.parseModel(text) : Format.parse(text)),
      catch: (cause) => internal(relative + ": " + String(cause)),
    });
    yield* host
      .registerNotebook({
        projectId,
        name: NodePath.basename(relative),
        path: relative,
        saved: true,
        cells: contents.cells,
        appConfig: contents.appConfig,
        fingerprint: Runtime.fingerprint,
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

    storeOf(relative).own(relative, text, file);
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
    create: (request) => storeOf(request.path).create(request),
    update: (notebook, request) =>
      request.path !== undefined &&
      isModel(request.path) !== isModel(notebook.path ?? "")
        ? Effect.fail(
            new Protocol.Problems.InvalidRequestProblem({
              detail:
                "A notebook keeps its format, so keep its .malloynb or .malloy extension",
            }),
          )
        : storeOf(notebook.path).update(notebook, request),
    delete: (notebook) => storeOf(notebook.path).delete(notebook),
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

/** Provides a core host serving the Malloy files under `options.root`. */
export const layer = (
  options: Options,
): Layer.Layer<Host.Service, Protocol.Problems.InternalProblem> =>
  Layer.effect(Host.Service, make(options));
