/**
 * How the supervisor of a cell worker ends an execution: by asking the worker, and by
 * terminating a worker that ignores it.
 *
 * An execution can hold its worker in one long call that no interrupt reaches. The first
 * request to stop it starts a timer, and the worker is terminated once that has run out,
 * however often people ask again. The worker can also end on its own, answer at the last
 * moment, or be stopped with its runtime. Whatever comes first, the execution and the
 * reads that wait for the worker end, and the runtime hears of the end of its worker
 * once.
 *
 * @covers packages/@mori-core/src/Worker.ts#spawn f5c29bcb4ec481ae
 * @bounds two executions of two runs, one read at a time, a timer of two ticks
 * @omits the console, whose text `Console.test.ts` checks, the launch, which `CellsRuntime` checks, and a worker that saved its namespace, whose replacement `WorkerSave` checks
 * @mutation restartsTimer stuckExecutionEnds a further request to stop starts the timer again
 * @mutation keepsTimer timerBelongsToItsExecution an execution that ended leaves its timer running
 * @mutation cancelsAny onlyStoppedExecutionsAreTimed a cancellation times an execution of another run
 * @mutation leavesExecution endedWorkerLeavesNothingWaiting a worker's exit does not settle the pending execution
 * @mutation leavesReader endedWorkerLeavesNothingWaiting a worker's exit does not answer the reads that wait for it
 * @mutation exitsTwice runtimeHearsOfOneEnd the exit of a worker the supervisor terminated is reported too
 * @module
 */
const variant = "none" as
  | "none"
  | "restartsTimer"
  | "keepsTimer"
  | "cancelsAny"
  | "leavesExecution"
  | "leavesReader"
  | "exitsTwice";

type Run = 1 | 2;

/** The ticks of `grace`, from the first request to stop until the worker goes. */
const grace = 2;

// `current`: whether the supervisor has a worker, and whether its thread still lives.
let held = true;
let alive = true;
let stopping = false;
// `pending`: the run whose execution the worker evaluates, and whether it ignores requests.
let pending: Run | 0 = 0;
let stuck = false;
// `timer`: the ticks left, or none.
let timer: number | "none" = "none";
// `readers`: whether a read waits for the worker.
let reading = false;

// Observations for the rules: the executions sent, the one the timer was started for,
// whether that one was asked to stop, and what the runtime was told.
let sent = 0;
let timedFor: Run | 0 = 0;
let asked = false;
let told: ReadonlyArray<"reset" | "exit"> = [];

const settle = () => {
  pending = 0;
  stuck = false;
  asked = false;
  if (variant !== "keepsTimer") {
    timer = "none";
    timedFor = 0;
  }
};

const escalate = () => {
  if (timer === "none" || variant === "restartsTimer") {
    timer = grace;
    timedFor = pending;
  }
};

// run: the runtime sends one execution at a time.
export const run = (ignoresRequests: boolean) => {
  if (!held || stopping || pending !== 0 || sent === 2) {
    return;
  }
  sent += 1;
  pending = sent === 1 ? 1 : 2;
  stuck = ignoresRequests;
};

export const read = () => {
  if (!held || stopping || reading) {
    return;
  }
  reading = true;
};

/** The worker answers a read, between executions. @fair */
export const sample = () => {
  if (!alive || !reading || pending !== 0) {
    return;
  }
  reading = false;
};

/** The worker reports `done`, on its own or because it was asked to stop. @fair */
export const done = () => {
  if (!alive || !held || pending === 0 || stuck) {
    return;
  }
  settle();
};

// A long call that ignored a request can still return before the timer runs out.
export const returnsAfterAll = () => {
  if (!stuck) {
    return;
  }
  stuck = false;
};

export const interrupt = () => {
  if (!held || pending === 0) {
    return;
  }
  asked = true;
  escalate();
};

export const cancel = (target: Run) => {
  if (!held || (pending !== target && !(variant === "cancelsAny" && pending !== 0))) {
    return;
  }
  asked = asked || pending === target;
  escalate();
};

/** The clock moves on. @fair */
export const tick = () => {
  if (timer === "none" || timer === 0) {
    return;
  }
  timer -= 1;
};

/** terminate: the time is up. @fair */
export const terminate = () => {
  if (timer !== 0) {
    return;
  }
  timer = "none";
  if (!held) {
    return;
  }
  held = false;
  reading = false;
  told = [...told, "reset"];
  settle();
};

// The worker's `exit` event, which the supervisor takes for news unless it let go of the
// worker before.
const exited = () => {
  alive = false;
  if ((!held || stopping) && variant !== "exitsTwice") {
    return;
  }
  held = false;
  if (variant !== "leavesReader") {
    reading = false;
  }
  if (variant !== "leavesExecution") {
    settle();
  }
  told = [...told, "exit"];
};

/** The thread of a worker that was terminated ends. @fair */
export const threadEnds = () => {
  if (held || !alive) {
    return;
  }
  exited();
};

// The worker ends though nothing asked it to.
export const exits = () => {
  if (!held || !alive) {
    return;
  }
  exited();
};

export const stop = () => {
  if (stopping) {
    return;
  }
  stopping = true;
  reading = false;
  held = false;
  settle();
};

// Rules

const executionEnded = () => pending === 0;

/**
 * An execution someone asked to stop ends, whatever its code does.
 *
 * @leadsTo executionEnded
 */
export const stuckExecutionEnds = () => asked;

/** The timer that ends a worker runs only for the execution in progress. */
export const timerBelongsToItsExecution = () =>
  timer === "none" || timedFor === pending;

/** Only an execution someone asked to stop can cost the runtime its namespace. */
export const onlyStoppedExecutionsAreTimed = () =>
  timer === "none" || pending === 0 || asked;

/** Nothing waits for a worker the supervisor no longer has. */
export const endedWorkerLeavesNothingWaiting = () =>
  held || (pending === 0 && !reading);

/** The runtime hears once that its worker is gone, and never after it stopped it. */
export const runtimeHearsOfOneEnd = () => told.length <= 1;

export const stops = () => {
  if (pending === 0 && !reading) {
    process.exit();
  }
};
