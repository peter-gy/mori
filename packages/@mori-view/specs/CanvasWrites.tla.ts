/**
 * Canvas writes of a browser to a canvas that others write too, kept in a layout file or
 * in the document's app config. The browser writes through @mori/view's CanvasWrites,
 * whose functions the spec calls, one write at a time on the revision its view shows. A
 * peer is any other writer, such as a second browser or an agent. It writes only over the
 * revision it read, so each of its writes is one step here. It moves a node of its own,
 * and it puts the canvas back as it was at the start.
 *
 * A patch sets one node's place to the change that moved it, which is how `Canvas.Patch`
 * positions merge. A writer puts a whole canvas in place of the old one, so one that
 * wrote over a revision it had not read would undo a move.
 *
 * `LayoutFile.write` takes two steps, so a peer can act between them: it reads the file
 * and compares the etag, and then it replaces the file under the lock on its directory
 * only while the file is still the one it read. `Files.save` does the second in one step
 * for every process that takes the lock, which `FileSave.tla.ts` checks on its own. A
 * document checks the base and applies the write at once, which is the same with nothing
 * in between. A file's etag is new with every write. An app config's etag names its
 * content, so it comes back with an earlier canvas, and the document's version counts.
 *
 * An answer reaches the browser later or never. A view draws the latest revision and may
 * skip those before it.
 *
 * A page that loads again goes on with the writes its tab kept. It sends a write to a
 * document again under the same key, and gets the answer of the first. A layout file
 * takes no keys, so the page counts that write as one without an answer, and what the
 * earlier page sent can still land. The provider that holds the writes can also start again
 * in the same page, and goes on in the same way.
 *
 * @covers packages/@mori-view/src/internal/patches.ts 7b8b49216cae40a8
 * @covers packages/@mori-core/src/LayoutFile.ts 3f59ee26369f7958
 * @covers apps/@mori-web/src/views/canvas/CanvasChanges.ts#KeepBoards 5e244b6550e56d29
 * @covers apps/@mori-web/src/views/canvas/CanvasChanges.ts#stored 8af58f062dfecb03
 * @covers apps/@mori-web/src/views/canvas/CanvasChanges.ts#unanswered b827cf1b102c0387
 * @covers apps/@mori-web/src/views/canvas/CanvasChanges.ts#CanvasChanges 911b769e8c375712
 * @bounds one browser with two moves of one node, or one change that changes nothing, a peer with one move of another node and one step back to the start, one lost answer, one reload or one more start of the provider in the page
 * @omits a write the host refuses for good, which drops its patch and says so. A notebook that leaves its host, whose canvas goes with it. The pane, since the app holds the writes: `CanvasChanges.test.ts` covers that.
 * @mutation comparesEtags deadlock the versions in `shows`, so a browser waits forever for a canvas that someone took back
 * @mutation dropsStale ownMoveStaysOnScreen the patch of a write that met a newer canvas
 * @mutation dropsUnanswered ownMoveStaysOnScreen the patch of a write whose answer was lost
 * @mutation keepsEarlier ownMoveStaysOnScreen the order in which `failed` merges, so a refused write lands on top of what the person did since
 * @mutation forgetsAccepted ownMoveStaysOnScreen the accepted write kept on top until the stream shows it
 * @mutation forgetsOnReload ownMoveStaysOnScreen the tab's storage, so a page that loads again still has the changes on their way
 * @mutation awaitsNobody deadlock the look at the write that was out in `stored`, so a page does not wait for an answer that went to the page before it
 * @mutation startsFromLoad ownMoveStaysOnScreen the read of what the tab keeps as the provider starts, so one that starts a second time in a page has what was done since the page loaded
 * @mutation overwritesUnread peersMovesStay the second look at the revision as a writer replaces the canvas
 * @module
 */
import * as Patches from "../src/internal/patches.ts";

const variant = "none" as
  | "none"
  | "comparesEtags"
  | "dropsStale"
  | "dropsUnanswered"
  | "keepsEarlier"
  | "forgetsAccepted"
  | "forgetsOnReload"
  | "awaitsNobody"
  | "startsFromLoad"
  | "overwritesUnread";

/** A canvas: which of the browser's moves placed its node, and whether the peer moved its. */
interface Canvas {
  readonly own: 0 | 1 | 2;
  readonly peer: boolean;
}

/** The browser's change, with nothing in it when it leaves the canvas as it is. */
interface Patch {
  readonly own?: 1 | 2;
}

/** A canvas in its place, the `version`th. */
interface Held {
  readonly canvas: Canvas;
  readonly version: number;
}

const start: Canvas = { own: 0, peer: false };

// Where the canvas is kept, once the view knows.
let keeper: "unknown" | "file" | "document" = "unknown";
let held: Held = { canvas: start, version: 0 };

// The browser's writes, the canvas its view shows, the write the gateway is about to put
// in place, and the answer on its way back.
const nothing: Patches.State<Patch> = {
  pending: null,
  sending: null,
  accepted: null,
  failedOn: null,
};
let writes = nothing;
let shown: Held = held;
let staged: Held | null = null;
/** A write nobody waits for any more, which the gateway is about to put in place. */
let left: Held | null = null;
let answer: { readonly ok: boolean; readonly written: Patches.Revision } | null = null;

let moves: 0 | 1 | 2 | "reapplied" = 0;
let losses = 0;
/** How often the writes started again, with the page or in it. */
let starts = 0;
let peerMoved = false;
let peerRestored = false;

const revisionOf = ({ canvas, version }: Held): Patches.Revision =>
  keeper === "file"
    ? { etag: String(version), version: null }
    : {
        etag: String(canvas.own) + (canvas.peer ? "+" : ""),
        version: variant === "comparesEtags" ? null : version,
      };
const merge = (earlier: Patch, later: Patch): Patch => ({ ...earlier, ...later });
const apply = (canvas: Canvas, patch: Patch): Canvas => ({ ...canvas, ...patch });

export const open = (kept: "file" | "document") => {
  if (keeper === "unknown") {
    keeper = kept;
  }
};

// change(): a person drags a node, twice.
export const drag = () => {
  if (keeper === "unknown" || (moves !== 0 && moves !== 1)) {
    return;
  }
  moves = moves === 0 ? 1 : 2;
  writes = Patches.change(writes, { own: moves }, merge);
};

// change() with a patch that leaves the canvas as it is, as an unchanged spec applies.
export const reapply = () => {
  if (keeper !== "unknown" && moves === 0) {
    moves = "reapplied";
    writes = Patches.change(writes, {}, merge);
  }
};

// Puts `canvas` in place of the revision it was built on. A document keeps its version
// while its content stays the same.
const install = (canvas: Canvas, on: number): boolean => {
  if (on !== held.version && variant !== "overwritesUnread") {
    return false;
  }
  const same = canvas.own === held.canvas.own && canvas.peer === held.canvas.peer;
  if (keeper === "file" || !same) {
    held = { canvas, version: held.version + 1 };
  }
  return true;
};

const replace = (next: Held) => {
  const ok = install(next.canvas, next.version);
  answer = { ok, written: revisionOf(held) };
};

// advance() in CanvasChanges with the revision the view shows, then the host's look at
// it. A document applies the write with that look.
export const send = () => {
  if (staged !== null || answer !== null) {
    return;
  }
  const sent = Patches.send(writes, revisionOf(shown));
  if (sent === null) {
    return;
  }
  writes = sent.state;
  if (sent.write.base.etag !== revisionOf(held).etag) {
    answer = { ok: false, written: revisionOf(held) };
    return;
  }
  const next = {
    canvas: apply(shown.canvas, sent.write.patch),
    version: held.version,
  };
  if (keeper === "document") {
    replace(next);
  } else {
    staged = next;
  }
};

// LayoutFile.write(): replace() installs the canvas under the directory's lock.
export const commit = () => {
  if (staged !== null) {
    replace(staged);
    staged = null;
  }
};

// The same for a write whose page went, so its answer reaches nobody.
export const commitLeft = () => {
  if (left !== null) {
    install(left.canvas, left.version);
    left = null;
  }
};

const fail = (failure: Patches.Failure) => {
  writes = Patches.failed(
    writes,
    failure,
    variant === "keepsEarlier" ? (earlier, later) => merge(later, earlier) : merge,
  );
};

// SucceededWrite and FailedWrite in CanvasChanges.
export const respond = () => {
  const reply = answer;
  if (reply === null) {
    return;
  }
  answer = null;
  if (!reply.ok) {
    fail(variant === "dropsStale" ? "refused" : "stale");
    return;
  }
  const next = Patches.succeeded(writes, reply.written, revisionOf(shown));
  writes = variant === "forgetsAccepted" ? { ...next, accepted: null } : next;
};

// The answer never arrives, and nobody knows whether the write landed.
export const lose = () => {
  if (answer !== null && losses === 0) {
    losses += 1;
    answer = null;
    fail(variant === "dropsUnanswered" ? "refused" : "unknown");
  }
};

// Waited in CanvasChanges, which follows a write without an answer.
export const retry = () => {
  if (writes.failedOn !== null && losses > 0) {
    writes = Patches.retried(writes);
  }
};

// The view draws the latest canvas.
export const observe = () => {
  if (shown.version !== held.version) {
    shown = held;
    writes = Patches.observed(writes, revisionOf(held));
  }
};

// stored() and the first snapshot in CanvasChanges.
const goOn = () => {
  if (keeper === "file") {
    left = staged;
    staged = null;
    answer = null;
    if (writes.sending !== null && variant !== "awaitsNobody") {
      fail("unknown");
      writes = Patches.retried(writes);
    }
  }
  shown = held;
  writes = Patches.observed(writes, revisionOf(held));
};

export const loadsAgain = () => {
  if (keeper === "unknown" || starts >= 1) {
    return;
  }
  starts += 1;
  if (variant === "forgetsOnReload") {
    writes = nothing;
  }
  goOn();
};

// The app takes the documents away and mounts them again in the same page, which had no
// writes as it loaded.
export const startsAgain = () => {
  if (keeper === "unknown" || starts >= 1) {
    return;
  }
  starts += 1;
  if (variant === "startsFromLoad") {
    writes = nothing;
  }
  goOn();
};

export const peerMoves = () => {
  if (keeper !== "unknown" && !peerMoved) {
    peerMoved = true;
    held = { canvas: { ...held.canvas, peer: true }, version: held.version + 1 };
  }
};

// Someone takes back everything done so far.
export const peerRestores = () => {
  if (peerRestored || (held.canvas.own === 0 && !held.canvas.peer)) {
    return;
  }
  peerRestored = true;
  held = { canvas: start, version: held.version + 1 };
};

const settled = () => Patches.settled(writes) && shown.version === held.version;

export const stops = () => {
  if (moves !== 0 && left === null && settled()) {
    process.exit();
  }
};

// Rules

/**
 * The last move stays on its person's screen from the drag on, unless it was taken back.
 * The screen shows the canvas in its place once the writes settled, so the move is there.
 */
export const ownMoveStaysOnScreen = () =>
  peerRestored ||
  moves === 0 ||
  moves === "reapplied" ||
  Patches.unshown(writes).reduce(apply, shown.canvas).own === moves;

/** The browser never undoes a move it has not seen. */
export const peersMovesStay = () => peerRestored || held.canvas.peer === peerMoved;
