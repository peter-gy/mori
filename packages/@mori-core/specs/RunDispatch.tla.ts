/**
 * Run dispatch in @mori/core's Notebook: how accepted runs reach the backend, and how
 * cancellation, interruption, a stop, and a backend that exits on its own take them
 * back.
 *
 * Each exported action is one indivisible step of `Notebook.ts`. The runner's hand-off
 * is two steps: `reserve` runs under the notebook's lock and `send` calls the backend after
 * the lock is released, still holding `control`. Commands that take `control` (cancel,
 * interrupt, stop) cannot run between them, while backend reports and new runs can.
 * The backend's `Exited` report is one of them: it closes the runner from a fiber of
 * its own, so a run reserved just before can still go to the exited backend.
 *
 * The runtime's state is the shipped `internal/lifecycle.ts`, whose transitions the
 * actions take. A restart reserves a second runtime, which takes over once the first has
 * ended, as one does after a reset. Its `start` goes out under control once it is
 * prepared, which `Preparation.tla.ts` describes. No runs go to it.
 *
 * @covers packages/@mori-core/src/Notebook.ts 4cd06c06d932d699
 * @covers packages/@mori-core/src/internal/lifecycle.ts 1e6039aa5f01c798
 * @covers packages/@mori-core/src/internal/executions.ts c7296973e490587b
 * @bounds two runs, one restart or reset, each run accepted at most once
 * @module
 */
import * as Lifecycle from "../src/internal/lifecycle.ts";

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
// `inFlight`: the run the runner reserved for or handed to the backend.
const inFlight = new Set<Run>();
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
// Whether the runner holds `control` between its `reserve` and its `send`.
let control: "free" | "dispatch" = "free";
let taken: Run | "none" = "none";

// Observations for the rules: what the backend received, which runs the notebook
// finished cancelled before handing them over, and which runs ever completed.
const sent: Array<Run> = [];
const cancelledInQueue = new Set<Run>();
const completed = new Set<Run>();
// Whether the backend exited on its own, the run the runner had reserved at that
// moment, and the runs the backend received after that.
let exited = false;
let reservedAtExit: Run | "none" = "none";
const sentAfterExit: Array<Run> = [];
// Whether the replacement's `start` went out, and the runs the backend received since.
let replacementStarted = false;
const sentAfterStart: Array<Run> = [];

const complete = (run: Run) => {
  status.set(run, "completed");
  completed.add(run);
  // apply(): a completed `Run` change leaves `pending` and lands the run.
  pending.delete(run);
  inFlight.delete(run);
};

// advance(): enters the step's state, publishes what it shows, and lets go of resources.
const advance = (step: Lifecycle.Step<Lifecycle.State<string, string>, string>) => {
  state = step.state;
  for (const change of step.published) {
    if (change._tag === "Put") {
      shown.set(change.runtime.id, change.runtime.state.status);
    } else {
      shown.delete(change.id);
    }
  }
  for (const resources of step.released) {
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

// finish(): interrupts every run, and the runner goes with the runtime. Its scope closes
// from a fiber of its own, so a run it reserved can still be sent.
const finish = (step: Lifecycle.Step<Lifecycle.State<string, string>, string>) => {
  for (const run of runs) {
    if (status.get(run) === "queued" || status.get(run) === "running") {
      complete(run);
    }
  }
  advance(step);
  pending.clear();
  inFlight.clear();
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
};

// handOver() waits for whenIdle, then decide() runs reserve() under the lock.
export const reserve = () => {
  if (!commands() || queue.length === 0 || inFlight.size > 0) {
    return;
  }
  const run = queue.shift();
  if (run === undefined) {
    return;
  }
  // reserve(): "drop" once the runtime is not ready or the run completed.
  if (state._tag !== "Ready" || status.get(run) === "completed") {
    return;
  }
  pending.delete(run);
  inFlight.add(run);
  taken = run;
  control = "dispatch";
};

// send(): engine.runCells, without the lock, still holding control.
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
};

// launch(): sends the start a replacement is owed, once it is prepared.
export const sendOwedStart = () => {
  if (!commands() || state._tag !== "Starting" || !state.owed) {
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
  if (!commands() || state._tag !== "Ready") {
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
  reservedAtExit = taken;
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
  reservedAtExit = taken;
  // @ts-expect-error SAFETY: as above.
  finish(Lifecycle.reset(state, "lost", "t1", reserved("rt2")));
};

// The backend's Started report for the run's first execution.
export const backendStarts = (run: Run) => {
  if (!sent.includes(run) || status.get(run) !== "queued") {
    return;
  }
  status.set(run, "running");
};

// The backend's RunDone report.
export const backendFinishes = (run: Run) => {
  if (!sent.includes(run) || status.get(run) === "completed") {
    return;
  }
  complete(run);
};

const quiescent = () => commands() && queue.length === 0 && inFlight.size === 0;

// Rules

/** A run the notebook cancelled before the backend received it never reaches it. */
export const cancelledRunNeverReachesBackend = () =>
  ![...cancelledInQueue].some((run) => sent.includes(run));

/** The backend receives each run at most once. */
export const runSentAtMostOnce = () => new Set(sent).size === sent.length;

/** The runner hands the backend one run at a time. */
export const atMostOneRunInFlight = () => inFlight.size <= 1;

export const pendingAndInFlightAreDisjoint = () =>
  ![...pending].some((run) => inFlight.has(run));

/** A run starts only once the backend received it. */
export const onlySentRunsStart = () =>
  runs.every((run) => status.get(run) !== "running" || sent.includes(run));

/** After the backend exits, only the run the runner had reserved at exit reaches it. */
export const exitedBackendGetsNoNewRuns = () =>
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
