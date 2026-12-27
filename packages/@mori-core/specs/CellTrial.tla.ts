/**
 * A cell that is tried while others use the runtime, in the backend of a `Cells` engine.
 *
 * A trial holds the namespace from its start until a run takes it over or it is taken back,
 * which puts the namespace back to how it was. A client can move a slider at any moment. Its
 * value waits until no trial holds the namespace, and a trial that keeps it waiting is ended.
 * The run of the code that was tried takes the trial over when it would do the same, and
 * otherwise evaluates the cell again.
 *
 * @covers packages/@mori-core/src/internal/cells.ts#free dc6e5ded86a92e4b
 * @covers packages/@mori-core/src/internal/cells.ts#giveUp a6a30756dc670988
 * @covers packages/@mori-core/src/internal/cells.ts#takeOver a370161457149181
 * @covers packages/@mori-core/src/internal/cells.ts#attempt 0cab69bfd5bb56ab
 * @covers packages/@mori-core/src/internal/cells.ts#rehearse c22383f3d47d29f9
 * @covers packages/@mori-core/src/internal/cells.ts#assign 703605db9128a3b1
 * @bounds one cell that reads one slider, two moves of it, two trials
 * @omits how the session tries a cell, which `WorkerTrial` checks, and what a client reads meanwhile, which waits as a move of the slider does
 * @mutation assignsDuringTrial movedValueStays the wait in `assign`, so a trial that is taken back takes the slider's value with it
 * @mutation waitsForTrial movedValueArrives the end of a trial that keeps others waiting, so one that never ends stops the slider for good
 * @mutation trustsTheStop movedValueArrives the second look in `giveUp`, so a cell that ends as it is asked to stop holds the namespace for good
 * @mutation takesAnyTrial trialShowsItsOwnValues the comparison in `takeOver`, so a cell shows what came of a value that has changed
 * @mutation keepsNothing codeRunsOnce the trial, so the run evaluates the cell a second time
 * @module
 */
const variant = "none" as
  | "none"
  | "assignsDuringTrial"
  | "waitsForTrial"
  | "takesAnyTrial"
  | "trustsTheStop"
  | "keepsNothing";

type Value = 0 | 1 | 2;

const after = (value: Value): Value => (value === 0 ? 1 : 2);

/** The slider as clients see it, and the value the namespace holds. */
let moved: Value = 0;
let held: Value = 0;
/** Whether a move waits to reach the namespace. */
let waits = false;
/** The trial, with the value it ran with. A trial taken back restores that value. */
let trial: "none" | "running" | "done" = "none";
/** Whether the running cell was asked to stop, which it can be too late to hear. */
let stopping = false;
let triedWith: Value = 0;
let trials = 0;
/** Whether the run of the code that was tried waits, and whether its readers' run does. */
let queued = false;
let stale = false;
/** Which of the texts the document has. */
let code = 0;
// For the rules.
let tookOld = false;
let twice = false;

/** Someone moves the slider, which clients see at once. */
export const move = () => {
  if (moved < 2 && !waits) {
    moved = after(moved);
    waits = true;
  }
};

/** `assign`, once `free` lets it. @fair */
export const assign = () => {
  if (!waits || (trial !== "none" && variant !== "assignsDuringTrial")) {
    return;
  }
  held = moved;
  waits = false;
  stale = true;
};

/** `attempt`: the trial begins once no run holds the namespace. */
export const begin = () => {
  if (trial === "none" && !queued && !stale && trials < 2) {
    trials += 1;
    trial = "running";
    stopping = false;
    triedWith = held;
  }
};

const takeBack = () => {
  trial = "none";
  held = triedWith;
};

/** The cell ends by itself, which one that loops forever never does. It may have been asked to. */
export const finish = (fits: boolean) => {
  if (trial !== "running") {
    return;
  }
  if (fits) {
    trial = "done";
  } else {
    takeBack();
  }
};

/** The session lets go of a cell that was asked to stop. @fair */
export const stopped = () => {
  if (trial === "running" && stopping) {
    takeBack();
  }
};

/** `free` loses patience, and `giveUp` asks the cell to stop, or takes back what it did. @fair */
export const giveUp = () => {
  if (!waits || variant === "waitsForTrial") {
    return;
  }
  if (trial === "running") {
    stopping = true;
  } else if (trial === "done" && !(stopping && variant === "trustsTheStop")) {
    takeBack();
  }
};

/** The notebook takes the code of a trial that fits, and queues its run. @fair */
export const accept = () => {
  if (trial === "done" && !stopping && !queued && code < trials) {
    code = trials;
    queued = true;
  }
};

/** The notebook finds that someone changed the cell, and drops the trial. */
export const drop = () => {
  if (trial === "done" && !stopping && !queued) {
    takeBack();
  }
};

/** `runCells`: the run takes the trial over, or evaluates the cell. @fair */
export const run = () => {
  if (!queued || trial === "running") {
    return;
  }
  queued = false;
  if (
    trial === "done" &&
    variant !== "keepsNothing" &&
    (triedWith === moved || variant === "takesAnyTrial")
  ) {
    tookOld = tookOld || triedWith !== moved;
    trial = "none";
    return;
  }
  if (trial === "done") {
    twice = twice || triedWith === moved;
    takeBack();
  }
};

/** The cells that read the slider run again. @fair */
export const rerun = () => {
  if (stale && !queued && trial === "none") {
    stale = false;
  }
};

const isQuiet = () => !waits && !queued && !stale && trial === "none";

export const stops = () => {
  if (isQuiet()) {
    process.exit();
  }
};

// Rules

/** The namespace has the value clients see, once nothing is on its way. */
export const movedValueStays = () => !isQuiet() || held === moved;

const arrived = () => !waits;

/**
 * A slider that someone moved reaches the namespace.
 *
 * @leadsTo arrived
 */
export const movedValueArrives = () => waits;

/** A cell never shows a trial's result for a value that has changed since. */
export const trialShowsItsOwnValues = () => !tookOld;

/** Code that was tried with the values there are is not evaluated again. */
export const codeRunsOnce = () => !twice;
