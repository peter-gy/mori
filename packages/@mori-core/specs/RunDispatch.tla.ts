/**
 * Run dispatch in @mori/core's Notebook: how accepted runs reach the backend, and how
 * cancellation, interruption, a stop, and a backend that exits on its own take them
 * back.
 *
 * Each exported action is one indivisible step of `Notebook.ts`. The runner takes a run
 * from its queue, waits until the backend works on none, and hands it over in two steps:
 * `reserve` runs under the notebook's lock and `send` calls the backend after the lock is
 * released, still holding `control`. Commands that take `control` (cancel, interrupt,
 * stop) cannot run between them, while backend reports and new runs can. The runtime can
 * also schedule a run of its own, which the runner waits for too. The backend's `Exited`
 * report ends the runtime at any moment and closes the runner from a fiber of its own, so
 * a run reserved just before can still go to the exited backend.
 *
 * The runtime's state is the shipped `internal/lifecycle.ts`, whose transitions the
 * actions take. A restart reserves a second runtime, which takes over once the first has
 * ended, as one does after a reset. Its `start` goes out under control once it is
 * prepared, which `Preparation.tla.ts` describes. No runs go to it.
 *
 * @covers packages/@mori-core/src/Notebook.ts#whenIdle 451c23ab7a09edfc
 * @covers packages/@mori-core/src/Notebook.ts#make.landed 5901a66080c0c5a7
 * @covers packages/@mori-core/src/Notebook.ts#make.reserve 37c568c37ba661b3
 * @covers packages/@mori-core/src/Notebook.ts#make.reserveRuntime 64c717c7013ea9e8
 * @covers packages/@mori-core/src/Notebook.ts#make.cancelPending e34e07cf3d62b86c
 * @covers packages/@mori-core/src/Notebook.ts#make.finish 17fc4adc0eab04d8
 * @covers packages/@mori-core/src/Notebook.ts#make.advance 22c1433bbfb5d346
 * @covers packages/@mori-core/src/Notebook.ts#make.accept d7cafdaf7d8156fe
 * @covers packages/@mori-core/src/internal/lifecycle.ts 1e6039aa5f01c798
 * @bounds two runs accepted at most once each, one run the runtime schedules, one restart or reset
 * @omits executions and what they show, which `CellResults` checks, input replies, which only hold reports back, and a hand-over that faults, which ends the runtime failed as `backendExits` does
 * @omits the analysis that the end of a runtime asks for, which `Readings` checks
 * @mutation sendsCompleted cancelledRunNeverReachesBackend the runner hands over a run without checking that it still waits
 * @mutation jumpsQueue backendReceivesRunsInOrder the runner takes the newest run first
 * @mutation skipsWait atMostOneRunInFlight the runner hands over a run while the backend works on another
 * @mutation keepsPending pendingAndInFlightAreDisjoint a run handed over still counts as waiting
 * @mutation forgetsEnd endedBackendGetsNoNewRuns the end of a runtime leaves the runs it had not handed over waiting
 * @mutation startsOutsideControl replacementGetsNoEarlierRuns a replacement's start does not wait for a run on its way out
 * @mutation keepsEndedRuntime streamShowsTheState a runtime that was replaced stays on the stream
 * @mutation leaksResources resourcesAreHeldOrReleasedOnce a runtime that ended keeps its runner and preparation
 * @mutation revivesRun completedRunsStayCompleted a late report starts a run that was cancelled
 * @mutation missesWakeup acceptedRunsSettle a run that lands does not wake the runner
 * @module
 */
import * as Lifecycle from "../src/internal/lifecycle.ts";

const variant = "none" as
  | "none"
  | "sendsCompleted"
  | "jumpsQueue"
  | "skipsWait"
  | "keepsPending"
  | "forgetsEnd"
  | "startsOutsideControl"
  | "keepsEndedRuntime"
  | "leaksResources"
  | "revivesRun"
  | "missesWakeup";

type Run = "r1" | "r2";
type Status = "absent" | "queued" | "running" | "completed";

const runs: ReadonlyArray<Run> = ["r1", "r2"];

// The run's `state.status` in `Executions`, with `absent` before `accept`.
const status = new Map<Run, Status>([
  ["r1", "absent"],
  ["r2", "absent"],
]);
// `pending`: accepted runs the backend has not received.
const pending = new Set<Run>();
// `inFlight`: the run the runner reserved for or handed to the backend, and the one the
// runtime scheduled itself.
const inFlight = new Set<Run | "own">();
let scheduled = false;
// The runner's `Queue.unbounded<QueuedRun>`. Cancelling a run leaves its entry here.
const queue: Array<Run> = [];
// A runtime as a restart or a start reserves it, with resources named after it. The
// transitions copy the ids and times and never read them.
const reserved = (id: string): Lifecycle.Reserved<string> => ({
  runtime: {
    // @ts-expect-error SAFETY: only the protocol's schemas make a branded id.
    id,
    // @ts-expect-error SAFETY: as above.
    notebook_id: "n1",
    marimo_version: null,
    // @ts-expect-error SAFETY: as above, for a timestamp.
    created_at: "t0",
    state: { status: "starting", message: null },
  },
  resources: id,
});
// `state`, from the moment the first runtime is ready.
let state: Lifecycle.State<string, string> = Lifecycle.ready(
  Lifecycle.adopt(
    Lifecycle.prepare(Lifecycle.none, "p1"),
    reserved("rt1"),
    undefined,
    null,
  ).state,
  null,
  [],
).state;
let restarted = false;
// The status the stream shows of each runtime, and what `advance` released, in order.
const shown = new Map<string, string>([["rt1", "ready"]]);
const released: Array<string> = [];
// The runner's fiber: whether it waits for `idle` or for control with the run it took,
// and whether it holds `control` between its `reserve` and its `send`.
let runner: "free" | "waits" | "asks" | "closed" = "free";
let control: "free" | "dispatch" = "free";
let taken: Run | "none" = "none";

// Observations for the rules: what the backend received, which runs the notebook
// finished cancelled before handing them over, and which runs ever completed.
const sent: Array<Run> = [];
const cancelledInQueue = new Set<Run>();
const completed = new Set<Run>();
const accepted: Array<Run> = [];
// Whether the backend exited on its own, the run the runner had reserved at that
// moment, and the runs the backend received after that.
let exited = false;
let reservedAtExit: Run | "none" = "none";
const sentAfterExit: Array<Run> = [];
// Whether the replacement's `start` went out, and the runs the backend received since.
let replacementStarted = false;
const sentAfterStart: Array<Run> = [];

// landed(): the backend is done with a run, which wakes the runner once it has no other.
const landed = (run: Run | "own") => {
  if (!inFlight.delete(run) || inFlight.size > 0 || runner !== "waits") {
    return;
  }
  if (variant !== "missesWakeup") {
    runner = "asks";
  }
};

const complete = (run: Run) => {
  status.set(run, "completed");
  completed.add(run);
  // apply(): a completed `Run` change leaves `pending` and lands the run.
  pending.delete(run);
  landed(run);
};

// advance(): enters the step's state, publishes what it shows, and lets go of resources.
const advance = (step: Lifecycle.Step<Lifecycle.State<string, string>, string>) => {
  state = step.state;
  for (const change of step.published) {
    if (change._tag === "Put") {
      shown.set(change.runtime.id, change.runtime.state.status);
    } else if (variant !== "keepsEndedRuntime") {
      shown.delete(change.id);
    }
  }
  for (const resources of variant === "leaksResources" ? [] : step.released) {
    released.push(resources);
  }
};

// Whether a command may take its step.
const commands = () => control === "free";

// cancelPending(), from interrupt, stop, and restart.
const cancelPending = () => {
  for (const run of pending) {
    cancelledInQueue.add(run);
    complete(run);
  }
};

// finish(): interrupts every run, and the runtime's resources go. The runner's scope
// closes from a fiber of its own, so until then it may take its next step.
const finish = (step: Lifecycle.Step<Lifecycle.State<string, string>, string>) => {
  if (variant !== "forgetsEnd") {
    for (const run of runs) {
      if (status.get(run) === "queued" || status.get(run) === "running") {
        complete(run);
      }
    }
  }
  landed("own");
  advance(step);
};

/** Scope.close(runner.scope): a run on its way out still goes. @fair */
export const closeRunner = () => {
  if (
    state._tag === "Ready" ||
    state._tag === "Stopping" ||
    state._tag === "Replacing"
  ) {
    return;
  }
  if (runner === "closed" || control === "dispatch") {
    return;
  }
  runner = "closed";
  taken = "none";
  pending.clear();
  queue.length = 0;
};

// accept(), from runCells and execute: only a ready runtime admits.
export const accept = (run: Run) => {
  if (status.get(run) !== "absent" || state._tag !== "Ready") {
    return;
  }
  status.set(run, "queued");
  pending.add(run);
  queue.push(run);
  accepted.push(run);
};

/** The runner takes the next run, then waits until the backend works on none. @fair */
export const takeRun = () => {
  if (runner !== "free" || queue.length === 0) {
    return;
  }
  const run = variant === "jumpsQueue" ? queue.pop() : queue.shift();
  if (run === undefined) {
    return;
  }
  taken = run;
  runner = inFlight.size === 0 || variant === "skipsWait" ? "asks" : "waits";
};

/** handOver(): decide() runs reserve() under the lock, with control. @fair */
export const reserve = () => {
  if (!commands() || runner !== "asks" || taken === "none") {
    return;
  }
  const gone = status.get(taken) === "completed" && variant !== "sendsCompleted";
  // reserve(): "drop" once the run completed, as every run does that its runtime left.
  if (gone) {
    taken = "none";
    runner = "free";
    return;
  }
  // "wait": the runtime scheduled a run of its own since the runner woke.
  if (inFlight.size > 0 && variant !== "skipsWait") {
    runner = "waits";
    return;
  }
  if (variant !== "keepsPending") {
    pending.delete(taken);
  }
  inFlight.add(taken);
  control = "dispatch";
};

/** send(): engine.runCells, without the lock, still holding control. @fair */
export const send = () => {
  if (control !== "dispatch" || taken === "none") {
    return;
  }
  sent.push(taken);
  if (exited) {
    sentAfterExit.push(taken);
  }
  if (replacementStarted) {
    sentAfterStart.push(taken);
  }
  taken = "none";
  control = "free";
  runner = "free";
};

// The backend's Scheduled report: the runtime runs cells of its own accord.
export const runtimeSchedules = () => {
  if (state._tag !== "Ready" || scheduled) {
    return;
  }
  scheduled = true;
  inFlight.add("own");
};

/** The RunDone of the run the runtime scheduled. @fair */
export const ownRunFinishes = () => {
  if (!inFlight.has("own")) {
    return;
  }
  landed("own");
};

// launch(): sends the start a replacement is owed, once it is prepared.
export const sendOwedStart = () => {
  if (!commands() && variant !== "startsOutsideControl") {
    return;
  }
  if (state._tag !== "Starting" || !state.owed) {
    return;
  }
  state = Lifecycle.claim(state);
  replacementStarted = true;
};

// cancel(): a run still pending finishes cancelled at once.
export const cancelQueued = (run: Run) => {
  if (!commands() || !pending.has(run) || status.get(run) === "completed") {
    return;
  }
  cancelledInQueue.add(run);
  complete(run);
};

// cancel(): a run the backend holds gets engine.cancel, and the backend ends it.
export const cancelHeld = (run: Run) => {
  if (!commands() || !sent.includes(run) || status.get(run) === "completed") {
    return;
  }
  complete(run);
};

// interrupt(): every pending run finishes cancelled before engine.interrupt.
export const interrupt = () => {
  if (!commands() || state._tag !== "Ready" || pending.size === 0) {
    return;
  }
  cancelPending();
};

// stop(): withdraws a replacement that still prepares, or stops the runtime, which drops
// a reserved replacement, and cancels every pending run.
export const stop = () => {
  const live = Lifecycle.live(state);
  if (!commands() || live === null) {
    return;
  }
  if (live._tag === "Starting" && live.owed) {
    // @ts-expect-error SAFETY: only the protocol's schemas make a timestamp.
    advance(Lifecycle.withdraw(live, null, "t2"));
    return;
  }
  advance(Lifecycle.stop(live, null));
  cancelPending();
};

// restart(): stops the ready runtime and reserves the one that takes over.
export const restart = () => {
  if (!commands() || state._tag !== "Ready" || restarted) {
    return;
  }
  restarted = true;
  advance(Lifecycle.restart(state, reserved("rt2"), null));
  cancelPending();
};

// The backend's Stopped report for a runtime that is stopping.
export const backendStops = () => {
  if (state._tag !== "Stopping" && state._tag !== "Replacing") {
    return;
  }
  // @ts-expect-error SAFETY: only the protocol's schemas make a timestamp.
  finish(Lifecycle.end(state, { kind: "stopped" }, "t1"));
};

// The backend's Exited report while the runtime is ready.
export const backendExits = () => {
  if (state._tag !== "Ready") {
    return;
  }
  exited = true;
  reservedAtExit = control === "dispatch" ? taken : "none";
  // @ts-expect-error SAFETY: as above.
  finish(Lifecycle.end(state, { kind: "failed", message: null }, "t1"));
};

// The backend's Reset report: the ready runtime ends and `rt2` takes over at once.
export const backendResets = () => {
  if (state._tag !== "Ready" || restarted) {
    return;
  }
  restarted = true;
  exited = true;
  reservedAtExit = control === "dispatch" ? taken : "none";
  // @ts-expect-error SAFETY: as above.
  finish(Lifecycle.reset(state, "lost", "t1", reserved("rt2")));
};

// The backend's Started report for the run's first execution.
export const backendStarts = (run: Run) => {
  // Executions.start: only an execution that waits begins.
  const waits = status.get(run) === "queued" || variant === "revivesRun";
  if (!sent.includes(run) || !waits || status.get(run) === "running") {
    return;
  }
  status.set(run, "running");
};

/** The backend's RunDone report, which follows every run it was sent. @fair */
export const backendFinishes = (run: Run) => {
  if (!sent.includes(run) || status.get(run) === "completed") {
    return;
  }
  complete(run);
};

const quiescent = () =>
  commands() && queue.length === 0 && taken === "none" && inFlight.size === 0;

// Rules

/** A run the notebook cancelled before the backend received it never reaches it. */
export const cancelledRunNeverReachesBackend = () =>
  ![...cancelledInQueue].some((run) => sent.includes(run));

/** The backend receives runs in the order they were accepted, each at most once. */
export const backendReceivesRunsInOrder = () =>
  sent.every(
    (run, index) =>
      index === 0 || accepted.indexOf(run) > accepted.indexOf(sent[index - 1] ?? run),
  );

/** The runner hands the backend one run at a time. */
export const atMostOneRunInFlight = () =>
  runs.filter((run) => inFlight.has(run)).length <= 1;

export const pendingAndInFlightAreDisjoint = () =>
  ![...pending].some((run) => inFlight.has(run));

/** After the backend exits, only the run the runner had reserved at exit reaches it. */
export const endedBackendGetsNoNewRuns = () =>
  sentAfterExit.every((run) => run === reservedAtExit);

/** No run reaches the backend after the replacement's `start`, which takes no run. */
export const replacementGetsNoEarlierRuns = () => sentAfterStart.length === 0;

/** The stream shows at most one runtime, and it is the one the state holds. */
export const streamShowsTheState = () => {
  const current = Lifecycle.runtime(state);

  return current === null
    ? shown.size === 0
    : shown.size === 1 && shown.get(current.id) === current.state.status;
};

/** A runtime keeps its resources until it ends or is dropped, and frees them once. */
export const resourcesAreHeldOrReleasedOnce = () => {
  const live = Lifecycle.live(state);
  const held =
    live === null
      ? []
      : live._tag === "Replacing"
        ? [live.resources, live.next.resources]
        : [live.resources];

  return (
    held.length + released.length === (restarted ? 2 : 1) &&
    new Set([...held, ...released]).size === held.length + released.length
  );
};

/** A completed run stays completed. */
export const completedRunsStayCompleted = () =>
  [...completed].every((run) => status.get(run) === "completed");

const settled = () =>
  runs.every((run) => status.get(run) === "absent" || status.get(run) === "completed");

/**
 * Every run the notebook accepted ends, though runs, commands and reports interleave.
 *
 * @leadsTo settled
 */
export const acceptedRunsSettle = () =>
  runs.some((run) => status.get(run) === "queued" || status.get(run) === "running");

/**
 * The model's observable state, which property tests compare with the real notebook.
 * It returns a record, not a boolean, so tla-ts evaluates it without treating it as a
 * rule.
 */
export const observe = () => ({
  status: { r1: status.get("r1"), r2: status.get("r2") },
  sent: [...sent],
});

export const stops = () => {
  if (quiescent()) {
    process.exit();
  }
};
