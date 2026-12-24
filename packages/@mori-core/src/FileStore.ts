/**
 * The notebook files of one project root, as a host that keeps one file per notebook
 * stores them.
 *
 * A store creates, saves, moves, and deletes notebook files through {@link Files}, one
 * change at a time. It writes and reads a file's text through the host's format, and
 * remembers for each notebook which file it holds, where, and the text the file had when
 * the store last read or wrote it. Every change starts from what its own notebook holds,
 * so two notebooks that name one path, as after another program removed the first one's
 * file, never write, move or delete each other's file unasked. A file another program put
 * there with the same text is the notebook's file too, because nothing in it is new.
 *
 * A save of a file that changed since then asks the client to reload or overwrite,
 * and the store goes on from the reloaded text only once the notebook adopted it. The
 * decision to overwrite names the version the client was asked about, so the store
 * asks again about one that another program wrote since, and then also offers to save
 * over whatever is there. A move takes effect in the store before the catalog
 * publishes it, so a save that follows writes the moved file. A deletion removes the
 * file only as the notebook knows it, and a save that waited for it fails instead of
 * writing the file again.
 *
 * A move or deletion that finds the file changed is refused, and the document no longer
 * counts as saved. Its next save asks whether to take the file's text or write over it,
 * after which the move or deletion goes ahead. Another document that names the same path
 * no longer counts as saved either, once the file there moved or went.
 *
 * The host discovers its notebook files, hands each one to the store with
 * {@link Store.own}, and registers its notebook. Its backend saves through
 * {@link Store.save}:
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
 *   const id = Ids.notebook();
 *
 *   store.own(id, { path, text, file });
 *   yield* host.registerNotebook({
 *     projectId,
 *     id,
 *     name: path,
 *     path,
 *     saved: true,
 *     cells,
 *     appConfig,
 *     backend,
 *   });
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

/** The file a notebook holds, with the text it had when the store last read or wrote it. */
export interface Held extends Files.Revision {
  /** Where the file is inside the project root. */
  readonly path: string;
}

/** The notebook files of a project, and the changes a host makes to them. */
export interface Store extends ProjectOptions {
  /** Records the file a host read for the notebook it is about to register. */
  readonly own: (notebookId: string, held: Held) => void;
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

const clock = new Intl.DateTimeFormat("en", { timeStyle: "medium", hourCycle: "h23" });

/** A save that found another program's version of a file, and what the client had decided. */
export interface Found {
  /** What the detail and the options call the file, such as `file`. */
  readonly name: string;
  /** The text there now, or null for no file. */
  readonly found: string | null;
  /** When the file last changed, or null when it is gone. */
  readonly at: Date | null;
  readonly copies: ReadonlyArray<string>;
  /** The decision the save carried. */
  readonly decision: string | undefined;
}

/**
 * What a save tells and offers a client about another program's version of a file.
 *
 * A client whose decision names an earlier version answered too late, and may do so for
 * ever while the program goes on writing. The detail then says that the file changed again
 * and when, and one more option saves over whatever is there. The option for the version
 * just found stays last, where clients put the one they suggest.
 */
export const question = ({ name, found, at, copies, decision }: Found) => {
  const late = decision?.startsWith("overwrite-") === true;
  const when = at === null ? "" : ` at ${clock.format(at)}`;
  const happened =
    found === null
      ? late
        ? "was deleted after you were asked about it."
        : "was deleted since it was read."
      : late
        ? `changed again${when}, after you were asked about it.`
        : "changed on disk since it was read.";

  return {
    detail:
      `The document's ${name} ${happened}` +
      (late
        ? " If a program keeps writing it, save over whatever is there, or keep your work in a copy of the document."
        : "") +
      keptCopies(copies),
    overwrite: [
      ...(late
        ? [{ id: Files.overwritingAny, label: "Save over whatever is there" }]
        : []),
      {
        id: Files.overwriting(found),
        label:
          found === null
            ? `Save this revision as the ${name}`
            : "Save this revision over it",
      },
    ],
  };
};

/** Asks whether to reload or overwrite a notebook file that changed or was deleted. */
const changed = (path: string, found: Omit<Found, "name">) => {
  const { detail, overwrite } = question({ ...found, name: "file" });

  return new Protocol.Problems.DecisionRequiredProblem({
    detail,
    decisions: [
      {
        id: "file",
        prompt: "Resolve the change to " + path,
        options:
          found.found === null
            ? overwrite
            : [{ id: "reload", label: "Reload the file" }, ...overwrite],
      },
    ],
  });
};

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
  /** The file each notebook holds, until its deletion succeeds. */
  const files = new Map<string, Held>();
  const changes = yield* Semaphore.make(1);
  /**
   * Runs one change to the notebook files at a time. Waiting for a turn can be
   * interrupted, but a change that began runs to its end, so none goes on behind the
   * next one.
   */
  const changing = <A, E>(effect: Effect.Effect<A, E>) =>
    changes.withPermits(1)(Effect.uninterruptible(effect));

  /** Refuses to move or delete a file that is not what its notebook last read or wrote. */
  const outdated = Effect.fnUntraced(function* (
    notebookId: string,
    path: string,
    conflict: Files.Conflict,
    act: "move" | "delete",
  ) {
    yield* host.doubtSaved(notebookId);

    return yield* new Protocol.Problems.ConflictProblem({
      detail:
        (conflict.gone
          ? `The file at ${path} was deleted since the host read it. Save the document to write it again, then ${act} it.`
          : `The file at ${path} changed on disk since the host read it. Save the document to reload the file or write over it, then ${act} it.`) +
        keptCopies(conflict.copies),
    });
  });

  /**
   * What the store takes the file of `notebookId` to be. While another notebook names its
   * path too, only the file itself tells whose it is.
   */
  const expected = (notebookId: string, held: Held): Files.Expected => ({
    ...held,
    exact: files
      .entries()
      .some(([other, { path }]) => other !== notebookId && path === held.path),
  });

  /**
   * Notes that `path` names no file any more, for the notebooks that still name it. One
   * may have taken the file that another one moved or deleted.
   */
  const emptied = (path: string) =>
    Effect.forEach(
      [...files].filter(([, held]) => held.path === path),
      ([notebookId]) => host.doubtSaved(notebookId),
      { discard: true },
    );

  const store: Store = {
    own: (notebookId, held) => {
      files.set(notebookId, held);
    },
    save: (notebookId) => (document, decisions) =>
      changing(
        Effect.gen(function* () {
          const held = files.get(notebookId);

          if (held === undefined) {
            // The catalog lists a deleted notebook a moment longer than the store does.
            return typeof host.record(notebookId)?.path === "string"
              ? yield* new Backend.BackendError({
                  message: "The document's file was deleted",
                })
              : undefined;
          }
          const { path } = held;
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
                expected(notebookId, held),
                decisions["file"],
                bookmarkState,
              ),
            catch: backendError,
          });

          if (result.kind === "conflict") {
            return yield* changed(path, {
              found: result.found,
              copies: result.copies,
              decision: decisions["file"],
              at: yield* Effect.promise(() =>
                Files.changedAt(NodePath.join(root, path)),
              ),
            });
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
                const now = files.get(notebookId);

                if (now !== undefined) {
                  files.set(notebookId, {
                    path: now.path,
                    text: result.text,
                    file: result.file,
                  });
                }
              }),
            };
          }

          files.set(notebookId, { path, text, file: result.file });

          if (result.copies.length > 0) {
            yield* Effect.logWarning("mori.store.copies_kept").pipe(
              Effect.annotateLogs({ notebook_id: notebookId, copies: result.copies }),
            );
          }
        }),
      ),
    create: Effect.fnUntraced(function* ({ id, name, path }) {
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

      yield* changing(
        Effect.gen(function* () {
          const file = yield* Effect.tryPromise({
            try: () => Files.create(root, relative, text),
            catch: taken(path),
          });

          files.set(id, { path: relative, text, file });
        }),
      );

      return {
        path: relative,
        name: name ?? NodePath.basename(path),
        cells: options.cells,
      };
    }),
    update: (notebook, request) =>
      changing(
        Effect.gen(function* () {
          const held = files.get(notebook.id);
          const name = request.name ?? notebook.name;

          if (request.path === undefined) {
            return { path: held?.path ?? notebook.path, name };
          }

          if (held === undefined) {
            return yield* new Protocol.Problems.ConflictProblem({
              detail: "This document has no file to move",
            });
          }

          const requested = request.path;
          const from = held.path;
          const to = yield* Effect.tryPromise({
            try: async () =>
              NodePath.relative(root, await Files.target(root, requested)),
            catch: invalidPath,
          });

          if (to === from) {
            return { path: from, name };
          }

          const moved = yield* Effect.tryPromise({
            try: () => Files.move(root, from, to, expected(notebook.id, held)),
            catch: taken(requested),
          });

          if (moved.kind === "conflict") {
            return yield* outdated(notebook.id, from, moved, "move");
          }

          files.set(notebook.id, { path: to, text: held.text, file: moved.file });
          yield* emptied(from);

          return {
            path: to,
            name:
              request.name ??
              (notebook.name === NodePath.basename(from)
                ? NodePath.basename(to)
                : notebook.name),
          };
        }),
      ),
    delete: ({ id }) =>
      changing(
        Effect.gen(function* () {
          const held = files.get(id);

          if (held === undefined) {
            return;
          }

          const removed = yield* Effect.tryPromise({
            try: () => Files.remove(root, held.path, expected(id, held)),
            catch: internal,
          });
          // A path another document took holds nothing of this one any more, and one
          // that left the catalog has nobody to ask.
          const settled =
            host.record(id) === undefined ||
            files
              .entries()
              .some(
                ([other, { path }]) =>
                  other !== id &&
                  path === held.path &&
                  host.record(other) !== undefined,
              );

          if (removed.kind === "conflict" && !settled) {
            return yield* outdated(id, held.path, removed, "delete");
          }
          files.delete(id);

          if (removed.kind === "conflict") {
            yield* Effect.logWarning("mori.store.delete_kept").pipe(
              Effect.annotateLogs({ notebook_id: id, copies: removed.copies }),
            );
          } else {
            yield* emptied(held.path);
          }
        }),
      ),
  };

  return store;
});
