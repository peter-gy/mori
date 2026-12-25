/**
 * What a notebook session shows while its stream drops, resumes and starts over.
 *
 * The host keeps the latest record of each object with its position, and the last
 * removal, as `Records.ts` in @mori/core does. It answers a request for a stream with
 * what came after the cursor, or with `reset` and a snapshot when the cursor is another
 * process's. A reader that falls behind is handed nothing more until it took what it
 * holds, and is then answered the same way on the connection it has. Every event travels
 * on its own, so a connection may drop between any two. The client's side is the shipped code: where
 * it resumes, and what it folds and shows.
 *
 * An edit changes both cells of the document and ends with the document, whose etag is
 * the edit. A run leaves the host, or is lost with the process that had it.
 *
 * @covers packages/@mori-clients/src/internal/records.ts 7c8c68c10edb4b6a
 * @covers packages/@mori-clients/src/Session.ts#NotebookSession c0f1b76e6ba0f3b9
 * @covers packages/@mori-clients/src/Client.ts#follow 5e2301f103a47beb
 * @covers packages/@mori-core/src/Records.ts#make eee87eca23b6f7c3
 * @bounds two cells, one edit, one run, one restart, one dropped connection
 * @omits Refusals, backoff and deadlines: they decide when a request goes out, which here is at any time.
 * @omits A cursor older than the removals a host keeps, which it answers as it does another process's.
 * @omits The other records, which are folded by id as the run is, and custom events, which no state depends on.
 * @mutation showsEachCell oneRevisionAtATime The session would show each cell of an edit as it arrives.
 * @mutation forgetsOnReset neverGoesBlank A reset would take the notebook off the screen until the snapshot ends.
 * @mutation ignoresReset quietMeansCurrent Records of the last process would stay among those of the next.
 * @mutation neverCatchesUp deadlock A reader that fell behind would hear nothing more.
 * @mutation neverResumes deadlock A client that lost its connection would not ask for another.
 * @module
 */
import * as Records from "../src/internal/records.ts";

const variant = "none" as
  | "none"
  | "showsEachCell"
  | "forgetsOnReset"
  | "ignoresReset"
  | "neverCatchesUp"
  | "neverResumes";

interface Frame {
  readonly event: "a" | "b" | "document" | "run" | "run.removed" | "reset" | "ready";
  readonly id: string | undefined;
  readonly edit: number;
}

/** What the session folds: `NotebookState` with two cells and one run. */
interface State {
  readonly phase: "snapshot" | "replay" | "live";
  readonly cells: { readonly a: number; readonly b: number };
  readonly syntax: null;
  readonly document: { readonly etag: string } | null;
  readonly run: boolean;
}

const blank: State = {
  phase: "snapshot",
  cells: { a: -1, b: -1 },
  syntax: null,
  document: null,
  run: false,
};

// The host: the process, its last position, the edit its document is from with the
// position of the first record it wrote, and the run with its removal.
let epoch: 1 | 2 = 1;
let last = 4;
let edit = 0;
let editedAt = 1;
let run = true;
let removedAt = 0;

// The connection: closed, a request with its cursor on its way, or the frames to arrive.
let link: "closed" | "asked" | "open" = "closed";
let asked: string | undefined = undefined;
let wire: ReadonlyArray<Frame> = [];
let drops = 0;
// The last position a reader that fell behind was handed, and how often one fell behind.
let behind: number | "none" = "none";
let slowdowns = 0;

// The client.
let position = Records.from(undefined);
let records: Records.Records<State> = { current: blank, held: null };
let view: State = blank;

const idAt = (at: number) => String(epoch) + "-" + String(at);

const send = (frames: ReadonlyArray<Frame>) => {
  if (link === "open" && behind === "none") {
    wire = [...wire, ...frames];
  }
};

/** The records of the document's cells and the document, in the order an edit writes them. */
const written = (named: boolean): ReadonlyArray<Frame> => [
  { event: "a", id: named ? idAt(editedAt) : undefined, edit },
  { event: "b", id: named ? idAt(editedAt + 1) : undefined, edit },
  { event: "document", id: named ? idAt(editedAt + 2) : undefined, edit },
];

/** publish(): an edit writes the cells it changed and then the document, in one step. */
export const change = () => {
  if (edit === 1) {
    return;
  }
  edit = 1;
  editedAt = last + 1;
  last += 3;
  send(written(true));
};

/** The host releases the run, and keeps the removal for a client that resumes. */
export const release = () => {
  if (!run) {
    return;
  }
  run = false;
  last += 1;
  removedAt = last;
  send([{ event: "run.removed", id: idAt(last), edit: 0 }]);
};

const show = (event: string | undefined) => {
  view =
    variant === "showsEachCell"
      ? Records.shown(records)
      : Records.grouped(view, records, event);
};

/** The connection breaks, and what was on its way is lost. */
const disconnect = () => {
  if (link === "open") {
    records = Records.reconnect(records, blank);
    show(undefined);
  }
  link = "closed";
  asked = undefined;
  wire = [];
  behind = "none";
};

export const drop = () => {
  if (drops === 1 || link === "closed") {
    return;
  }
  drops = 1;
  disconnect();
};

/** Another process takes the address, with the document as it was saved and no run. */
export const restart = () => {
  if (epoch === 2) {
    return;
  }
  epoch = 2;
  last = 3;
  editedAt = 1;
  run = false;
  removedAt = 0;
  disconnect();
};

/**
 * connect(): asks for the stream after the last event the client holds.
 */
export const connect = () => {
  if (link !== "closed" || (variant === "neverResumes" && drops === 1)) {
    return;
  }
  link = "asked";
  asked = position.cursor;
};

/** The position a cursor names, or -1 for one this process cannot resume from. */
const since = (cursor: string | undefined) => {
  for (let at = 0; at <= last; at += 1) {
    if (cursor === idAt(at)) {
      return at;
    }
  }
  return -1;
};

/** opening(): what a reader missed since `from`, or a snapshot, then `ready`. */
const opening = (from: number, isNew: boolean): ReadonlyArray<Frame> => {
  const removal: Frame = { event: "run.removed", id: idAt(removedAt), edit: 0 };
  const ready: Frame = { event: "ready", id: idAt(last), edit: 0 };
  if (from >= 0) {
    const cells = written(true).filter((_, index) => editedAt + index > from);
    const gone = removedAt > from ? [removal] : [];
    return removedAt > editedAt
      ? [...cells, ...gone, ready]
      : [...gone, ...cells, ready];
  }
  const reset: ReadonlyArray<Frame> = isNew
    ? []
    : [{ event: "reset", id: undefined, edit: 0 }];
  const runs: ReadonlyArray<Frame> = run
    ? [{ event: "run", id: undefined, edit: 0 }]
    : [];
  return [...reset, ...written(false), ...runs, ready];
};

/** open(): the host answers a request for the stream. */
export const open = () => {
  if (link !== "asked") {
    return;
  }
  wire = opening(since(asked), asked === undefined);
  link = "open";
  asked = undefined;
};

/** write(): the reader holds as much as it may, so it is handed nothing from here on. */
export const fallBehind = () => {
  if (link !== "open" || behind !== "none" || slowdowns === 1) {
    return;
  }
  slowdowns = 1;
  behind = last;
};

/**
 * open(): the reader took what it held, and is sent what it missed, or a snapshot when the
 * host no longer keeps a removal since then.
 */
export const catchUp = (forgotten: boolean) => {
  if (behind === "none" || wire.length > 0 || variant === "neverCatchesUp") {
    return;
  }
  wire = opening(forgotten ? -1 : behind, false);
  behind = "none";
};

const reduce = (state: State, frame: Frame): State => {
  switch (frame.event) {
    case "a":
      return { ...state, cells: { a: frame.edit, b: state.cells.b } };
    case "b":
      return { ...state, cells: { a: state.cells.a, b: frame.edit } };
    case "document":
      return { ...state, document: { etag: String(frame.edit) } };
    case "run":
      return { ...state, run: true };
    case "run.removed":
      return { ...state, run: false };
    default:
      return { ...state, phase: "live" };
  }
};

/**
 * The next event reaches the session, as its subscription handles one.
 */
export const deliver = () => {
  const frame = wire[0];
  if (frame === undefined) {
    return;
  }
  wire = wire.slice(1);
  if (frame.event !== "reset") {
    records = Records.fold(records, reduce(records.current, frame));
  } else if (variant === "forgetsOnReset") {
    records = { current: blank, held: null };
  } else if (variant !== "ignoresReset") {
    records = Records.reset(records, blank);
  }
  position = Records.after(position, frame);
  show(frame.event);
};

const quiet = () => link === "open" && wire.length === 0 && behind === "none";

// Rules

/** Once the network is quiet, the session shows what the host holds. */
export const quietMeansCurrent = () =>
  !quiet() ||
  (view.phase === "live" &&
    view.cells.a === edit &&
    view.cells.b === edit &&
    view.document?.etag === String(edit) &&
    view.run === run);

/** The cells on show are those of the document on show. */
export const oneRevisionAtATime = () =>
  view.phase === "snapshot" ||
  (view.cells.a === view.cells.b && view.document?.etag === String(view.cells.a));

/**
 * A notebook the session showed whole stays on show until the next one is whole.
 *
 * @always
 */
export const neverGoesBlank = (before: { view: State }) =>
  before.view.phase === "snapshot" || view.phase !== "snapshot";

export const stops = () => {
  if (quiet() && edit === 1 && !run && epoch === 2 && drops === 1) {
    process.exit();
  }
};
