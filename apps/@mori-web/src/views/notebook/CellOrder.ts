/**
 * Cell moves: the order a move starts from, where the cell lands, and how moves made
 * before the host confirms the last one wait their turn.
 *
 * A {@link Lift} freezes the order the user saw when the gesture began, with the order
 * etag it was read at. Dropping it sends one `set_order` against that etag, so a peer's
 * reorder during the gesture fails the edit with `412` instead of being overwritten.
 *
 * The view shows a move at once. Its {@link Pending} order stays on screen until the
 * stream shows the revision the host gave the move. A move made while one is in flight joins its queue
 * as "place this cell after that one", and is replayed on the host's next order, so a
 * peer's reorder that lands in between is kept.
 *
 * @module
 */
import type * as EditPlan from "@mori/clients/Edit";
import type * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";

type SetOrder = Extract<EditPlan.Change, { kind: "set_order" }> & {
  readonly base_etag: string;
};

/** A cell picked up by a pointer or the keyboard, and the slot it would land in. */
export const Lift = Schema.Struct({
  cell: Schema.String,
  from: Schema.Number,
  to: Schema.Number,
  /** The order on screen when the cell was picked up. */
  order: Schema.Array(Schema.String),
  /** The order etag that order was read at, or null while another move is pending. */
  base: Schema.NullOr(Schema.String),
  via: Schema.Literals(["pointer", "keyboard"]),
});
export type Lift = typeof Lift.Type;

/** One queued move: place `cell` right after `after`, or first when it is null. */
const Placement = Schema.Struct({
  cell: Schema.String,
  after: Schema.NullOr(Schema.String),
});
type Placement = typeof Placement.Type;

/** The order the view shows while a move waits for the host. */
export const Pending = Schema.Struct({
  /** The cell moved last, which a failure names. */
  cell: Schema.String,
  order: Schema.Array(Schema.String),
  /**
   * The document version the host gave the move, or null until it answers. An order etag
   * would not do, since a peer who moves the cell back brings the earlier one back.
   */
  accepted: Schema.NullOr(Schema.Number),
  /** Moves made while the edit was in flight. */
  queue: Schema.Array(Placement),
});
export type Pending = typeof Pending.Type;

/** What the host has, when the notebook can be reordered. */
export interface Host {
  readonly order: ReadonlyArray<string>;
  /** The order's etag, which a move names as its precondition. */
  readonly base: string;
  /** The document version the order was read at. */
  readonly version: number;
}

/** The host's order, once its snapshot is complete and when the user may edit it. */
export function host(snapshot: Snapshot.Snapshot): Host | undefined {
  return snapshot.phase !== "snapshot" &&
    snapshot.document !== null &&
    snapshot.operations.includes("notebook.edit") &&
    snapshot.document.order.length === snapshot.cells.length
    ? {
        order: snapshot.document.order,
        base: snapshot.document.orderEtag,
        version: snapshot.document.version,
      }
    : undefined;
}

/** `order` with `cell` taken out and put back at index `to`. */
export function moved(
  order: ReadonlyArray<string>,
  cell: string,
  to: number,
): ReadonlyArray<string> {
  const rest = order.filter((id) => id !== cell);
  const at = Math.max(0, Math.min(to, rest.length));

  return [...rest.slice(0, at), cell, ...rest.slice(at)];
}

/** `order` with `cell` placed right after `after`, or first. A missing anchor keeps `order`. */
function placed(order: ReadonlyArray<string>, { cell, after }: Placement) {
  if (!order.includes(cell) || (after !== null && !order.includes(after))) {
    return order;
  }
  const rest = order.filter((id) => id !== cell);

  return moved(rest, cell, after === null ? 0 : rest.indexOf(after) + 1);
}

/** The placement that puts `cell` where `order` has it. */
const placementIn = (order: ReadonlyArray<string>, cell: string): Placement => ({
  cell,
  after: order[order.indexOf(cell) - 1] ?? null,
});

const same = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((id, index) => b[index] === id);

/**
 * The order the notebook shows: the order a lift froze or a pending move shows, else
 * the host's. Cells the order doesn't name yet follow it, and cells gone are dropped.
 */
export function shown(
  snapshot: Snapshot.Snapshot,
  lift: Lift | null,
  pending: Pending | null,
): ReadonlyArray<Snapshot.Cell> {
  const order = lift?.order ?? pending?.order;
  if (order === undefined) {
    return snapshot.cells;
  }
  const at = new Map(order.map((id, index) => [id, index]));

  return [...snapshot.cells].sort(
    (a, b) =>
      (at.get(a.id) ?? order.length + a.index) -
      (at.get(b.id) ?? order.length + b.index),
  );
}

/**
 * Picks `cell` up from the order on screen. Undefined when the notebook can't be
 * reordered, as when it is read-only, not live yet, or still arriving.
 */
export function lift(
  snapshot: Snapshot.Snapshot,
  pending: Pending | null,
  cell: string,
  via: Lift["via"],
): Lift | undefined {
  const known = host(snapshot);
  if (known === undefined) {
    return undefined;
  }
  const order = pending?.order ?? known.order;
  const from = order.indexOf(cell);

  return from < 0
    ? undefined
    : { cell, from, to: from, order, base: pending === null ? known.base : null, via };
}

/** Moves a keyboard lift's landing slot for an arrow, Home or End. Other keys keep it. */
export function step(lift: Lift, key: string): Lift {
  const last = lift.order.length - 1;
  const to =
    key === "ArrowUp"
      ? lift.to - 1
      : key === "ArrowDown"
        ? lift.to + 1
        : key === "Home"
          ? 0
          : key === "End"
            ? last
            : lift.to;

  return { ...lift, to: Math.max(0, Math.min(to, last)) };
}

/** What dropping a lift does: nothing, send an edit, or wait behind the pending one. */
export type Drop =
  | { readonly _tag: "Unmoved" }
  | { readonly _tag: "Sent"; readonly pending: Pending; readonly change: SetOrder }
  | { readonly _tag: "Queued"; readonly pending: Pending };

/**
 * Drops a lift at index `to` of the order it froze.
 *
 * A lift made while another move was pending has no etag of its own. If that move has
 * settled by the drop, the placement is applied to the host's current order instead.
 */
export function drop(
  lift: Lift,
  pending: Pending | null,
  known: Host | undefined,
  to: number,
): Drop {
  const order = moved(lift.order, lift.cell, to);
  if (same(order, lift.order) || known === undefined) {
    return { _tag: "Unmoved" };
  }
  if (pending !== null) {
    return {
      _tag: "Queued",
      pending: {
        ...pending,
        cell: lift.cell,
        order,
        queue: [...pending.queue, placementIn(order, lift.cell)],
      },
    };
  }
  const change =
    lift.base === null
      ? retry(known, lift.cell, anchorOf(order, lift.cell))
      : ({ kind: "set_order", order, base_etag: lift.base } as const);

  return change === undefined
    ? { _tag: "Unmoved" }
    : {
        _tag: "Sent",
        pending: {
          cell: lift.cell,
          order: change.order,
          accepted: null,
          queue: [],
        },
        change,
      };
}

/**
 * What a pending move does once the host's order is known: wait for the host, finish,
 * or send the queued moves replayed on the host's order.
 */
export function settle(
  pending: Pending,
  known: Host | undefined,
): Pending | null | { readonly pending: Pending; readonly change: SetOrder } {
  if (pending.accepted === null) {
    return pending;
  }
  if (known === undefined) {
    return null;
  }
  if (known.version < pending.accepted) {
    return pending;
  }
  const order = pending.queue.reduce(placed, known.order);
  if (pending.queue.length === 0 || same(order, known.order)) {
    return null;
  }

  return {
    pending: { ...pending, order, accepted: null, queue: [] },
    change: { kind: "set_order", order, base_etag: known.base },
  };
}

/** Where `cell` sits in `order`: after which cell, or first. */
export const anchorOf = (order: ReadonlyArray<string>, cell: string) =>
  placementIn(order, cell).after;

/** The order that puts `cell` back after `after` in the host's order, or undefined. */
export function retry(
  known: Host,
  cell: string,
  after: string | null,
): SetOrder | undefined {
  const order = placed(known.order, { cell, after });

  return same(order, known.order)
    ? undefined
    : { kind: "set_order", order, base_etag: known.base };
}
