/**
 * Serves a directory of document files as one project of a core host.
 *
 * Every file under the root that one of the host's {@link Format formats} recognizes
 * is a document: a file with the format's extension, or, for a format without one, a
 * file whose first bytes the format accepts, whatever its extension. Creating,
 * renaming, moving, saving, and deleting a document change its file through
 * {@link FileStore}, one change at a time, and each change resolves the path inside
 * the root again and refuses symbolic links. A save writes a hidden file beside the
 * document and exchanges it with the document file in one step, so the path always
 * names a whole document and a failed save leaves the old file. Discovery passes over
 * hidden files, `node_modules`, and the files a save leaves beside a document, which
 * {@link Files.reserved} names, and stops at 16 levels or 10,000 files. Deleting a
 * document removes its file only while it is the file the host last created, read, or
 * wrote there, so a file another program put at the path stays.
 *
 * @example
 * ```ts
 * import * as CellFile from "@mori/core/CellFile";
 * import * as FileHost from "@mori/core/FileHost";
 * import * as Host from "@mori/core/Host";
 *
 * const host = yield* Host.make({ operations: Host.operations });
 *
 * yield* FileHost.serve({
 *   host,
 *   project: "calc",
 *   root,
 *   formats: [CellFile.make("#")],
 *   cells: [],
 *   backend: (context, save) => engine(context, save),
 * });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { Effect, Predicate } from "effect";
import type { Scope } from "effect";
import type * as Backend from "./Backend.ts";
import type * as Document from "./Document.ts";
import * as Files from "./Files.ts";
import * as FileStore from "./FileStore.ts";
import type * as Host from "./Host.ts";
import * as Ids from "./Ids.ts";
import * as Protocol from "./Protocol.ts";

/**
 * How the host writes and reads one kind of document file, and which files are of
 * that kind: those ending in `extension`, or, without one, those whose first bytes
 * `isDocument` accepts.
 */
export type Format = FileStore.Format &
  (
    | { readonly extension: string; readonly isDocument?: undefined }
    | { readonly extension?: undefined; readonly isDocument: (head: string) => boolean }
  );

/** What a project serves and how its documents run. */
export interface Options {
  /** The host that catalogs the project. */
  readonly host: Host.Interface;
  /** The project id, such as `js`. */
  readonly project: string;
  /** The real path of the project root. */
  readonly root: string;
  /**
   * The kinds of document file, the first of which a document whose path matches no
   * extension takes. A document keeps its kind when it moves.
   */
  readonly formats: readonly [Format, ...ReadonlyArray<Format>];
  /** The cells a created document starts with. */
  readonly cells: ReadonlyArray<Protocol.CellInput>;
  readonly fingerprint?: Document.Fingerprint | undefined;
  /** Builds a document's backend, which writes a revision to its file through `save`. */
  readonly backend: (
    context: Backend.Context,
    save: NonNullable<Backend.Backend["save"]>,
  ) => Effect.Effect<Backend.Backend<unknown>, Backend.BackendError, Scope.Scope>;
}

const message = (cause: unknown) =>
  Predicate.isError(cause) ? cause.message : String(cause);

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({ detail: message(cause) });

/**
 * Every document under `root` with the text and file it held when found, the files and
 * directories it could not read, and whether the scan stopped early.
 */
async function discover(root: string, formatOf: (path: string) => Format | undefined) {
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

    const entries = await NodeFs.readdir(directory, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (directory === root) {
          throw error;
        }
        failures.push(`${NodePath.relative(root, directory)}: ${message(error)}`);

        return [];
      },
    );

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
        const format = formatOf(relative);

        if (format === undefined) {
          continue;
        }

        const document = await Files.read(root, relative, format.isDocument, 512).catch(
          (error: unknown) => {
            failures.push(`${relative}: ${message(error)}`);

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

  return {
    found: found.toSorted((a, b) => a.path.localeCompare(b.path)),
    failures,
    partial,
  };
}

/** Adds the project to `options.host` and registers every document under its root. */
export const serve = Effect.fnUntraced(function* (options: Options) {
  const { host, root } = options;
  const projectId = Protocol.Schemas.ProjectId.make(options.project);
  const [first, ...rest] = options.formats;
  const formats = [first, ...rest];
  const stores = yield* Effect.forEach(formats, (format) =>
    FileStore.make({ host, root, format, cells: options.cells }),
  );
  const extensions = formats.flatMap((format) => format.extension ?? []);
  /** The format whose extension `path` ends in. */
  const named = (path: string) =>
    formats.find(
      (format) => format.extension !== undefined && path.endsWith(format.extension),
    );
  /** The format a file found at `path` is a document of, if any. */
  const found = (path: string) =>
    named(path) ?? formats.find((format) => format.extension === undefined);
  /** The store of the document at `path`, which takes the first format by default. */
  const storeOf = (path: string | null | undefined) =>
    stores[formats.indexOf(named(path ?? "") ?? first)] ?? stores[0];

  const backend: Backend.Make = (context) =>
    options.backend(context, (document, decisions) =>
      storeOf(host.record(context.notebookId)?.path).save(context.notebookId)(
        document,
        decisions,
      ),
    );

  /** Registers the document discovery read at `relative`, from the text it verified. */
  const register = Effect.fnUntraced(function* (
    relative: string,
    text: string,
    file: Files.Identity,
  ) {
    const format = found(relative) ?? first;
    const id = Ids.notebook();
    const contents = yield* Effect.try({
      try: () => format.decode(text),
      catch: (cause) => internal(relative + ": " + message(cause)),
    });

    // The store holds the file before anyone can save, move or delete the document.
    storeOf(relative).own(id, { path: relative, text, file });
    yield* host
      .registerNotebook({
        projectId,
        id,
        name: NodePath.basename(relative),
        path: relative,
        saved: true,
        cells: contents.cells,
        appConfig: contents.appConfig,
        fingerprint: options.fingerprint,
        backend,
      })
      .pipe(
        Effect.mapError((cause) =>
          internal(
            relative +
              ": " +
              (Predicate.isTagged(cause, "@mori/core/BackendError")
                ? cause.message
                : cause.detail),
          ),
        ),
      );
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
    fingerprint: options.fingerprint,
    create: (request) => storeOf(request.path).create(request),
    update: (notebook, request) =>
      request.path !== undefined && storeOf(request.path) !== storeOf(notebook.path)
        ? Effect.fail(
            new Protocol.Problems.InvalidRequestProblem({
              detail: `A document keeps its format, so keep its ${extensions.join(" or ")} extension`,
            }),
          )
        : storeOf(notebook.path).update(notebook, request),
    delete: (notebook) => storeOf(notebook.path).delete(notebook),
  };

  yield* host.addProject(project, projectOptions);

  const scanned = yield* Effect.tryPromise({
    try: () => discover(root, found),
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
});

/**
 * Writes example documents into `directory` with `write`, an engine's
 * `Implementation.examples`, creating the directory when it is missing, and answers the
 * directory.
 *
 * A directory that already holds files is left as it is, so edits made in the browser
 * survive the next call. The files appear all at once, so a call that is stopped halfway
 * leaves the directory empty for the next one, and of two calls at once, one writes.
 */
export async function examples(
  directory: string,
  write: ((directory: string) => Promise<void>) | undefined,
): Promise<string> {
  await NodeFs.mkdir(directory, { recursive: true });

  if (write !== undefined && (await NodeFs.readdir(directory)).length === 0) {
    const target = await NodeFs.realpath(directory);
    const { mode } = await NodeFs.stat(target);
    const staged = await NodeFs.mkdtemp(
      NodePath.join(NodePath.dirname(target), `.${NodePath.basename(target)}-`),
    );

    try {
      await write(staged);
      await NodeFs.chmod(staged, mode);
      await install(staged, target);
    } finally {
      await NodeFs.rm(staged, { recursive: true, force: true });
    }
  }

  return directory;
}

/** Puts `staged` in place of the empty `target`, unless another process filled it first. */
async function install(staged: string, target: string) {
  try {
    await NodeFs.rename(staged, target);
  } catch (error) {
    if ((await NodeFs.readdir(target)).length === 0) {
      throw error;
    }
  }
}

/** A writer of examples that copies the files in the directory `source`. */
export const copy =
  (source: URL) =>
  (directory: string): Promise<void> =>
    NodeFs.cp(source, directory, { recursive: true });
