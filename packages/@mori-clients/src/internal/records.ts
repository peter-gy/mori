/**
 * What one event stream has said across its connections, and where it goes on.
 *
 * A stream opens with a snapshot that ends at `ready`. A client that lost its
 * connection resumes after the last event it holds, and one that lost it within a
 * snapshot, which cannot resume, starts again. On `reset` it discards what it holds.
 *
 * @module
 */

/** Where a stream resumes. */
export interface Position {
  /** The id of the last event since the snapshot ended, or undefined to start afresh. */
  readonly cursor: string | undefined;
  /** Whether a snapshot is arriving, whose events have no place to resume from. */
  readonly snapshot: boolean;
}

/** The position of a stream that resumes after `cursor`, or starts with a snapshot. */
export const from = (cursor: string | undefined): Position => ({
  cursor,
  snapshot: cursor === undefined,
});

/** The position after an event. */
export const after = (
  position: Position,
  frame: { readonly event: string; readonly id?: string | undefined },
): Position => {
  if (frame.event === "reset") {
    return from(undefined);
  }
  const snapshot = position.snapshot && frame.event !== "ready";
  return {
    snapshot,
    cursor: snapshot || frame.id === undefined ? position.cursor : frame.id,
  };
};

/** Records folded from a stream, with their place in it. */
export interface Folded {
  readonly phase: "snapshot" | "replay" | "live";
}

/**
 * The records of one stream across its connections.
 *
 * The last complete records stay on show from a `reset` until the snapshot that
 * replaces them ends.
 */
export interface Records<State extends Folded> {
  /** The records received since the last reset. */
  readonly current: State;
  /** The last complete records, while a snapshot that follows a reset arrives. */
  readonly held: State | null;
}

/** The records to show: the current ones, or the held ones while those are partial. */
export const shown = <State extends Folded>({ current, held }: Records<State>): State =>
  held ?? current;

/** Takes what an event made of the current records. `ready` completes them. */
export const fold = <State extends Folded>(
  records: Records<State>,
  next: State,
): Records<State> => ({
  current: next,
  held: next.phase === "snapshot" ? records.held : null,
});

/** Discards the records, as `reset` asks. */
export const reset = <State extends Folded>(
  records: Records<State>,
  empty: State,
): Records<State> => {
  const last = shown(records);
  return {
    current: empty,
    held: last.phase === "snapshot" ? null : { ...last, phase: "replay" },
  };
};

/** Expects the stream to resume, or to send its snapshot again when it was partial. */
export const reconnect = <State extends Folded>(
  { current, held }: Records<State>,
  empty: State,
): Records<State> => ({
  current: current.phase === "snapshot" ? empty : { ...current, phase: "replay" },
  held,
});

/** The records of a notebook that a live edit sends as one group. */
export interface Grouped extends Folded {
  readonly cells: unknown;
  readonly syntax: { readonly document_etag: string } | null;
  readonly document: { readonly etag: string } | null;
}

/**
 * The records to show after `event`, given the ones on show.
 *
 * A live edit is one group of records that ends with its document. The previous cells
 * and syntax stay alongside the previous document until that boundary, whatever order
 * the group's records come in. The records held during a resync may include the start
 * of a group whose end was lost, so they stay as they were shown until the snapshot
 * ends. A first snapshot permits any order. Syntax stays with the cells it describes
 * until the document's own arrives.
 */
export const grouped = <State extends Grouped>(
  before: Pick<State, "cells" | "syntax">,
  records: Records<State>,
  event: string | undefined,
): State => {
  const next = shown(records);
  const published =
    next.phase === "snapshot" ||
    (records.held === null &&
      (event === "document" || event === "notebook.removed" || event === "ready"));
  const described =
    next.syntax === null || next.syntax.document_etag === next.document?.etag;
  return {
    ...next,
    cells: published ? next.cells : before.cells,
    syntax: published && described ? next.syntax : before.syntax,
  };
};
