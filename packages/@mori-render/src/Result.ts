/**
 * How the views name a cell's result: its state in a word, why it is outdated, and
 * how long it took.
 *
 * @module
 */
import type * as Snapshot from "@mori/view/Snapshot";

/**
 * A short phrase for a cell's state: the reason for an outdated one, or its state, then
 * the residency of a result the live runtime does not hold, such as `current · ended`.
 */
export function statusText(
  cell: Pick<Snapshot.Cell, "status" | "reason" | "residency">,
): string {
  const state =
    cell.status === "outdated"
      ? (cell.reason ?? "outdated")
      : cell.status === "unexecuted"
        ? "not run"
        : cell.status;

  return cell.residency === "ended" || cell.residency === "restored"
    ? `${state} · ${cell.residency}`
    : state;
}

/** Why a skipped cell shows nothing, as its picture and alt text say it. */
export const skippedText = (cell: Pick<Snapshot.Cell, "detail">) =>
  cell.detail === null ? "Skipped" : `Skipped: ${cell.detail}`;

/** Why a cancelled cell shows nothing, as its picture and alt text say it. */
export const cancelledText = (cell: Pick<Snapshot.Cell, "startedAt">) =>
  cell.startedAt === null
    ? "Cancelled before it started"
    : "Cancelled before it finished";

/** What the reason for an outdated result means, in a phrase. */
export const reasonText: Record<Snapshot.Reason, string> = {
  edited: "Its code changed since it ran",
  updated: "A value it read was updated",
  replaced: "A value it read was bound again",
};

/**
 * An outdated cell's detail split into the change that started it and the cells it
 * travelled through, nearest last.
 *
 * The freshness engine nests its sentences: "margin comes from cell margin, which is
 * outdated: revenue comes from cell revenue, which is outdated: Cell growth changed
 * since it ran". This reads `Cell growth changed since it ran` via `revenue`.
 */
export function explain(detail: string) {
  const steps = detail.split(", which is outdated: ");
  const cause = steps.at(-1) ?? detail;
  const via = steps.slice(0, -1).flatMap((step) => {
    const match = /comes from (?:cell )?(\S+)$/.exec(step);

    return match?.[1] === undefined ? [] : [match[1]];
  });

  return { cause, via: via.toReversed() };
}

/** A duration in milliseconds as `840 ms`, `3.2 s`, or `2 min`. */
export function duration(ms: number): string {
  if (ms < 1000) {
    return `${Math.max(0, Math.round(ms))} ms`;
  }

  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  }

  return `${Math.round(ms / 60_000)} min`;
}

/** A byte count as `512 B`, `3.4 KiB`, or `12 MiB`. */
function size(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  const [value, unit] =
    bytes < 1024 ** 2 ? [bytes / 1024, "KiB"] : [bytes / 1024 ** 2, "MiB"];

  return `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
}

/** How a value crossed engines, as `3 B JSON, loaded in 2 ms`. */
export function transferText(transfer: {
  readonly bytes: number;
  readonly encoding: string;
  readonly materializeMs: number | null;
}): string {
  const loaded =
    transfer.materializeMs === null
      ? ""
      : `, loaded in ${duration(transfer.materializeMs)}`;

  return `${size(transfer.bytes)} ${transfer.encoding === "arrow" ? "Arrow" : "JSON"}${loaded}`;
}
