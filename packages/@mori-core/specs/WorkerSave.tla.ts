/**
 * How a cell worker that keeps its namespace in shared memory is replaced by one that
 * continues from it, in `Worker.ts`.
 *
 * The worker copies its namespace, one part after another, before anything that can take
 * long and before it reports a cell that succeeded. The supervisor can lose patience at
 * any of those moments, and the thread it ends goes on until it is gone. A lock decides
 * who may touch the copy: the worker holds it while it writes, and the supervisor takes it
 * for good before it ends the worker. The next worker reads the copy once the thread is
 * gone. What a client sends without waiting for an answer is kept until a copy has it, and
 * the next worker is told again.
 *
 * A read that nobody waits for any more can cost the worker as well, once an execution waits
 * behind it or somebody interrupted. Nobody asked to stop that execution, or the next one,
 * which can come before the next worker does.
 *
 * @covers packages/@mori-core/src/Worker.ts#spawn 5676c10d00e3fed1
 * @covers packages/@mori-core/src/WorkerMessages.ts#save a30162b70371ac70
 * @bounds a copy of two parts, one cell, one question and one read, one replacement, one value a client commits at any moment
 * @omits when the supervisor loses patience, which `WorkerStop` checks, a worker that saved nothing, whose end costs the namespace, and that messages of an ended worker arrive before it counts as gone, as Node.js and Bun do it
 * @omits a trial and its second copy, which `WorkerTrial` checks
 * @mutation reportsBeforeCopy successorHasWhatEnded a cell is reported before the copy has its values
 * @mutation endsWithoutLock successorReadsAWholeCopy the supervisor ends a worker whatever the lock says
 * @mutation writesWithoutLock successorReadsAWholeCopy the worker writes its copy without asking
 * @mutation startsEarly successorReadsAWholeCopy the next worker starts before the thread of the last one is gone
 * @mutation tellsOnce committedValueArrives what the ended worker was told goes with it
 * @mutation tellsAll committedValueCountsOnce the next worker is told again what the copy has
 * @mutation keepsWaiting executionEnds the execution of the ended worker is not settled
 * @mutation refusesLate lateExecutionRuns an execution that comes while the worker is replaced waits for the next one
 * @mutation endsLate lateExecutionRuns an execution behind a read that costs the worker is handed on
 * @mutation neverRetries executionEnds a supervisor that finds the lock taken does not ask again
 * @module
 */
const variant = "none" as
  | "none"
  | "reportsBeforeCopy"
  | "endsWithoutLock"
  | "writesWithoutLock"
  | "startsEarly"
  | "tellsOnce"
  | "tellsAll"
  | "keepsWaiting"
  | "refusesLate"
  | "endsLate"
  | "neverRetries";

/** A namespace: how many cells it has the values of, and how often a client's value came. */
interface Namespace {
  readonly cells: number;
  readonly told: number;
}

// `lock`, as `WorkerMessages.lock` numbers it.
let lock: "free" | "writing" | "ended" = "free";
let namespace: Namespace = { cells: 0, told: 0 };
// The two parts of the copy, by the namespace each was written from.
let first: Namespace = { cells: 0, told: 0 };
let second: Namespace = { cells: 0, told: 0 };
// The thread: what it does, and what it works on. It copies before and after a cell.
let thread: "idle" | "asked" | "copying" | "half" | "running" | "gone" = "idle";
let kind: "cell" | "question" | "read" = "cell";
let ran = false;
let sent = { cell: false, question: false, read: false };
// The supervisor: whether it waits for an execution, wants it gone, and has a worker.
let waiting = false;
let impatient = false;
let gaveUp = false;
let worker: "first" | "none" | "next" = "first";
// An execution that comes while the worker is replaced, and what became of it.
let late: "none" | "waits" | "sent" | "refused" = "none";
// How many cells it was told have ended.
let ended = 0;
// A value a client commits: whether it was, and whether a worker has yet to read it.
let committed = false;
let unread = false;
// The namespace of the next worker, and the one it read.
let read: Namespace | "nothing" = "nothing";
let next: Namespace = { cells: 0, told: 0 };

const same = (a: Namespace, b: Namespace) => a.cells === b.cells && a.told === b.told;

/** `Supervisor.run` or `read`: a cell or a question is sent, or a read whose caller leaves. */
export const run = (what: "cell" | "question" | "read") => {
  if (waiting || worker !== "first" || thread !== "idle" || sent[what]) {
    return;
  }
  sent = {
    cell: sent.cell || what === "cell",
    question: sent.question || what === "question",
    read: sent.read || what === "read",
  };
  kind = what;
  ran = false;
  waiting = what !== "read";
  thread = "asked";
};

/** The worker reads what it was told, between two executions. @fair */
export const hear = () => {
  const between = thread === "idle" || (thread === "asked" && !ran);

  if (!unread || worker !== "first" || !between) {
    return;
  }
  unread = false;
  namespace = { ...namespace, told: namespace.told + 1 };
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
  first = { cells: namespace.cells, told: namespace.told };
  thread = "half";
};

/** Reports the execution, which the supervisor hears unless it ended the worker. */
const report = () => {
  thread = "idle";
  if (worker === "first") {
    ended = kind === "cell" ? ended + 1 : ended;
    waiting = false;
    impatient = false;
    late = late === "waits" ? "sent" : late;
  }
};

/** The second part is written, and the lock let go. @fair */
export const copySecond = () => {
  if (thread !== "half") {
    return;
  }
  second = { cells: namespace.cells, told: namespace.told };
  if (lock === "writing") {
    lock = "free";
  }
  if (ran) {
    report();
  } else {
    thread = "running";
  }
};

/** The cell or the question ends by itself. A cell is copied before it is reported. */
export const finish = () => {
  if (thread !== "running" || worker !== "first") {
    return;
  }
  ran = true;
  if (kind === "cell") {
    namespace = { ...namespace, cells: namespace.cells + 1 };
  }
  if (kind !== "cell" || variant === "reportsBeforeCopy") {
    report();
  } else {
    // Another `save`, which finds the lock as `beginCopy` does.
    thread = "asked";
  }
};

/** The execution was asked to stop, or the caller of the read left, and it took too long. */
export const losePatience = () => {
  const holds = waiting || (kind === "read" && thread !== "idle");

  if (!holds || worker !== "first" || impatient || gaveUp) {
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
  if (late === "waits" && variant === "endsLate") {
    late = "refused";
  }
};

/**
 * `Supervisor.run` behind such a read, or while there is no worker. The execution waits for
 * whichever worker comes to it.
 */
export const runLate = () => {
  const behind = worker === "first" && kind === "read" && thread !== "idle";

  if (!(behind || worker === "none") || waiting || late !== "none") {
    return;
  }
  waiting = true;
  late = variant === "refusesLate" && worker === "none" ? "refused" : "waits";
};

/** The thread of the ended worker is gone, at some moment. @fair */
export const threadEnds = () => {
  if (worker === "first" || thread === "gone") {
    return;
  }
  thread = "gone";
};

/** `succeed`: the next worker starts from the copy and is told what the copy lacks. @fair */
export const succeed = () => {
  if (worker !== "none" || (thread !== "gone" && variant !== "startsEarly")) {
    return;
  }
  worker = "next";
  lock = "free";
  read = { cells: first.cells, told: first.told };
  const again =
    variant === "tellsOnce" ? false : variant === "tellsAll" || second.told === 0;

  next = { cells: first.cells, told: first.told + (committed && again ? 1 : 0) };
  if (late === "waits") {
    late = "sent";
  }
  if (variant !== "keepsWaiting") {
    waiting = false;
  }
};

/** `tell`: a client commits a value. While no worker runs, the next one is told. */
export const commit = () => {
  if (committed) {
    return;
  }
  committed = true;
  if (worker === "first") {
    unread = true;
  } else if (worker === "next") {
    next = { ...next, told: next.told + 1 };
  }
};

// Rules

/** The next worker finds the namespace as it was at one moment, never a mix. */
export const successorReadsAWholeCopy = () =>
  read === "nothing" || (same(read, second) && same(first, second));

/** The next worker has the values of every cell that a client was told has ended. */
export const successorHasWhatEnded = () => read === "nothing" || read.cells >= ended;

/** A value a client commits reaches the next worker. */
export const committedValueArrives = () =>
  worker !== "next" || !committed || next.told >= 1;

/** It reaches it once, since a second time would count as another change. */
export const committedValueCountsOnce = () => next.told <= 1;

/** An execution that comes while the worker is replaced is not cancelled for it. */
export const lateExecutionRuns = () =>
  late !== "refused" && !(late === "waits" && worker === "next");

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
