/**
 * Serves a directory of JavaScript notebooks as one project of a core host.
 *
 * Every file under the root whose first line is a cell or app marker is a notebook,
 * whatever its extension. Creating, renaming, moving, saving, and deleting a notebook
 * change its file, one change at a time, and each change resolves the file's path
 * inside the root again and refuses symbolic links. A save writes a hidden file
 * beside the notebook and exchanges it with the notebook file in one step, so the path
 * always names a whole notebook and a failed save leaves the old file. Discovery
 * passes over the files a save leaves beside a notebook, which {@link Files.reserved}
 * names. Deleting a notebook removes its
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
const operations = [
  ...Host.operations.filter(
    (operation) =>
      operation !== "notebook.open" && operation !== "mori.relation.export",
  ),
  "mori.binding.commit",
  "mori.value.read",
];

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({ detail: String(cause) });

/** Whether the first line starts a JavaScript notebook. */
function isNotebook(head: string) {
  const first = head.split(/\r?\n/, 1)[0] ?? "";

  return Format.isMarker(first) || first.startsWith("// @app ");
}

/** Visible files under the project root, in path order. */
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
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  };

  await visit("");

  return files.sort((a, b) => a.localeCompare(b));
}

/** Builds a host whose project serves the notebooks under `options.root`. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const host = yield* Host.make({ operations, guides: [Guides.guide] });
  const root = yield* Effect.tryPromise({
    try: () => NodeFs.realpath(options.root),
    catch: internal,
  });
  const projectId = Protocol.Schemas.ProjectId.make("js");
  const onCellChange = options.onCellChange ?? "autorun";
  const store = yield* FileStore.make({
    host,
    root,
    format: { encode: Format.format, decode: Format.parse },
    cells: [{ id: Protocol.Schemas.CellId.make("cell-1"), code: "" }],
  });

  const backend: Backend.Make = (ctx) =>
    Runtime.make({
      onCellChange,
      save: store.save(ctx.notebookId),
      spool: options.spool,
    })(ctx);

  const register = Effect.fnUntraced(function* (relative: string) {
    const found = yield* Effect.tryPromise({
      try: () => Files.read(root, relative, isNotebook, 512),
      catch: internal,
    });

    if (found === null) {
      return;
    }
    const { text, file } = found;
    const contents = yield* Effect.try({
      try: () => Format.parse(text),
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
    fingerprint: Runtime.fingerprint,
    create: store.create,
    update: store.update,
    delete: store.delete,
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
