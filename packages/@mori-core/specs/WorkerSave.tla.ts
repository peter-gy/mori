/**
 * How a cell worker that keeps its namespace in shared memory is replaced by one that
 * continues from it, in `Worker.ts`.
 *
 * The worker copies its namespace before each execution, one part after another. The
 * supervisor can lose patience at any of those moments, and the thread it ends goes on
 * until it is gone. A lock decides who may touch the copy: the worker holds it while it
 * writes, and the supervisor takes it for good before it ends the worker. The next worker
 * reads the copy once the thread is gone. What clients send meanwhile waits for it.
 *
 * @covers packages/@mori-core/src/Worker.ts#spawn f5c29bcb4ec481ae
 * @covers packages/@mori-core/src/WorkerMessages.ts#save a30162b70371ac70
 * @bounds a copy of two parts, two executions, one replacement, one value a client commits meanwhile
 * @omits when the supervisor loses patience, which `WorkerStop` checks, and a worker that saved nothing, whose end costs the namespace
 * @mutation endsWithoutLock successorReadsAWholeCopy the supervisor ends a worker whatever the lock says
 * @mutation writesWithoutLock successorReadsAWholeCopy the worker writes its copy without asking
 * @mutation startsEarly successorReadsAWholeCopy the next worker starts before the thread of the last one is gone
 * @mutation dropsRequests committedValueArrives what clients send while no worker runs is dropped
 * @mutation forgetsUnread committedValueArrives what a busy worker was sent goes with it
 * @mutation keepsWaiting executionEnds the execution of the ended worker is not settled
 * @mutation neverRetries executionEnds a supervisor that finds the lock taken does not ask again
 * @module
 */
const variant = "none" as
  | "none"
  | "endsWithoutLock"
  | "writesWithoutLock"
  | "startsEarly"
  | "dropsRequests"
  | "forgetsUnread"
  | "keepsWaiting"
  | "neverRetries";

// `lock`, as `WorkerMessages.lock` numbers it.
let lock: "free" | "writing" | "ended" = "free";
// The copy, by the execution each part was written for. The first copy is whole.
let first = 0;
let second = 0;
// The thread: what it does, and the execution it works on.
let thread: "idle" | "asked" | "copying" | "half" | "running" | "gone" = "idle";
let execution = 0;
// The supervisor: whether it waits for an execution, wants it gone, and has a worker.
let waiting = false;
let impatient = false;
let gaveUp = false;
let worker: "first" | "none" | "next" = "first";
// A value a client commits: whether it was, whether it waits, and whether a worker has it.
let committed = false;
let queued = false;
let held = false;
// What the next worker read.
let read: { readonly first: number; readonly second: number } | "nothing" = "nothing";

/** `Supervisor.run`: an execution is sent. */
export const run = () => {
  if (waiting || worker !== "first" || execution === 2) {
    return;
  }
  execution += 1;
  waiting = true;
  thread = "asked";
};

/** `save`: the worker takes the lock, or waits for its end. @fair */
export const beginCopy = () => {
  if (thread !== "asked") {
    return;
  }
  if (variant !== "writesWithoutLock") {
    if (lock !== "free") {
      return;
    }
    lock = "writing";
  }
  thread = "copying";
};

/** The first part is written. @fair */
export const copyFirst = () => {
  if (thread !== "copying") {
    return;
  }
  first = execution;
  thread = "half";
};

/** The second part is written, and the lock let go. @fair */
export const copySecond = () => {
  if (thread !== "half") {
    return;
  }
  second = execution;
  if (lock === "writing") {
    lock = "free";
  }
  thread = "running";
};

/** The execution ends by itself. */
export const finish = () => {
  if (thread !== "running" || worker !== "first") {
    return;
  }
  thread = "idle";
  waiting = false;
  impatient = false;
  // The worker reads what it was sent meanwhile.
  held ||= queued;
  queued = false;
};

/** The execution was asked to stop and took too long. */
export const losePatience = () => {
  if (!waiting || worker !== "first" || impatient || gaveUp) {
    return;
  }
  impatient = true;
};

/** `terminate`: the supervisor takes the lock and ends the worker, or tries again soon. @fair */
export const terminate = () => {
  if (!impatient || worker !== "first") {
    return;
  }
  if (lock !== "free" && variant !== "endsWithoutLock") {
    if (variant === "neverRetries") {
      impatient = false;
      gaveUp = true;
    }
    return;
  }
  lock = "ended";
  impatient = false;
  worker = "none";
};

/** The thread of the ended worker is gone, at some moment. @fair */
export const threadEnds = () => {
  if (worker === "first" || thread === "gone") {
    return;
  }
  thread = "gone";
};

/** `succeed`: the next worker starts from the copy and takes what waited. @fair */
export const succeed = () => {
  if (worker !== "none" || (thread !== "gone" && variant !== "startsEarly")) {
    return;
  }
  worker = "next";
  lock = "free";
  read = { first, second };
  held ||= queued;
  queued = false;
  if (variant !== "keepsWaiting") {
    waiting = false;
  }
};

/** `tell`: a client commits a value. */
export const commit = () => {
  if (committed) {
    return;
  }
  committed = true;
  if (worker !== "none" && !waiting) {
    held = true;
  } else if (
    variant !== (worker === "none" ? "dropsRequests" : "forgetsUnread")
  ) {
    queued = true;
  }
};

// Rules

/** The next worker finds the namespace as it was before one execution, never a mix. */
export const successorReadsAWholeCopy = () =>
  read === "nothing" || (read.first === read.second && first === second);

/** A value a client commits reaches the worker, or the next one, before another execution. */
export const committedValueArrives = () => waiting || held === committed;

const settled = () => !waiting;

/**
 * An execution that was asked to stop ends.
 *
 * @leadsTo settled
 */
export const executionEnds = () => impatient || gaveUp || worker === "none";

export const stops = () => {
  if (worker !== "none") {
    process.exit();
  }
};
