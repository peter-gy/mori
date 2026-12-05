/**
 * Run dispatch in @mori/core's Notebook: how accepted runs reach the backend, and how
 * cancellation, interruption, a stop, and a backend that exits on its own take them
 * back.
 *
 * Each exported action is one indivisible step of `Notebook.ts`. The runner's hand-off
 * is two steps: `reserve` runs under the host lock and `send` calls the backend after
 * the lock is released, still holding `control`. Commands that take `control` (cancel,
 * interrupt, stop) cannot run between them, while backend reports and new runs can.
 * The backend's `Exited` report is one of them: it closes the runner from a fiber of
 * its own, so a run reserved just before can still go to the exited backend.
 *
 * @covers packages/@mori-core/src/Notebook.ts 62c3b5a6d509adfb
 * @covers packages/@mori-core/src/internal/executions.ts e2d2df135274a449
 * @bounds two runs, one runtime, each run accepted at most once
 * @module
 */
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
// `runner.open`
let runnerOpen = true;
// Whether the runner holds `control` between its `reserve` and its `send`.
let control: "free" | "dispatch" = "free";
let reserved: Run | "none" = "none";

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

const complete = (run: Run) => {
  status.set(run, "completed");
  completed.add(run);
  // apply(): a completed `Run` change leaves `pending` and lands the run.
  pending.delete(run);
  inFlight.delete(run);
};

// accept(), from runCells and execute: only a ready runtime with an open runner admits.
export const accept = (run: Run) => {
  if (status.get(run) !== "absent" || !runnerOpen) {
    return;
  }
  status.set(run, "queued");
  pending.add(run);
  queue.push(run);
};

// handOver() waits for whenIdle, then decide() runs reserve() under the host lock.
export const reserve = () => {
  if (control !== "free" || queue.length === 0 || inFlight.size > 0) {
    return;
  }
  const run = queue.shift();
  if (run === undefined) {
    return;
  }
  // reserve(): "drop" once the runner closed or the run completed.
  if (!runnerOpen || status.get(run) === "completed") {
    return;
  }
  pending.delete(run);
  inFlight.add(run);
  reserved = run;
  control = "dispatch";
};

// send(): engine.runCells, without the host lock, still holding control.
export const send = () => {
  if (control !== "dispatch" || reserved === "none") {
    return;
  }
  sent.push(reserved);
  if (exited) {
    sentAfterExit.push(reserved);
  }
  reserved = "none";
  control = "free";
};

// cancel(): a run still pending finishes cancelled at once.
export const cancelQueued = (run: Run) => {
  if (control !== "free" || !pending.has(run) || status.get(run) === "completed") {
    return;
  }
  cancelledInQueue.add(run);
  complete(run);
};

// cancel(): a run the backend holds gets engine.cancel, and the backend ends it.
export const cancelHeld = (run: Run) => {
  if (control !== "free" || !sent.includes(run) || status.get(run) === "completed") {
    return;
  }
  complete(run);
};

// interrupt(): every pending run finishes cancelled before engine.interrupt.
export const interrupt = () => {
  if (control !== "free" || !runnerOpen) {
    return;
  }
  for (const run of pending) {
    cancelledInQueue.add(run);
    complete(run);
  }
};

// stop(): closeDispatch() closes the runner and cancels every pending run.
export const stop = () => {
  if (control !== "free" || !runnerOpen) {
    return;
  }
  runnerOpen = false;
  for (const run of pending) {
    cancelledInQueue.add(run);
    complete(run);
  }
};

// The backend's Stopped report: endRuntime() interrupts every run it still holds.
export const backendStops = () => {
  if (runnerOpen) {
    return;
  }
  for (const run of runs) {
    if (status.get(run) === "queued" || status.get(run) === "running") {
      complete(run);
    }
  }
};

// The backend's Exited report while the runner is open: endRuntime() interrupts every
// run, and closeRunner() drops what the runner still had queued and lands the run in
// flight. The runner's scope closes from a fiber of its own, so a reserved run can
// still be sent. A Reset report ends the runtime through the same endRuntime() before
// its replacement opens a runner of its own.
export const backendExits = () => {
  if (!runnerOpen) {
    return;
  }
  runnerOpen = false;
  exited = true;
  reservedAtExit = reserved;
  for (const run of runs) {
    if (status.get(run) === "queued" || status.get(run) === "running") {
      complete(run);
    }
  }
  pending.clear();
  inFlight.clear();
  queue.length = 0;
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

/** @terminating */
export const quiescent = () =>
  control === "free" && queue.length === 0 && inFlight.size === 0;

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
