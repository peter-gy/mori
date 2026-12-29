/**
 * A Malloy notebook's run beside the edits, reads, and cancellations of its clients.
 *
 * A run reads the files its document imports, translates the cell, and has DuckDB
 * prepare and run the query, with a wait at each step. An edit is analyzed at any
 * moment and reads files of its own. A client reads the value a cell bound, or a page
 * of the table it showed, while the document has moved on or the run is forgotten.
 *
 * Each exported action is one step between two waits of `session.ts`. The query never
 * ends by itself, so only an interrupt that reaches it ends its run.
 *
 * @covers packages/@mori-malloy/src/internal/session.ts#refine 2dcb72b785b59694
 * @covers packages/@mori-malloy/src/internal/session.ts#launch.capture a8f7a339b83c4609
 * @covers packages/@mori-malloy/src/internal/session.ts#launch.evaluate 8b38d4aca560f97d
 * @covers packages/@mori-malloy/src/internal/session.ts#launch.working d8621c0a96b33719
 * @covers packages/@mori-malloy/src/internal/session.ts#stream 9ae5bc85880c40c5
 * @covers packages/@mori-core/src/internal/cells.ts#runCells b7a2997d4a29316a
 * @covers packages/@mori-core/src/internal/cells.ts#stoppable c13fc26d711dcd40
 * @covers packages/@mori-sql/src/DuckDbResults.ts#open b53c817f769a1467
 * @bounds one cell that imports two files, two versions of its code, one cancellation
 * @omits the order of cells, which `@mori/core/Graph` plans, and the text of the files,
 *   which a model keeps with its documents and so changes as the code does
 * @omits the second reading of a document after `mori.load`, which only a session with a
 *   `refine` of its own makes, and Malloy's has none
 * @mutation sharesImports runKnowsItsImports a run plans with the readings it made, not with those of a later analysis
 * @mutation readsDocument valueIsWhatTheRunBound a value read uses the code that ran
 * @mutation skipsRecheck cancelledRunEnds a query that was prepared meanwhile checks for a cancellation
 * @mutation deletesAtOnce pageFindsItsRows deleting a result waits for its reads
 * @module
 */
const variant = "none" as
  | "none"
  | "sharesImports"
  | "readsDocument"
  | "skipsRecheck"
  | "deletesAtOnce";

type Version = 1 | 2;
type File = "a" | "b";
const files: ReadonlyArray<File> = ["a", "b"];

let code: Version = 1;

// The run that is working, with the code of its document, the files it has read, and the
// names it knows from them.
let run: "idle" | "importing" | "translating" | "preparing" | "querying" = "idle";
let running: Version = 1;
let found: ReadonlyArray<File> = [];
let known: ReadonlyArray<File> = [];
let analyzing = false;
// The signal of the work, and whether an interrupt reached the running query.
let aborted = false;
let interrupted = false;
let cancels = 0;

// What the cell's last success bound, and whether its result's rows are stored.
let bound: Version | null = null;
let stored = false;
// Whether the notebook forgot the run, and whether a page is being read.
let forgotten = false;
let paging = false;

let missedImport = false;
// The last value a client read, with the one its execution had bound.
let read: { readonly value: Version; readonly of: Version } | null = null;
let lostRows = false;

export const edit = () => {
  if (code === 1) {
    code = 2;
  }
};

// The notebook has every edit analyzed as it commits it, also while a run starts.
export const analyzeEdit = () => {
  analyzing = !analyzing;
  if (variant === "sharesImports" && analyzing) {
    known = [];
  }
};

export const begin = () => {
  if (run !== "idle" || bound === code) {
    return;
  }
  run = "importing";
  running = code;
  found = [];
  known = [];
  bound = null;
};

/** @fair */
export const readImport = (file: File) => {
  if (run === "importing" && !found.includes(file)) {
    found = [...found, file];
    known = [...known, file];
  }
};

/** @fair */
export const plan = () => {
  if (run !== "importing" || found.length < files.length) {
    return;
  }
  missedImport = missedImport || known.length < files.length;
  run = aborted ? "idle" : "translating";
  aborted = false;
  found = [];
  known = [];
};

// `stream` checks the signal before it has DuckDB prepare the query.
/** @fair */
export const translate = () => {
  if (run === "translating") {
    run = aborted ? "idle" : "preparing";
    aborted = false;
  }
};

// `stream` checks it again before the query runs.
/** @fair */
export const prepare = () => {
  if (run !== "preparing") {
    return;
  }
  if (aborted && variant !== "skipsRecheck") {
    run = "idle";
    aborted = false;
    return;
  }
  run = "querying";
};

export const answer = () => {
  if (run !== "querying" || aborted) {
    return;
  }
  run = "idle";
  bound = running;
  stored = true;
  forgotten = false;
};

/** @fair */
export const unwind = () => {
  if (run === "querying" && interrupted) {
    run = "idle";
    aborted = false;
    interrupted = false;
  }
};

// `working`: DuckDB interrupts a query that runs, and one that is being prepared goes on.
export const cancel = () => {
  if (run === "idle" || aborted || cancels === 1) {
    return;
  }
  cancels += 1;
  aborted = true;
  interrupted = run === "querying";
};

export const readValue = () => {
  if (bound === null) {
    return;
  }
  const value = variant === "readsDocument" ? code : bound;
  if (read?.value !== value || read.of !== bound) {
    read = { value, of: bound };
  }
};

export const beginPage = () => {
  if (stored && !forgotten && !paging) {
    paging = true;
  }
};

/** @fair */
export const endPage = () => {
  if (paging) {
    paging = false;
    lostRows = lostRows || !stored;
  }
};

export const forget = () => {
  if (stored && !forgotten) {
    forgotten = true;
  }
};

/** @fair */
export const deleteRows = () => {
  if (forgotten && stored && (!paging || variant === "deletesAtOnce")) {
    stored = false;
  }
};

export const runKnowsItsImports = () => !missedImport;

// A value read names the execution that bound it.
export const valueIsWhatTheRunBound = () => read === null || read.value === read.of;

export const pageFindsItsRows = () => !lostRows;

const runEnded = () => run === "idle";

/** @leadsTo runEnded */
export const cancelledRunEnds = () => aborted;
