/**
 * A live value of a `Cells` engine between the clients that commit to it and the cells
 * that read it.
 *
 * A commit holds the notebook's control while it changes the value, the namespace, and
 * the variable's revision, and then asks the notebook to run the readers. No run begins
 * meanwhile, but one that began before goes on, and an edit can land between any two
 * steps. The notebook declines a run for a document an edit replaced, and answers with a
 * run of the same cells that has yet to begin when there is one. A run of the live cell
 * itself takes the name out of the namespace and loads the value again, which takes the
 * worker a while.
 *
 * An edit can be taken back. The document then reads as it did, under another version. If
 * it deleted the reader, the reader that came back is another cell, which shows no result
 * of a run that was accepted before.
 *
 * @covers packages/@mori-core/src/internal/cells.ts#backend.commitBinding 624cb6638fb2f3c4
 * @covers packages/@mori-core/src/internal/cells.ts#assign 9a85e0a32c485963
 * @covers packages/@mori-core/src/internal/cells.ts#rerun b719feab1555ac2f
 * @covers packages/@mori-core/src/internal/cells.ts#evaluate 124f1503f507e5b5
 * @covers packages/@mori-core/src/Notebook.ts#reserve 37c568c37ba661b3
 * @covers packages/@mori-core/src/Notebook.ts#schedule 52f5827ebd3a355a
 * @bounds one live value with one reader, two commits, one edit that changes another cell or deletes the reader, its undo, one rerun of the live cell
 * @omits cancelled and failed runs, which leave the reader without a current result, and the binding's own revision, which `BindingCommit` checks, and a cell that declares the value among other code. It compares what it ran with once it ended, and then is one more reader or assigns the new value in the step that binds the name, as `State.integration.test.ts` of @mori/cpp checks
 * @omits a trial that holds the namespace, which a commit waits for as `CellTrial` checks
 * @mutation updatesFirst currentReaderReadTheValue the revision advances before the namespace holds the value
 * @mutation asksOnce lastValueReachesItsReader a run the notebook declined is not asked for again
 * @mutation sharesBegunRun lastValueReachesItsReader a request is answered with a run that already began
 * @mutation loadsOnce lastValueReachesItsReader a load does not compare what it loaded with the value there is
 * @mutation alwaysQueues waitingReadersRunOnce every commit queues a run of its own
 * @mutation joinsSilently commitsNameTheirRun a commit that finds a waiting run does not have it published under its key
 * @mutation keepsDocument commitsSettle a declined run is asked for again with the document that was replaced
 * @mutation comparesContent lastValueReachesItsReader documents are the same when they read the same, whatever happened in between
 * @module
 */
const variant = "none" as
  | "none"
  | "updatesFirst"
  | "asksOnce"
  | "sharesBegunRun"
  | "loadsOnce"
  | "alwaysQueues"
  | "joinsSilently"
  | "keepsDocument"
  | "comparesContent";

/** A run by the cells it evaluates and the document it was accepted with. */
interface Run {
  readonly cells: "live" | "reader";
  readonly document: Revision;
}

/** A document: its version, what it holds, and the version its reader was created at. */
interface Revision {
  readonly version: number;
  readonly content: "original" | "edited" | "deleted";
  readonly reader: number;
}

/** `Document.State.version`, which no edit gives twice. An etag names the content. */
const same = (a: Revision, b: Revision) =>
  variant === "comparesContent" ? a.content === b.content : a.version === b.version;

const commits = 2;

let document: Revision = { version: 0, content: "original", reader: 0 };
let liveRuns = 0;
// The binding's value, which counts the commits, and what the namespace holds under the
// name at which revision. A revision is never given twice.
let value = 0;
let bound = true;
let held = 0;
let revision = 0;
// The result the reader shows: the value it read and the revision it recorded. A reader
// that was deleted shows none, and owes one again once a commit reached it.
let result: { readonly value: number; readonly revision: number } | "none" = {
  value: 0,
  revision: 0,
};
let owed = false;
// The commit that holds control, by the step it takes next, and the document it asks for.
let commit: "none" | "assign" | "update" | "ask" | "schedule" = "none";
let asked: Revision = document;
// Accepted runs the engine has not received, oldest first, and the one it works on.
let pending: ReadonlyArray<Run> = [];
let active: Run | "none" = "none";
let step: "load" | "loaded" | "read" | "reading" = "read";
// What the worker was sent: the value to load, or the one the reader works with.
let loaded = 0;
let recorded = 0;

// The commits, by their value, whose readers a run evaluates, and those a run was
// published for, by whose key a client finds it.
let served: ReadonlyArray<number> = [];
let named: ReadonlyArray<number> = [];

// commitBinding: the binding takes the value. The name may be out of the namespace.
export const begin = () => {
  if (commit !== "none" || value === commits) {
    return;
  }
  value += 1;
  asked = document;
  if (!bound) {
    return;
  }
  commit = "assign";
  if (variant === "updatesFirst") {
    revision += 1;
  }
};

/** session.assign: the namespace holds the value. @fair */
export const assign = () => {
  if (commit !== "assign") {
    return;
  }
  if (bound) {
    held = value;
  }
  commit = "update";
};

/** results.update, unless a run took the name out of the namespace since. @fair */
export const update = () => {
  if (commit !== "update") {
    return;
  }
  if (!bound) {
    commit = "none";
    return;
  }
  if (variant !== "updatesFirst") {
    revision += 1;
  }
  commit = "ask";
};

/** rerun: the readers are those of the document there is now. @fair */
export const ask = () => {
  if (commit !== "ask") {
    return;
  }
  if (variant !== "keepsDocument") {
    asked = document;
  }
  // A document without the reader names no cell, and the notebook declines that.
  owed = asked.content !== "deleted";
  commit = owed ? "schedule" : "none";
};

/** Notebook.schedule under the lock. @fair */
export const schedule = () => {
  if (commit !== "schedule") {
    return;
  }
  if (!same(asked, document)) {
    commit = variant === "asksOnce" ? "none" : "ask";
    return;
  }
  const serves = (run: Run) => run.cells === "reader" && same(run.document, asked);
  const waits =
    pending.some(serves) ||
    (variant === "sharesBegunRun" && active !== "none" && serves(active));
  if (!waits || variant === "alwaysQueues") {
    pending = [...pending, { cells: "reader", document }];
  }
  served = [...served, value];
  if (!waits || variant !== "joinsSilently") {
    named = [...named, value];
  }
  commit = "none";
};

export const edit = (content: "edited" | "deleted") => {
  if (document.version !== 0) {
    return;
  }
  document = { ...document, version: 1, content };
  if (content === "deleted") {
    result = "none";
    owed = false;
  }
};

// The edit is taken back, which creates a deleted reader again.
export const undo = () => {
  if (document.version !== 1) {
    return;
  }
  const reader = document.content === "deleted" ? 2 : document.reader;
  document = { version: 2, content: "original", reader };
};

export const rerunLiveCell = () => {
  if (liveRuns === 1) {
    return;
  }
  liveRuns += 1;
  pending = [...pending, { cells: "live", document }];
};

/** reserve and send, under control: a run of the live cell unbinds its name. @fair */
export const beginRun = () => {
  const [run, ...later] = pending;
  if (commit !== "none" || active !== "none" || run === undefined) {
    return;
  }
  pending = later;
  active = run;
  step = run.cells === "live" ? "load" : "read";
  if (run.cells === "live") {
    bound = false;
  }
};

/** evaluate: the worker is sent the value to load. @fair */
export const load = () => {
  if (active === "none" || step !== "load") {
    return;
  }
  loaded = value;
  step = "loaded";
};

/** evaluate: the loaded value binds the name, unless a commit changed it since. @fair */
export const bind = () => {
  if (active === "none" || step !== "loaded") {
    return;
  }
  if (loaded !== value && variant !== "loadsOnce") {
    step = "load";
    return;
  }
  bound = true;
  held = loaded;
  revision += 1;
  step = "read";
};

/** evaluate: the reader records the revision and is sent what the name holds. @fair */
export const readValue = () => {
  if (active === "none" || step !== "read") {
    return;
  }
  loaded = held;
  recorded = revision;
  step = "reading";
};

/** evaluate: the reader succeeds with what it read. @fair */
export const finish = () => {
  if (active === "none" || step !== "reading") {
    return;
  }
  // Executions.plan: no cell keeps the result of one deleted since the run was accepted.
  if (document.content !== "deleted" && active.document.reader === document.reader) {
    result = { value: loaded, revision: recorded };
  }
  active = "none";
};

const quiet = () => commit === "none" && active === "none" && pending.length === 0;

// Rules

/** Between commits, a result that shows current read the value there is. */
export const currentReaderReadTheValue = () =>
  commit !== "none" ||
  !bound ||
  result === "none" ||
  result.revision !== revision ||
  result.value === held;

/**
 * Once nothing is under way, the reader shows the last value committed. One that came back
 * after the last commit has not run.
 */
export const lastValueReachesItsReader = () =>
  !quiet() || (result === "none" ? !owed : result.value === value);

/** Commits that arrive while the readers wait to run add no further run of them. */
export const waitingReadersRunOnce = () =>
  [0, 1, 2].every(
    (version) =>
      pending.filter(
        (run) => run.cells === "reader" && run.document.version === version,
      ).length <= 1,
  );

/** The run that evaluates the readers of a commit is published under its key. */
export const commitsNameTheirRun = () =>
  served.every((committed) => named.includes(committed));

/**
 * Commits are taken and their readers run, whatever edits land meanwhile.
 *
 * @leadsTo quiet
 */
export const commitsSettle = () => commit !== "none";

export const stops = () => {
  if (quiet()) {
    process.exit();
  }
};
