/**
 * A cell that a worker tries, and that is kept or taken back, in `Worker.ts` and in the C++
 * worker.
 *
 * Before a trial the worker copies its namespace. The trial works with a second copy, and
 * the supervisor starts the next worker from the first one until it keeps the trial. A keep
 * and an undo are messages that nobody answers, so the worker can be ended before it reads
 * them.
 *
 * @covers packages/@mori-core/src/Worker.ts#spawn f1083d6ae3be7008
 * @covers packages/@mori-cpp/src/internal/program.ts#begin f18bf12db73feffb
 * @covers packages/@mori-cpp/src/internal/program.ts#keep 07505dad584d434c
 * @covers packages/@mori-cpp/src/internal/program.ts#undo 989f3d17251c3892
 * @covers packages/@mori-cpp/src/internal/program.ts#attempt bb8f634bed8f68ac
 * @bounds two trials, one cell after them, one worker that is ended
 * @omits how a copy is written, which `WorkerSave` checks. What clients send meanwhile, which `CellTrial` keeps away from a trial.
 * @mutation savesOverFirst nothingIsLeft the second copy, so a worker that is ended during a trial leaves what the trial did
 * @mutation keepsLate keptStays the supervisor's own step in `keep`, so a worker that ends before it reads the message takes the trial with it
 * @mutation forgetsToRestore nothingIsLeft the way back in `undo`
 * @module
 */
const variant = "none" as "none" | "savesOverFirst" | "keepsLate" | "forgetsToRestore";

/** Which trials a namespace has the values of. */
type Trials = "" | "1" | "2" | "12";

const plus = (values: Trials, trial: 1 | 2): Trials =>
  trial === 1 ? "1" : values === "1" ? "12" : "2";

// The worker: its namespace, what it kept aside, and what it does.
let memory: Trials = "";
let before: Trials | null = null;
let thread: "idle" | "trying" | "running" = "idle";
let inbox: ReadonlyArray<"keep" | "undo" | "run"> = [];
// The supervisor: what the next worker starts from, and what a trial left.
let saved: Trials = "";
let tried: Trials | null = null;
let trial: 0 | 1 | 2 = 0;
let state: "none" | "trying" | "held" = "none";
let ended = false;
/** Whether an ordinary cell was sent, and whether its answer is awaited. */
let ran = false;
let waiting = false;
// For the rules: the trials that were kept.
let kept: Trials = "";

/** `begin` in the worker, once it has read what came before. */
export const begin = () => {
  if (
    thread !== "idle" ||
    waiting ||
    inbox.length > 0 ||
    state !== "none" ||
    trial === 2
  ) {
    return;
  }
  trial = trial === 0 ? 1 : 2;
  saved = memory;
  before = memory;
  tried = null;
  thread = "trying";
  state = "trying";
};

/** The cell succeeds, and the worker tells what it left. @fair */
export const succeed = () => {
  if (thread !== "trying" || trial === 0) {
    return;
  }
  memory = plus(memory, trial);
  thread = "idle";
  tried = memory;
  if (variant === "savesOverFirst") {
    saved = memory;
  }
  state = "held";
};

const restore = () => {
  if (before !== null && variant !== "forgetsToRestore") {
    memory = before;
  }
  before = null;
};

/** The cell fails or stops, and the worker goes back by itself. @fair */
export const fail = () => {
  if (thread !== "trying") {
    return;
  }
  restore();
  thread = "idle";
  state = "none";
};

/** Whoever asked keeps the trial. It answers whether there was one. */
export const keep = () => {
  if (state !== "held" || tried === null) {
    return;
  }
  state = "none";
  kept = tried;
  if (variant !== "keepsLate") {
    saved = tried;
  }
  tried = null;
  inbox = [...inbox, "keep"];
};

/** Something else needs the namespace. */
export const undo = () => {
  if (state !== "held") {
    return;
  }
  state = "none";
  tried = null;
  inbox = [...inbox, "undo"];
};

/** The worker reads a message. @fair */
export const hear = () => {
  const [message] = inbox;

  if (thread !== "idle" || message === undefined) {
    return;
  }
  inbox = inbox.slice(1);
  if (message === "keep") {
    before = null;
    if (variant === "keepsLate") {
      saved = memory;
    }
  } else if (message === "undo") {
    restore();
  } else {
    thread = "running";
  }
};

/** An ordinary cell runs after it, which the worker reads in its turn. */
export const run = () => {
  if (state === "none" && !ran && thread === "idle") {
    ran = true;
    waiting = true;
    inbox = [...inbox, "run"];
  }
};

/** The cell ends by itself. @fair */
export const finish = () => {
  if (thread === "running") {
    thread = "idle";
    waiting = false;
  }
};

/** `terminate`: the worker takes too long, and another starts from what was saved. */
export const end = () => {
  if (ended || (thread === "idle" && !waiting)) {
    return;
  }
  ended = true;
  waiting = false;
  memory = saved;
  before = null;
  inbox = [];
  tried = null;
  thread = "idle";
  state = "none";
};

const isQuiet = () => thread === "idle" && inbox.length === 0 && state === "none";

export const stops = () => {
  if (isQuiet()) {
    process.exit();
  }
};

// Rules

/** A trial that failed, was stopped or was taken back leaves nothing. */
export const nothingIsLeft = () => !isQuiet() || memory.length <= kept.length;

/** A trial that was kept stays, whatever becomes of the worker. */
export const keptStays = () => !isQuiet() || memory.length >= kept.length;
