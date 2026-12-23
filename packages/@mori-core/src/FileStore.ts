/**
 * The notebook files of one project root, as a host that keeps one file per notebook
 * stores them.
 *
 * A store creates, saves, moves, and deletes notebook files through {@link Files}, one
 * change at a time. It writes and reads a file's text through the host's format, and
 * remembers the text each file had when the store last read or wrote it. A save of a
 * file that changed since then asks the client to reload or overwrite, and the store
 * goes on from the reloaded text only once the notebook adopted it. A move takes
 * effect in the store before the catalog publishes it, so a save that follows writes
 * the moved file. A deletion removes only the file the store gave the notebook.
 *
 * The host discovers its notebook files, registers each one, and hands its file to the
 * store with {@link Store.own}. Its backend saves through {@link Store.save}:
 *
 * ```ts
 * const store = yield* FileStore.make({ host, root, format: Format, cells: [] });
 * const backend: Backend.Make = (ctx) => engine(ctx, store.save(ctx.notebookId));
 *
 * yield* host.addProject(project, {
 *   backend,
 *   create: store.create,
 *   update: store.update,
 *   delete: store.delete,
 * });
 *
 * for (const { path, text, file } of found) {
 *   const { cells, appConfig } = Format.decode(text);
 *
 *   yield* host.registerNotebook({
 *     projectId,
 *     name: path,
 *     path,
 *     saved: true,
 *     cells,
 *     appConfig,
 *     backend,
 *   });
 *   store.own(path, text, file);
 * }
 * ```
 *
 * @module
 */
import * as NodePath from "node:path";
import { Context, Effect, Predicate, Semaphore } from "effect";
import * as Backend from "./Backend.ts";
import * as Document from "./Document.ts";
import type * as DocumentFile from "./DocumentFile.ts";
import * as Files from "./Files.ts";
import type * as Host from "./Host.ts";
import * as Protocol from "./Protocol.ts";

/** How a host writes and reads the text of a notebook file. */
export interface Format {
  readonly encode: (content: DocumentFile.Content) => string;
  /** Throws for text that is not a notebook of the format. */
  readonly decode: (text: string) => DocumentFile.Content;
}

/** Where a store keeps its files and how it writes them. */
export interface Options {
  /** The host whose catalog records each notebook's path. */
  readonly host: Host.Interface;
  /** The real path of the project root. */
  readonly root: string;
  readonly format: Format;
  /** The cells a created notebook starts with. */
  readonly cells: ReadonlyArray<Protocol.CellInput>;
}

type ProjectOptions = {
  [K in "create" | "update" | "delete"]: NonNullable<Host.ProjectOptions[K]>;
};

/** The notebook files of a project, and the changes a host makes to them. */
export interface Store extends ProjectOptions {
  /** Records the file a host read at `path` for the notebook it registered there. */
  readonly own: (path: string, text: string, file: Files.Identity) => void;
  /** Writes a notebook's revision to its file, as its backend's `save`. */
  readonly save: (notebookId: string) => NonNullable<Backend.Backend["save"]>;
}

const message = (cause: unknown) =>
  Predicate.isError(cause) ? cause.message : String(cause);

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({ detail: message(cause) });

const backendError = (cause: unknown) =>
  new Backend.BackendError({ message: message(cause) });

const invalidPath = (cause: unknown) =>
  new Protocol.Problems.InvalidRequestProblem({ detail: message(cause) });

/**
 * A conflict when a file is already at `path`, an invalid request for a reserved name,
 * or an internal problem.
 */
const taken = (path: string) => (cause: unknown) =>
  Files.isReservedName(cause)
    ? invalidPath(cause)
    : Predicate.hasProperty(cause, "code") && cause.code === "EEXIST"
      ? new Protocol.Problems.ConflictProblem({
          detail: "A file already exists at " + path,
        })
      : internal(cause);

const list = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * A sentence that names the conflict copies a save or move kept, with each path in
 * backticks, or an empty string when it kept none.
 *
 * @example
 * ```ts
 * keptCopies(["notes/a.py.7a6d27841c96eeba.conflict"]);
 * // " Another program's version is kept in `notes/a.py.7a6d27841c96eeba.conflict`."
 * ```
 */
export const keptCopies = (copies: ReadonlyArray<string>) =>
  copies.length === 0
    ? ""
    : ` ${copies.length === 1 ? "Another program's version is" : "Other programs' versions are"} kept in ${list.format(copies.map((copy) => "`" + copy + "`"))}.`;

/** Asks whether to reload or overwrite a notebook file that changed or was deleted. */
const changed = (path: string, conflict: Files.Conflict) =>
  new Protocol.Problems.DecisionRequiredProblem({
    detail:
      (conflict.gone
        ? "The document's file was deleted since it was read."
        : "The document's file changed on disk since it was read.") +
      keptCopies(conflict.copies),
    decisions: [
      {
        id: "file",
        prompt: "Resolve the change to " + path,
        options: conflict.gone
          ? [{ id: "overwrite", label: "Save this revision as the file" }]
          : [
              { id: "reload", label: "Reload the file" },
              { id: "overwrite", label: "Save this revision over it" },
            ],
      },
    ],
  });

/** The discovery state directory where a serving host records notebook save lineage. */
export const BookmarkState = Context.Reference<string | undefined>(
  "@mori/core/FileStore/BookmarkState",
  {
    defaultValue: () => undefined,
  },
);

/** Makes the store of the notebook files under `options.root`. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const { host, root, format } = options;
  const bookmarkState = yield* BookmarkState;
  const known = new Map<string, Files.Revision>();
  /** Where moved notebooks are now, before the catalog publishes the move. */
  const paths = new Map<string, string>();
  /** The file the store gave each notebook, and the deletions it still owes. */
  const ledger = Files.ledger();
  /** Serializes the changes to notebook files. */
  const changes = yield* Semaphore.make(1);
  const location = (notebookId: string) =>
    paths.get(notebookId) ?? host.record(notebookId)?.path ?? null;

  const store: Store = {
    own: (path, text, file) => {
      known.set(path, { text, file });
      ledger.own(path, file);
    },
    save: (notebookId) => (document, decisions) =>
      Effect.gen(function* () {
        const path = location(notebookId);

        if (path === null) {
          return;
        }

        const text = format.encode({
          cells: [...document.cells.values()].map(Document.cellInput),
          appConfig: document.appConfig,
        });
        const result = yield* Effect.tryPromise({
          try: () =>
            Files.save(
              root,
              path,
              text,
              known.get(path),
              decisions["file"],
              bookmarkState,
            ),
          catch: backendError,
        });

        if (result.kind === "conflict") {
          return yield* changed(path, result);
        }

        if (result.kind === "reloaded") {
          const contents = yield* Effect.try({
            try: () => format.decode(result.text),
            catch: backendError,
          });

          return {
            kind: "reloaded" as const,
            cells: contents.cells,
            appConfig: contents.appConfig,
            // The file keeps its identity when the notebook moved meanwhile.
            adopted: Effect.sync(() => {
              const now = location(notebookId);

              if (now !== null) {
                known.set(now, { text: result.text, file: result.file });
                ledger.refresh(now, result.file);
              }
            }),
          };
        }

        ledger.refresh(path, result.file);
        known.set(path, result);
      }).pipe(changes.withPermits(1)),
    create: Effect.fnUntraced(function* ({ name, path }) {
      if (path === undefined) {
        return yield* new Protocol.Problems.InvalidRequestProblem({
          detail: "Provide a path for the document's file",
        });
      }

      const full = yield* Effect.tryPromise({
        try: () => Files.target(root, path),
        catch: invalidPath,
      });
      const relative = NodePath.relative(root, full);
      const text = format.encode({ cells: options.cells, appConfig: {} });

      yield* Effect.tryPromise({
        try: () => Files.create(root, relative, text),
        catch: taken(path),
      }).pipe(
        Effect.map((file) => store.own(relative, text, file)),
        changes.withPermits(1),
      );

      return {
        path: relative,
        name: name ?? NodePath.basename(path),
        cells: options.cells,
      };
    }),
    update: (notebook, request) =>
      Effect.gen(function* () {
        const from = location(notebook.id);

        if (request.path === undefined || request.path === from || from === null) {
          if (request.path !== undefined && from === null) {
            return yield* new Protocol.Problems.ConflictProblem({
              detail: "This document has no file to move",
            });
          }

          return { path: from, name: request.name ?? notebook.name };
        }

        const requested = request.path;
        const to = yield* Effect.tryPromise({
          try: async () => NodePath.relative(root, await Files.target(root, requested)),
          catch: invalidPath,
        });

        const baseline = known.get(from);
        const moved = yield* Effect.tryPromise({
          try: () => Files.move(root, from, to, baseline?.file),
          catch: taken(requested),
        });

        if (moved.kind === "conflict") {
          return yield* new Protocol.Problems.ConflictProblem({
            detail:
              `The file at ${from} changed on disk since the host read it. Save or reload the document, then move it.` +
              keptCopies(moved.copies),
          });
        }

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

  return store;
});
