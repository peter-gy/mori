/**
 * The canvas file `layouts/<notebook stem>.canvas.json` beside a notebook whose host
 * keeps no mori app config.
 *
 * Every program that reads or writes one goes through this module, so the gateway and
 * `mori agent`, which are separate processes, can change the same canvas at once. A
 * write names the revision it read and lands only while the file still holds it. The
 * check and the replacement happen under a lock on the `layouts` directory that every
 * mori process takes, so of two writes from one revision exactly one lands and the
 * other fails with {@link LayoutStale}. A program that does not take the lock, such as
 * an editor, keeps its version too, as `Files.save` describes.
 *
 * Only a missing file is an empty canvas. A file that cannot be read or decoded, such
 * as one a newer mori wrote, fails with {@link LayoutUnreadable}, and no write replaces
 * it.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as LayoutFile from "@mori/core/LayoutFile";
 *
 * const across = LayoutFile.edit("/work/notebooks", "budget.py", (canvas) => ({
 *   ...canvas,
 *   arrangement: "across",
 * }));
 *
 * Effect.runPromise(across); // { path: "/work/notebooks/layouts/budget.canvas.json", … }
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Predicate, Schedule, Schema } from "effect";
import * as Files from "./Files.ts";

/** A canvas as its file holds it. */
export interface Layout {
  /** The absolute path of the file, whether or not it exists yet. */
  readonly path: string;
  readonly canvas: Canvas.Canvas;
  /** Names this revision of the file, or `none` while there is no file. */
  readonly etag: string;
}

/** The file is there and holds no canvas this version of mori can read. */
export class LayoutUnreadable extends Schema.TaggedError<LayoutUnreadable>()(
  "@mori/core/LayoutUnreadable",
  { path: Schema.String, message: Schema.String },
) {}

/** The file changed since the revision a write was based on. */
export class LayoutStale extends Schema.TaggedError<LayoutStale>()(
  "@mori/core/LayoutStale",
  {
    path: Schema.String,
    message: Schema.String,
  },
) {}

/** The file system refused the write, which changed nothing. */
export class LayoutUnwritable extends Schema.TaggedError<LayoutUnwritable>()(
  "@mori/core/LayoutUnwritable",
  { path: Schema.String, message: Schema.String },
) {}

const reason = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

const missing = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") && cause.code === "ENOENT";

// A key this version does not know belongs to a newer one, and writing the canvas back
// would drop it.
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Canvas.Canvas), {
  onExcessProperty: "error",
});

/**
 * An etag of one file rather than of its text. Every write makes a new file, so a canvas
 * that returns to an earlier state gets a new etag, and a reader sees that it moved on.
 */
const etagOf = (text: string, { dev, ino, birthtimeNs }: Files.Identity) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([String(dev), String(ino), String(birthtimeNs), text]))
    .digest("hex")
    .slice(0, 16);

/** A layout with the revision its file holds, which a write replaces, or null for none. */
interface Held extends Layout {
  readonly revision: Files.Revision | null;
}

const held = Effect.fnUntraced(function* (project: string, notebook: string) {
  const relative = Canvas.layoutFile(notebook);
  const path = NodePath.join(project, relative);
  const unreadable = (cause: unknown) =>
    new LayoutUnreadable({ path, message: `Could not read ${path}: ${reason(cause)}` });
  const found = yield* Effect.tryPromise({
    try: async () => Files.read(await NodeFs.realpath(project), relative),
    catch: unreadable,
  });

  if (found === null) {
    return { path, canvas: Canvas.empty, etag: "none", revision: null } satisfies Held;
  }
  const canvas = yield* decode(found.text).pipe(
    Effect.mapError(
      (error) =>
        new LayoutUnreadable({
          path,
          message: `${path} holds no canvas this version of mori reads: ${error.message}`,
        }),
    ),
  );

  return {
    path,
    canvas,
    etag: etagOf(found.text, found.file),
    revision: found,
  } satisfies Held;
});

/** The canvas file of `notebook`, a path inside the directory `project`. */
export const read = (
  project: string,
  notebook: string,
): Effect.Effect<Layout, LayoutUnreadable> =>
  Effect.map(held(project, notebook), ({ path, canvas, etag }) => ({
    path,
    canvas,
    etag,
  }));

/** Puts `canvas` in place of the revision `current` holds. */
const replace = Effect.fnUntraced(function* (
  project: string,
  notebook: string,
  current: Held,
  canvas: Canvas.Canvas,
) {
  const { path, revision } = current;
  const relative = Canvas.layoutFile(notebook);
  const text = `${JSON.stringify(canvas, null, 2)}\n`;
  const outcome = yield* Effect.tryPromise({
    try: async () => {
      const root = await NodeFs.realpath(project);
      // The notebook's own directory exists and resolves inside the project, so this
      // makes at most the one directory beside the notebook.
      const beside = NodePath.dirname(await Files.target(root, notebook));
      await NodeFs.mkdir(NodePath.join(beside, "layouts")).catch((error: unknown) => {
        if (!Predicate.hasProperty(error, "code") || error.code !== "EEXIST") {
          throw error;
        }
      });
      if (revision !== null) {
        return Files.save(
          root,
          relative,
          text,
          { ...revision, exact: true },
          undefined,
        );
      }
      return Files.replaceAt(await Files.target(root, relative), text, null);
    },
    catch: (cause) =>
      new LayoutUnwritable({
        path,
        message: missing(cause)
          ? `Could not write ${path}, because the notebook's directory is gone`
          : `Could not write ${path}: ${reason(cause)}`,
      }),
  });

  if (outcome.kind === "conflict" || outcome.kind === "reloaded") {
    const kept = outcome.kind === "conflict" ? outcome.copies : [];
    const copies =
      kept.length === 0
        ? ""
        : `. Another program's version is kept at ${kept
            .map((copy) => NodePath.resolve(project, copy))
            .join(", ")}`;
    return yield* new LayoutStale({
      path,
      message: `${path} changed while it was written${copies}`,
    });
  }

  return { path, canvas, etag: etagOf(text, outcome.file) } satisfies Layout;
});

/**
 * Replaces the canvas file of `notebook` while its etag is still `base`, and answers the
 * new revision. A `base` of `none` creates the file.
 */
export const write = Effect.fnUntraced(function* (
  project: string,
  notebook: string,
  base: string,
  canvas: Canvas.Canvas,
) {
  const current = yield* held(project, notebook);

  if (current.etag !== base) {
    return yield* new LayoutStale({
      path: current.path,
      message: `${current.path} changed since it was read`,
    });
  }

  return yield* replace(project, notebook, current, canvas);
});

/**
 * When an {@link edit} that another writer beat tries again: 19 times, after a wait that
 * doubles from 5 ms to about 100 ms. Without a wait, a process that gets little time can
 * lose every try to busy ones within milliseconds.
 */
const contention = Schedule.min([
  Schedule.exponential("5 millis"),
  Schedule.spaced("100 millis"),
]).pipe(Schedule.jittered, Schedule.upTo({ times: 19 }));

/**
 * Applies `change` to the canvas the file holds and writes the result, reading again
 * when another writer got there first. A `change` that answers null leaves the file as it
 * is, and the edit answers what it holds.
 *
 * It fails with {@link LayoutStale} once other writers won twenty times in a row.
 */
export const edit = Effect.fnUntraced(
  function* (
    project: string,
    notebook: string,
    change: (canvas: Canvas.Canvas) => Canvas.Canvas | null,
  ) {
    const current = yield* held(project, notebook);
    const { path, canvas, etag } = current;
    const changed = change(canvas);

    return changed === null
      ? ({ path, canvas, etag } satisfies Layout)
      : yield* replace(project, notebook, current, changed);
  },
  Effect.retry({
    schedule: contention,
    while: (error) => error._tag === "@mori/core/LayoutStale",
  }),
);
