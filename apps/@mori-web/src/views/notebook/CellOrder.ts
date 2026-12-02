/** Cell moves use the complete order and version the user saw at gesture start. @module */
import type * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";

/** The document order captured for one moving cell. */
export const Move = Schema.Struct({
  cell: Schema.String,
  base: Schema.String,
  order: Schema.Array(Schema.String),
});
export type Move = typeof Move.Type;

/** Capture an editable notebook's reading order for a keyboard or pointer move. */
export function capture(snapshot: Snapshot.Snapshot, cell: string): Move | undefined {
  if (
    snapshot.phase !== "live" ||
    snapshot.document === null ||
    !snapshot.operations.includes("notebook.edit")
  ) {
    return undefined;
  }
  return {
    cell,
    base: snapshot.document.orderEtag,
    order: snapshot.document.order,
  };
}

/** Place the moving cell on one side of a neighbor. An unchanged placement needs no edit. */
export function place(
  move: Move,
  anchor: string,
  after: boolean,
): Extract<Notebook.Change, { kind: "set_order" }> | undefined {
  const source = move.order.indexOf(move.cell);
  if (source < 0 || move.cell === anchor) {
    return undefined;
  }
  const order = [...move.order];
  order.splice(source, 1);
  const neighbor = order.indexOf(anchor);
  if (neighbor < 0) {
    return undefined;
  }
  const index = after ? neighbor + 1 : neighbor;
  if (index === source) {
    return undefined;
  }
  order.splice(index, 0, move.cell);
  return { kind: "set_order", order, base_etag: move.base };
}
