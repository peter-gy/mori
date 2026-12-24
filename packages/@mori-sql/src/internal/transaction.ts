/**
 * The transaction a session holds open, and what its end does to the work inside it.
 *
 * A session without a transaction is an empty list. BEGIN or a first savepoint opens a
 * frame, and each later savepoint opens another inside it. A frame knows what the cells
 * did since it opened, so a rollback answers exactly what left the database with it.
 *
 * Names that statements wrote stay unpublished until the cell that wrote them ends. A
 * rollback before that leaves the readers of those names as they were.
 *
 * @module
 */

/** A statement that opens, ends, or nests transactions. */
export type Control =
  | { readonly kind: "begin" | "commit" | "rollback" }
  | { readonly kind: "savepoint" | "release" | "rollback-to"; readonly name: string };

type State = "none" | "open" | "aborted";

/** A statement once the engine is done with it, whatever became of its caller. */
export interface Settled {
  readonly control: Control | null;
  /** `unknown` for a statement that was interrupted, which may have finished before. */
  readonly outcome: "succeeded" | "failed" | "unknown";
  /** The session's transaction now. An aborted one refuses all but its rollback. */
  readonly state: State;
  /** The names whose values the statement changed, or may have. */
  readonly wrote: ReadonlyArray<string>;
  /** Whether it changed how the session answers: `values` of queries, or `names`. */
  readonly setting?: "values" | "names" | null | undefined;
}

interface Frame<Cell, Views> {
  /** The savepoint that opened the frame, or null for BEGIN. */
  readonly savepoint: string | null;
  /** The session's views when the frame opened, which a rollback brings back. */
  readonly views: Views;
  /** The cells that succeeded inside the frame. */
  readonly cells: ReadonlyArray<Cell>;
  readonly unpublished: ReadonlyArray<string>;
  readonly published: ReadonlyArray<string>;
}

/** The open frames, oldest first. */
export type Transaction<Cell, Views> = ReadonlyArray<Frame<Cell, Views>>;

/** What a rollback took out of the session. */
export interface Undone<Cell, Views> {
  /** The views the session holds now. An interrupted COMMIT leaves two possibilities. */
  readonly views: ReadonlyArray<Views>;
  readonly cells: ReadonlyArray<Cell>;
  /** The names other cells may have read since they changed, which changed back. */
  readonly published: ReadonlyArray<string>;
  /** False after a COMMIT nobody answered for, which may have kept it all. */
  readonly certain: boolean;
}

/** A session after a statement or a loss. */
export interface Step<Cell, Views> {
  readonly transaction: Transaction<Cell, Views>;
  readonly undone: Undone<Cell, Views> | null;
  /** The unpublished names whose change is in the database for good. */
  readonly written: ReadonlyArray<string>;
}

const frame = <Cell, Views>(
  savepoint: string | null,
  views: Views,
): Frame<Cell, Views> => ({
  savepoint,
  views,
  cells: [],
  unpublished: [],
  published: [],
});

const unpublished = <Cell, Views>(frames: Transaction<Cell, Views>) =>
  frames.flatMap((item) => item.unpublished);
const published = <Cell, Views>(frames: Transaction<Cell, Views>) =>
  frames.flatMap((item) => item.published);

const undo = <Cell, Views>(
  frames: Transaction<Cell, Views>,
  views: Views,
): Undone<Cell, Views> => ({
  views: [frames[0]?.views ?? views],
  cells: frames.flatMap((item) => item.cells),
  published: published(frames),
  certain: true,
});

const keeps = (control: Control | null) =>
  control?.kind === "commit" || control?.kind === "release";

/** Each item once, so a transaction that stays open does not grow with its reruns. */
const union = <A>(items: ReadonlyArray<A>, added: ReadonlyArray<A>) => [
  ...items,
  ...added.filter((item, i) => !items.includes(item) && added.indexOf(item) === i),
];

/** Adds to the last frame, without changing the frames below it. */
const extend = <Cell, Views>(
  frames: Transaction<Cell, Views>,
  added: Partial<Pick<Frame<Cell, Views>, "cells" | "unpublished" | "published">>,
): Transaction<Cell, Views> =>
  frames.map((item, i) =>
    i === frames.length - 1
      ? {
          ...item,
          cells: union(item.cells, added.cells ?? []),
          unpublished: union(item.unpublished, added.unpublished ?? []),
          published: union(item.published, added.published ?? []),
        }
      : item,
  );

/**
 * Follows one statement. A transaction that is gone was committed only by a COMMIT or
 * the RELEASE of its first savepoint that succeeded. Anything else that ends it, such
 * as an `INSERT OR ROLLBACK` that fails, rolled it back. An interrupted COMMIT may have
 * done either, so it takes the cells' results back and publishes what they wrote.
 */
export const settle = <Cell, Views>(
  transaction: Transaction<Cell, Views>,
  { control, outcome, state, wrote }: Settled,
  views: Views,
): Step<Cell, Views> => {
  const nothing = { undone: null, written: [] };
  const done = outcome === "succeeded";

  if (state === "none") {
    if (transaction.length === 0) {
      return { ...nothing, transaction, written: wrote };
    }
    if (done && keeps(control)) {
      return { transaction: [], undone: null, written: unpublished(transaction) };
    }
    const undone = undo(transaction, views);
    return outcome === "unknown" && keeps(control)
      ? {
          ...nothing,
          transaction: [],
          undone: { ...undone, views: [...undone.views, views], certain: false },
          written: unpublished(transaction),
        }
      : { ...nothing, transaction: [], undone };
  }
  if (state === "aborted") {
    const undone = undo(transaction, views);
    // Its changes are lost already, and its rollback brings the views back.
    return {
      ...nothing,
      transaction: [frame(null, undone.views[0] ?? views)],
      undone,
    };
  }
  if (done && control?.kind === "savepoint") {
    return { ...nothing, transaction: [...transaction, frame(control.name, views)] };
  }
  if (transaction.length === 0) {
    return {
      ...nothing,
      transaction: extend([frame(null, views)], { unpublished: wrote }),
    };
  }
  if (done && (control?.kind === "release" || control?.kind === "rollback-to")) {
    const at = transaction.findLastIndex((item) => item.savepoint === control.name);
    const inner = transaction.slice(Math.max(at, 0));
    const outer = transaction.slice(0, Math.max(at, 0));

    if (control.kind === "rollback-to") {
      const undone = undo(inner, views);
      return {
        ...nothing,
        transaction: [...outer, frame(control.name, transaction[at]?.views ?? views)],
        undone,
      };
    }
    return {
      ...nothing,
      transaction: extend(outer, {
        cells: inner.flatMap((item) => item.cells),
        unpublished: unpublished(inner),
        published: published(inner),
      }),
    };
  }
  return { ...nothing, transaction: extend(transaction, { unpublished: wrote }) };
};

/**
 * Ends the transaction with its session. `unsettled` is the statement the session was
 * running when the database may hold its effect, or null when it cannot.
 */
export const lose = <Cell, Views>(
  transaction: Transaction<Cell, Views>,
  unsettled: Pick<Settled, "control" | "wrote"> | null,
  views: Views,
): Step<Cell, Views> => ({
  transaction: [],
  undone: {
    ...undo(transaction, views),
    certain: unsettled === null || !keeps(unsettled.control),
  },
  written:
    unsettled !== null && (transaction.length === 0 || keeps(unsettled.control))
      ? [...unpublished(transaction), ...unsettled.wrote]
      : [],
});

/** Records a cell that succeeded, whose work an open transaction holds. */
export const succeed = <Cell, Views>(
  transaction: Transaction<Cell, Views>,
  cell: Cell,
): Transaction<Cell, Views> => extend(transaction, { cells: [cell] });

/** Publishes what the statements since the last call wrote, and answers those names. */
export const publish = <Cell, Views>(transaction: Transaction<Cell, Views>) => ({
  names: unpublished(transaction),
  transaction: transaction.map((item) => ({
    ...item,
    unpublished: [],
    published: union(item.published, item.unpublished),
  })),
});
