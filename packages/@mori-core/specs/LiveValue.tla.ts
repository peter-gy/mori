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
 * @covers packages/@mori-core/src/internal/cells.ts#backend.commitBinding 0a3f7db56484e511
 * @covers packages/@mori-core/src/internal/cells.ts#rerun 9a0572e0eb37ae87
 * @covers packages/@mori-core/src/internal/cells.ts#evaluate a6938a55be1d333f
 * @covers packages/@mori-core/src/Notebook.ts#reserve bb819bfad099d4e1
 * @covers packages/@mori-core/src/Notebook.ts#schedule 31c34b93700cdf62
 * @bounds one live value with one reader, two commits, one edit of another cell, one rerun of the live cell
 * @omits cancelled and failed runs, which leave the reader without a current result, and the binding's own revision, which `BindingCommit` checks
 * @mutation updatesFirst currentReaderReadTheValue the revision advances before the namespace holds the value
 * @mutation asksOnce lastValueReachesItsReader a run the notebook declined is not asked for again
 * @mutation sharesBegunRun lastValueReachesItsReader a request is answered with a run that already began
 * @mutation loadsOnce lastValueReachesItsReader a load does not compare what it loaded with the value there is
 * @mutation alwaysQueues waitingReadersRunOnce every commit queues a run of its own
 * @mutation keepsDocument commitsSettle a declined run is asked for again with the document that was replaced
 * @module
 */
const variant = "none" as
  | "none"
  | "updatesFirst"
  | "asksOnce"
  | "sharesBegunRun"
  | "loadsOnce"
  | "alwaysQueues"
  | "keepsDocument";

/** A run by the cells it evaluates and the document it was accepted with. */
interface Run {
  readonly cells: "live" | "reader";
  readonly etag: number;
}

const commits = 2;

let etag = 0;
let liveRuns = 0;
// The binding's value, which counts the commits, and what the namespace holds under the
// name at which revision. A revision is never given twice.
let value = 0;
let bound = true;
let held = 0;
let revision = 0;
// The reader's last result: the value it read and the revision it recorded.
let result = { value: 0, revision: 0 };
// The commit that holds control, by the step it takes next, and the etag it asks with.
let commit: "none" | "assign" | "update" | "ask" | "schedule" = "none";
let asked = 0;
// Accepted runs the engine has not received, oldest first, and the one it works on.
let pending: ReadonlyArray<Run> = [];
let active: Run | "none" = "none";
let step: "load" | "loaded" | "read" | "reading" = "read";
// What the worker was sent: the value to load, or the one the reader works with.
let loaded = 0;
let recorded = 0;

// commitBinding: the binding takes the value. The name may be out of the namespace.
export const begin = () => {
  if (commit !== "none" || value === commits) {
    return;
  }
  value += 1;
  asked = etag;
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
    asked = etag;
  }
  commit = "schedule";
};

/** Notebook.schedule under the lock. @fair */
export const schedule = () => {
  if (commit !== "schedule") {
    return;
  }
  if (asked !== etag) {
    commit = variant === "asksOnce" ? "none" : "ask";
    return;
  }
  const same = (run: Run) => run.cells === "reader" && run.etag === asked;
  const waits =
    pending.some(same) ||
    (variant === "sharesBegunRun" && active !== "none" && same(active));
  if (!waits || variant === "alwaysQueues") {
    pending = [...pending, { cells: "reader", etag: asked }];
  }
  commit = "none";
};

// An edit of a cell that neither binds nor reads the value.
export const edit = () => {
  if (etag === 1) {
    return;
  }
  etag = 1;
};

export const rerunLiveCell = () => {
  if (liveRuns === 1) {
    return;
  }
  liveRuns += 1;
  pending = [...pending, { cells: "live", etag }];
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
  result = { value: loaded, revision: recorded };
  active = "none";
};

const quiet = () => commit === "none" && active === "none" && pending.length === 0;

// Rules

/** Between commits, a result that shows current read the value there is. */
export const currentReaderReadTheValue = () =>
  commit !== "none" || !bound || result.revision !== revision || result.value === held;

/** Once nothing is under way, the reader shows the last value committed. */
export const lastValueReachesItsReader = () => !quiet() || result.value === value;

/** Commits that arrive while the readers wait to run add no further run of them. */
export const waitingReadersRunOnce = () =>
  [0, 1].every(
    (document) =>
      pending.filter((run) => run.cells === "reader" && run.etag === document).length <=
      1,
  );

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
