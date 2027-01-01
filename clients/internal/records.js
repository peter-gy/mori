/**
 * What one event stream has said across its connections, and where it goes on.
 *
 * A stream opens with a snapshot that ends at `ready`. A client that lost its
 * connection resumes after the last event it holds, and one that lost it within a
 * snapshot, which cannot resume, starts again. On `reset` it discards what it holds.
 *
 * @module
 */
/** The position of a stream that resumes after `cursor`, or starts with a snapshot. */
export const from = (cursor) => ({
    cursor,
    snapshot: cursor === undefined,
});
/** The position after an event. */
export const after = (position, frame) => {
    if (frame.event === "reset") {
        return from(undefined);
    }
    const snapshot = position.snapshot && frame.event !== "ready";
    return {
        snapshot,
        cursor: snapshot || frame.id === undefined ? position.cursor : frame.id,
    };
};
/** The records to show: the current ones, or the held ones while those are partial. */
export const shown = ({ current, held }) => held ?? current;
/** Takes what an event made of the current records. `ready` completes them. */
export const fold = (records, next) => ({
    current: next,
    held: next.phase === "snapshot" ? records.held : null,
});
/** Discards the records, as `reset` asks. */
export const reset = (records, empty) => {
    const last = shown(records);
    return {
        current: empty,
        held: last.phase === "snapshot" ? null : { ...last, phase: "replay" },
    };
};
/** Expects the stream to resume, or to send its snapshot again when it was partial. */
export const reconnect = ({ current, held }, empty) => ({
    current: current.phase === "snapshot" ? empty : { ...current, phase: "replay" },
    held,
});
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
export const grouped = (before, records, event) => {
    const next = shown(records);
    const published = next.phase === "snapshot" ||
        (records.held === null &&
            (event === "document" || event === "notebook.removed" || event === "ready"));
    const described = next.syntax === null || next.syntax.document_etag === next.document?.etag;
    return {
        ...next,
        cells: published ? next.cells : before.cells,
        syntax: published && described ? next.syntax : before.syntax,
    };
};
