/**
 * A person who moves a notebook's cells while a peer reorders them too.
 *
 * `CellOrder` decides what a move sends and what the page shows, and the spec calls it as
 * the Notebook view does. The host takes an order against the order etag it holds, which
 * names the order, so an order that is taken back brings its etag back. The document
 * counts its versions. The stream shows the latest document and may skip those before
 * it. A lift freezes the order on screen, and the person drops the cell later.
 *
 * @covers apps/@mori-web/src/views/notebook/CellOrder.ts#lift b2cff6114c40435b
 * @covers apps/@mori-web/src/views/notebook/CellOrder.ts#drop de5a6fbe7c3a7b1e
 * @covers apps/@mori-web/src/views/notebook/CellOrder.ts#settle a3f450b04ddd724a
 * @bounds three cells, two moves by the person, one reorder by the peer, which may take the person's move back
 * @omits cells that come and go, which `CellOrder.test.ts` covers. A stream that is lost, during which nobody moves a cell. An answer that is lost, which ends the move with a notice that offers it again.
 * @mutation comparesEtags deadlock the versions in `settle`, so a page waits forever for an order that a peer took back
 * @mutation dropsQueue movesArriveOrAreRefused the moves made while another is on its way
 * @mutation namesLatest peersAreNotOverwritten the etag a lift was read at, so a drop replaces an order the person never saw
 * @mutation showsTheStream moveStaysOnScreen the pending order on screen until the stream has it
 * @module
 */
import * as CellOrder from "../src/views/notebook/CellOrder.ts";

const variant = "none" as
  | "none"
  | "comparesEtags"
  | "dropsQueue"
  | "namesLatest"
  | "showsTheStream";

type Order = ReadonlyArray<string>;

/** The document's order, and the version of the document that has it. */
interface Held {
  readonly order: Order;
  readonly version: number;
}

const start: Order = ["a", "b", "c"];

let host: Held = { order: start, version: 1 };
let stream: Held = host;
let lifted: CellOrder.Lift | null = null;
let pending: CellOrder.Pending | null = null;
/** A `set_order` on its way, and the etag of the order its person last saw. */
let request: {
  readonly order: Order;
  readonly base: string;
  readonly seen: string;
} | null = null;
let answer: { readonly ok: boolean; readonly version: number } | null = null;
let moves = 0;
let peer: "none" | "reordered" | "restored" = "none";

// For the rules: whether the page told the person that a move went back, whether a move
// replaced an order its person had not seen, and the place the last move gave its cell.
let told = false;
let overwrote = false;
let placed: { readonly cell: string; readonly first: boolean } | null = null;

const etagOf = (order: Order) => order.join();
const known = (): CellOrder.Host => ({
  order: stream.order,
  base: etagOf(stream.order),
  version: stream.version,
});

const send = (
  change: { readonly order: Order; readonly base_etag: string },
  seen: string,
) => {
  request = { order: change.order, base: change.base_etag, seen };
};

// pickUp: the first move takes `a` to the end, and the second takes `c` to the front.
export const pickUp = () => {
  if (lifted !== null || moves >= 2) {
    return;
  }
  lifted =
    CellOrder.lift(known(), pending, moves === 0 ? "a" : "c", "keyboard") ?? null;
};

// commit in NotebookView.
export const letGo = () => {
  const lift = lifted;
  if (lift === null) {
    return;
  }
  const base = variant === "namesLatest" ? etagOf(host.order) : lift.base;
  const to = lift.cell === "a" ? 2 : 0;
  const result = CellOrder.drop({ ...lift, base }, pending, known(), to);
  lifted = null;
  moves += 1;
  if (result._tag === "Unmoved") {
    return;
  }
  told = false;
  placed = { cell: lift.cell, first: to === 0 };
  pending =
    variant === "dropsQueue" ? { ...result.pending, queue: [] } : result.pending;
  if (result._tag === "Sent") {
    send(result.change, lift.base ?? etagOf(stream.order));
  }
};

// The host applies the order if it still has the one the move started from.
export const arrive = () => {
  const move = request;
  if (move === null) {
    return;
  }
  request = null;
  if (move.base !== etagOf(host.order)) {
    answer = { ok: false, version: 0 };
    return;
  }
  overwrote ||= move.seen !== etagOf(host.order);
  host = { order: move.order, version: host.version + 1 };
  answer = { ok: true, version: host.version };
};

// followPending in NotebookView.
const follow = (next: CellOrder.Pending | null) => {
  if (next === null) {
    pending = null;
    return;
  }
  const step = CellOrder.settle(
    next,
    variant === "comparesEtags" && etagOf(stream.order) === etagOf(start)
      ? { ...known(), version: 0 }
      : known(),
  );
  if (step !== null && "change" in step) {
    ({ pending } = step);
    send(step.change, etagOf(stream.order));
  } else {
    pending = step;
  }
};

// AcceptedMove and FailedMove.
export const respond = () => {
  const reply = answer;
  if (reply === null) {
    return;
  }
  answer = null;
  if (reply.ok) {
    follow(pending === null ? null : { ...pending, accepted: reply.version });
  } else {
    pending = null;
    lifted = null;
    told = true;
  }
};

// ChangedNotebook.
export const observe = () => {
  if (stream.version === host.version) {
    return;
  }
  stream = host;
  follow(pending);
};

export const reorder = () => {
  if (peer === "none") {
    peer = "reordered";
    host = { order: ["b", "a", "c"], version: host.version + 1 };
  }
};

// Someone puts the cells back as they were.
export const restore = () => {
  if (peer === "none" && etagOf(host.order) !== etagOf(start)) {
    peer = "restored";
    host = { order: start, version: host.version + 1 };
  }
};

/** The order the page draws: the lifted cell's, then the move under way, then the stream's. */
const drawn = (): Order =>
  lifted?.order ??
  (variant === "showsTheStream" ? undefined : pending?.order) ??
  stream.order;

const quiet = () =>
  request === null && answer === null && stream.version === host.version;

export const stops = () => {
  if (moves === 2 && pending === null && quiet()) {
    process.exit();
  }
};

// Rules

const isPlaced = (order: Order) =>
  placed === null || order.at(placed.first ? 0 : -1) === placed.cell;

/** With nobody else at it, a move is in the document or its person was told it is not. */
export const movesArriveOrAreRefused = () =>
  peer !== "none" || told || pending !== null || !quiet() || isPlaced(host.order);

/** A peer's order is replaced only by a person whose page showed it. */
export const peersAreNotOverwritten = () => !overwrote;

/** A move stays on screen from the drop on, unless a peer moved cells too. */
export const moveStaysOnScreen = () => peer !== "none" || told || isPlaced(drawn());
