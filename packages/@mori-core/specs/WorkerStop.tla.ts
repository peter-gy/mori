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
 * A read can hold the worker too, in a getter that never returns. A client that leaves its
 * read takes the worker from nobody: the read goes on until somebody needs the worker, by
 * running a cell or interrupting, and only then has a time to end. A read that another
 * client still waits for is never timed.
 *
 * @covers packages/@mori-core/src/Worker.ts#spawn 5676c10d00e3fed1
 * @bounds two executions of two runs, two reads, a timer of two ticks for an execution and one for a read
 * @omits the console, whose text `Console.test.ts` checks, the launch, which `CellsRuntime` checks, and a worker that saved its namespace, whose replacement `WorkerSave` checks
 * @mutation restartsTimer stuckExecutionEnds a further request to stop starts the timer again
 * @mutation keepsTimer timerBelongsToItsExecution an execution that ended leaves its timer running
 * @mutation cancelsAny onlyStoppedExecutionsAreTimed a cancellation times an execution of another run
 * @mutation leavesExecution endedWorkerLeavesNothingWaiting a worker's exit does not settle the pending execution
 * @mutation leavesReader endedWorkerLeavesNothingWaiting a worker's exit does not answer the reads that wait for it
 * @mutation keepsRead abandonedReadGivesWay a read nobody waits for is timed once an execution waits behind it
 * @mutation endsIdle leavingCostsNothing a read is timed only once somebody needs the worker
 * @mutation endsWaited leavingCostsNothing the read the worker is at is timed, and no other one's caller counts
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
  | "keepsRead"
  | "endsIdle"
  | "endsWaited"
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
// `readers`: the reads in the worker's queue, by whether they came before the pending
// execution. Each says whether its caller left and whether its code never returns.
interface Read {
  readonly left: boolean;
  readonly endless: boolean;
}
let ahead: ReadonlyArray<Read> = [];
let behind: ReadonlyArray<Read> = [];
let reads = 0;
// `wanted`: somebody interrupted the worker since. `giving`: the time a read has left.
let wanted = false;
let giving: number | "none" = "none";
// Observation: a read cost the worker though somebody waited for it or nobody needed it.
let robbed = false;

// Observations for the rules: the executions sent, the one the timer was started for,
// whether that one was asked to stop, and what the runtime was told.
let sent = 0;
let timedFor: Run | 0 = 0;
let asked = false;
let told: ReadonlyArray<"reset" | "exit"> = [];

/** relieve(): the read the worker is at has a time to end while it is in somebody's way. */
const relieve = () => {
  const first = ahead.at(0);

  if (first === undefined) {
    wanted = false;
  }
  const left =
    variant === "endsWaited" ? ahead.some((read) => read.left) : first?.left === true;
  const inTheWay = left && (wanted || pending !== 0 || variant === "endsIdle");

  if (!inTheWay || variant === "keepsRead") {
    giving = "none";
  } else if (giving === "none") {
    giving = 1;
  }
};

const closeReaders = () => {
  ahead = [];
  behind = [];
  relieve();
};

const settle = () => {
  pending = 0;
  // Reads that came after the execution are what the worker is at now.
  ahead = [...ahead, ...behind];
  behind = [];
  stuck = false;
  asked = false;
  if (variant !== "keepsTimer") {
    timer = "none";
    timedFor = 0;
  }
  relieve();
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
  relieve();
};

export const read = (neverReturns: boolean) => {
  if (!held || stopping || reads === 2) {
    return;
  }
  const next = { left: false, endless: neverReturns };

  reads += 1;
  if (pending === 0) {
    ahead = [...ahead, next];
  } else {
    behind = [...behind, next];
  }
};

/** The caller of a read leaves, which nobody else hears of. */
export const leaves = (which: 0 | 1) => {
  const queue = [...ahead, ...behind];
  const read = queue[which];

  if (read === undefined || read.left) {
    return;
  }
  const next = queue.map((item, at) => (at === which ? { ...item, left: true } : item));

  ahead = next.slice(0, ahead.length);
  behind = next.slice(ahead.length);
  relieve();
};

/** The worker answers the read it is at. @fair */
export const sample = () => {
  const [first, ...rest] = ahead;

  if (!alive || first === undefined || first.endless) {
    return;
  }
  ahead = rest;
  giving = "none";
  relieve();
};

/** The time of the read that is in somebody's way runs out. @fair */
export const readTimeIsUp = () => {
  if (giving === "none") {
    return;
  }
  if (giving > 0) {
    giving -= 1;
    return;
  }
  giving = "none";
  if (!held) {
    return;
  }
  robbed = robbed || ahead.at(0)?.left !== true || (pending === 0 && !wanted);
  end();
};

/** The worker reports `done`, on its own or because it was asked to stop. @fair */
export const done = () => {
  if (!alive || !held || pending === 0 || stuck || ahead.length > 0) {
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
  if (!held) {
    return;
  }
  if (pending === 0) {
    wanted = ahead.length > 0;
    relieve();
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

const end = () => {
  held = false;
  closeReaders();
  told = [...told, "reset"];
  settle();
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
  end();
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
    closeReaders();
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
  closeReaders();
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

const nothingAhead = () => pending === 0 || ahead.length === 0;

/**
 * An execution gets past the reads that nobody waits for, whatever their code does.
 *
 * @leadsTo nothingAhead
 */
export const abandonedReadGivesWay = () =>
  pending !== 0 && ahead.length > 0 && ahead.every((read) => read.left);

/** A client that leaves takes the worker neither from a reader nor from anybody else. */
export const leavingCostsNothing = () => !robbed;

/** Nothing waits for a worker the supervisor no longer has. */
export const endedWorkerLeavesNothingWaiting = () =>
  held || (pending === 0 && ahead.length + behind.length === 0);

/** The runtime hears once that its worker is gone, and never after it stopped it. */
export const runtimeHearsOfOneEnd = () => told.length <= 1;

export const stops = () => {
  if (pending === 0 && ahead.length + behind.length === 0) {
    process.exit();
  }
};
