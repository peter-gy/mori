/**
 * The runtimes of a `Cells` engine, from the start the notebook sends to the end of each
 * session, with a run that goes on while its runtime ends.
 *
 * A session's worker can end on its own at any moment, also while it launches and while
 * the notebook is sending a stop. The notebook learns of it from a report it applies
 * later, so it can ask the engine to stop a runtime that is already gone, and start the
 * next one while that stop still waits for the old run. A run can be in a transfer, which
 * no session ends. Each runtime therefore owns its session and its live values, and
 * whatever an old run or an old stop does next reaches its own runtime alone.
 *
 * @covers packages/@mori-core/src/internal/cells.ts#end e7d0b8398bfc7742
 * @covers packages/@mori-core/src/internal/cells.ts#shutdown d4aeb8223ee4e34e
 * @covers packages/@mori-core/src/internal/cells.ts#handlers 9cb0066e8c9ddb37
 * @covers packages/@mori-core/src/internal/cells.ts#launch 047c63443bc25ff9
 * @covers packages/@mori-core/src/internal/cells.ts#accept 9bb19ed06038b150
 * @covers packages/@mori-core/src/internal/cells.ts#runCells b7a2997d4a29316a
 * @bounds two runtimes, one restart, one run of an import, which fetches its value before it loads it, and one more cell
 * @omits a reset, which the engine handles as an exit and the notebook as a restart, and the notebook's own states, which `RunDispatch` and `Preparation` check
 * @omits how a run reads its document again after an import, which only makes the wait before the next cell longer, since the run asks whether it was ended after that wait
 * @mutation sharesSession runStaysInItsRuntime an import loads its value into whichever session there is once it has it
 * @mutation keepsRunning endedRunStartsNothing a run is not asked to end with its runtime
 * @mutation sharesLive readyRuntimeKeepsItsLiveValues a stop forgets the live values of whichever runtime there is
 * @mutation keepsLateSession endedRuntimesHoldNoSession a launch that finishes after its runtime ended keeps its session
 * @mutation losesFailedLaunch startingRuntimeSettles a launch that throws reports nothing
 * @mutation stopsBeforeIdle stoppedRuntimeHasNoWork a stop reports `Stopped` while the run still works
 * @module
 */
const variant = "none" as
  | "none"
  | "sharesSession"
  | "keepsRunning"
  | "sharesLive"
  | "keepsLateSession"
  | "losesFailedLaunch"
  | "stopsBeforeIdle";

type Id = 1 | 2;
type Report = {
  readonly kind: "running" | "exited" | "stopped";
  readonly id: Id;
  /** Whether a running runtime declared its live value. */
  readonly live: boolean;
};

const ids: ReadonlyArray<Id> = [1, 2];

// The engine: the runtime it holds, each one's session and live value.
let current: Id | 0 = 0;
const sessions = new Map<Id, "none" | "launching" | "open" | "closed">([
  [1, "none"],
  [2, "none"],
]);
const live = new Map<Id, boolean>([
  [1, false],
  [2, false],
]);
// A stop's fiber, from the call until it reported `Stopped`.
let stopping: Id | 0 = 0;
// The run: where it is, whose it is, and whether it was asked to end.
let run: "none" | "transfer" | "between" | "done" = "none";
let owner: Id | 0 = 0;
let aborted = false;

// The notebook: the runtime it shows, and the reports it has not applied, oldest first.
let started = 0;
let shown: "none" | "starting" | "ready" | "stopping" | "ended" = "none";
let restarted = false;
let reports: ReadonlyArray<Report> = [];

// Observations for the rules: the last session the run evaluated in, whether it started a
// cell once its runtime had ended, and whether a runtime was reported stopped while its
// run still worked.
let evaluatedIn: Id | 0 = 0;
let startedLate = false;
let stoppedUnderWork = false;

const report = (kind: Report["kind"], id: Id, declared = false) => {
  reports = [...reports, { kind, id, live: declared }];
};

// end(): the runtime ends within the step, and its session closes.
const end = (id: Id) => {
  if (current === id) {
    current = 0;
  }
  if (sessions.get(id) === "open") {
    sessions.set(id, "closed");
  }
  if (variant !== "keepsRunning") {
    aborted = aborted || run === "transfer" || run === "between";
  }
};

// Backend.start: a runtime of its own, whose session begins to launch.
const start = () => {
  const id: Id = started === 0 ? 1 : 2;
  started += 1;
  shown = "starting";
  current = id;
  live.set(id, true);
  sessions.set(id, "launching");
};

// Notebook.start: only while no runtime is live.
export const userStarts = () => {
  if (started === 2 || (shown !== "none" && shown !== "ended")) {
    return;
  }
  start();
};

/** launch(): the session is ready, unless its runtime ended meanwhile. @fair */
export const launched = (id: Id) => {
  if (sessions.get(id) !== "launching") {
    return;
  }
  if (current !== id) {
    sessions.set(id, variant === "keepsLateSession" ? "open" : "closed");
    return;
  }
  sessions.set(id, "open");
  report("running", id, live.get(id) === true);
};

// launch(): the engine's `launch` fails or throws.
export const launchFails = () => {
  const id = current;
  if (id === 0 || sessions.get(id) !== "launching") {
    return;
  }
  sessions.set(id, "closed");
  current = 0;
  if (variant !== "losesFailedLaunch") {
    report("exited", id);
  }
};

// handlers(): the session's worker ends without being asked to.
export const exits = () => {
  const id = current;
  if (id === 0 || sessions.get(id) === "closed") {
    return;
  }
  end(id);
  report("exited", id);
};

// Notebook.reserve and send, then `accept`: the run belongs to the runtime there is.
export const runBegins = () => {
  if (shown !== "ready" || run !== "none") {
    return;
  }
  owner = current;
  run = current === 0 ? "done" : "transfer";
  aborted = false;
};

// A session evaluates for the run, and one that closed answers `cancelled`.
const evaluate = (id: Id | 0) => {
  if (id !== 0 && sessions.get(id) === "open") {
    evaluatedIn = id;
  }
};

/** transfer(): the spool has the import's value, which the session loads. @fair */
export const transferEnds = () => {
  if (run !== "transfer") {
    return;
  }
  evaluate(variant === "sharesSession" ? current : owner);
  run = "between";
};

/** runCells: the next cell starts, unless the run was asked to end. @fair */
export const evaluates = () => {
  if (run !== "between") {
    return;
  }
  if (!aborted) {
    startedLate = startedLate || current !== owner;
    evaluate(owner);
  }
  run = "done";
};

// Notebook.restart: the notebook shows the runtime ready, though it may be gone.
export const userRestarts = () => {
  if (shown !== "ready" || restarted || started === 2) {
    return;
  }
  restarted = true;
  shown = "stopping";
  stopping = 1;
  if (current !== 0) {
    end(current);
  }
};

/** stop(): once the run let go, the engine reports `Stopped`. @fair */
export const stopEnds = () => {
  const working = run === "transfer" || run === "between";
  if (stopping === 0 || (working && variant !== "stopsBeforeIdle")) {
    return;
  }
  stoppedUnderWork = stoppedUnderWork || (working && owner === stopping);
  live.set(variant === "sharesLive" && current !== 0 ? current : stopping, false);
  report("stopped", stopping);
  stopping = 0;
};

/** observeRuntime: the notebook applies the oldest report. @fair */
export const applies = () => {
  const [next, ...later] = reports;
  if (next === undefined) {
    return;
  }
  reports = later;
  if (next.id !== started) {
    return;
  }
  if (next.kind === "running") {
    shown = shown === "starting" ? "ready" : shown;
    return;
  }
  if (shown === "stopping") {
    start();
    return;
  }
  shown = "ended";
};

const quiet = () =>
  reports.length === 0 &&
  stopping === 0 &&
  (run === "none" || run === "done") &&
  ids.every((id) => sessions.get(id) !== "launching");

// Rules

/** A run evaluates nothing in the session of a runtime it was not handed to. */
export const runStaysInItsRuntime = () => evaluatedIn === 0 || evaluatedIn === owner;

/** A run starts no further cell once its runtime ended. */
export const endedRunStartsNothing = () => !startedLate;

/** A runtime that takes work holds the live values it declared. */
export const readyRuntimeKeepsItsLiveValues = () =>
  current === 0 || sessions.get(current) !== "open" || live.get(current) === true;

/** Once nothing is under way, only the runtime there is has a session. */
export const endedRuntimesHoldNoSession = () =>
  !quiet() || ids.every((id) => id === current || sessions.get(id) !== "open");

/** The engine reports a runtime stopped only once its run let go. */
export const stoppedRuntimeHasNoWork = () => !stoppedUnderWork;

const settles = () => shown === "ready" || shown === "ended";

/**
 * A runtime that starts or stops becomes ready or ends, whatever its session does.
 *
 * @leadsTo settles
 */
export const startingRuntimeSettles = () =>
  shown === "starting" || shown === "stopping";

export const stops = () => {
  if (quiet()) {
    process.exit();
  }
};
