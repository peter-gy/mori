/**
 * Stopping a composite run while one of its transfers waits for the disk.
 *
 * An admission stages blobs under the coordinator's lock, and an engine loads them on its
 * own. A run reads a value from the engine that holds it, and asks the spool to keep it,
 * without the lock. Staging, loading, and keeping each wait for a turn on the spool. The
 * disk may never answer, as a network mount that hangs, and neither may the engine that is
 * asked for a value. A person who stops a
 * run relies on the stop to end, and on nothing of the run to start after it.
 *
 * @covers packages/@mori-compose/src/Spool.ts#serial 37e63235230e331a
 * @covers packages/@mori-compose/src/Spool.ts#cancellable 4b01d07debe189a7
 * @covers packages/@mori-compose/src/Coordinator.ts#evaluate 7c4421b23d1f76d9
 * @covers packages/@mori-compose/src/Coordinator.ts#revoke 70ea95be417c58cd
 * @covers packages/@mori-compose/src/Coordinator.ts#make.take 6a8f8a10f9dd3885
 * @covers packages/@mori-compose/src/Coordinator.ts#unlessFenced e3a05ad107787a6b
 * @bounds one run with one segment, one turn of another notebook ahead of it
 * @omits cleanup, which waits a second for its turn and then lets it run on alone, and
 * linked reads, which the run's fence interrupts
 * @mutation fencesUnderLock stopEnds a stop takes the lock before it fences the run
 * @mutation staysForTheTurn stopEnds a caller cannot leave a turn that began
 * @mutation leavesTheChild stopEnds a stop does not end the loads the engine waits for
 * @mutation staysForTheEngine stopEnds a run waits for the engine it reads from, whatever happens
 * @mutation admitsFenced nothingStartsAfterTheFence an admission does not look at the fence again once it staged
 * @mutation freesTheTurn turnsNeverOverlap a caller that leaves lets the next turn begin
 * @module
 */
const variant = "none" as
  | "none"
  | "fencesUnderLock"
  | "staysForTheTurn"
  | "leavesTheChild"
  | "staysForTheEngine"
  | "admitsFenced"
  | "freesTheTurn";

// Where the run stands: each `waits` state waits for a turn on the spool. Only the
// admission holds the lock meanwhile.
let run:
  | "planned"
  | "waitsToStage"
  | "evaluates"
  | "waitsToLoad"
  | "reads"
  | "waitsToKeep" = "planned";
let ended = false;
let locked: "none" | "run" | "stop" = "none";
let fenced = false;
let stop: "none" | "asked" | "revoking" | "done" = "none";
// The turns the disk works on now: another notebook's, and the run's.
let othersTurn = true;
let ownTurn = false;
// Observation: the child admitted the run although it was fenced.
let startedFenced = false;

const waits = () =>
  run === "waitsToStage" || run === "waitsToLoad" || run === "waitsToKeep";

/** The segment takes the lock and asks for its staging turn. @fair */
export const admission = () => {
  if (run !== "planned" || ended || locked !== "none") {
    return;
  }
  if (fenced) {
    ended = true;
    return;
  }
  locked = "run";
  run = "waitsToStage";
};

/** The run's turn begins once no other is under way. */
export const turnBegins = () => {
  if (!waits() || ended || ownTurn || (othersTurn && variant !== "freesTheTurn")) {
    return;
  }
  ownTurn = true;
};

/** The disk answers the other notebook, which nothing guarantees. */
export const othersTurnEnds = () => {
  if (!othersTurn) {
    return;
  }
  othersTurn = false;
};

/** The disk answers the run's turn, which nothing guarantees either. */
export const ownTurnEnds = () => {
  if (!ownTurn) {
    return;
  }
  ownTurn = false;
  if (ended) {
    return;
  }
  if (run === "waitsToStage") {
    locked = "none";
    admit();
  } else if (run === "waitsToLoad") {
    run = "evaluates";
  } else {
    ended = true;
  }
};

const admit = () => {
  if (fenced && variant !== "admitsFenced") {
    ended = true;
    return;
  }
  startedFenced ||= fenced;
  run = "evaluates";
};

/** The engine's import cell loads a staged value. */
export const loads = () => {
  if (run !== "evaluates" || ended) {
    return;
  }
  run = "waitsToLoad";
};

/** The child run ended, and the run asks the engine for a value that a later step reads. */
export const reads = () => {
  if (run !== "evaluates" || ended) {
    return;
  }
  run = "reads";
};

/** The engine answers, which nothing guarantees, and the run asks the spool to keep it. */
export const engineAnswers = () => {
  if (run !== "reads" || ended) {
    return;
  }
  run = "waitsToKeep";
};

/** Whatever the run itself waits for, it leaves once it is fenced. @fair */
export const leaves = () => {
  if (
    !fenced ||
    ended ||
    (run !== "waitsToStage" && run !== "reads" && run !== "waitsToKeep")
  ) {
    return;
  }
  if (variant === "staysForTheEngine" && run === "reads") {
    return;
  }
  if (variant === "staysForTheTurn" && ownTurn) {
    return;
  }
  if (run === "waitsToStage") {
    locked = "none";
  }
  ended = true;
};

/** A client stops the run. */
export const stops = () => {
  if (stop !== "none") {
    return;
  }
  stop = "asked";
  if (variant !== "fencesUnderLock") {
    fenced = true;
  }
};

/** The stop takes the lock and cancels the child run with its loads. @fair */
export const revokes = () => {
  if (stop !== "asked" || locked !== "none") {
    return;
  }
  fenced = true;
  stop = "revoking";
  if (run === "waitsToLoad" && variant === "leavesTheChild") {
    return;
  }
  if (run === "evaluates" || run === "waitsToLoad") {
    ended = true;
  }
};

/** The stop answers once the run let go of its engine. @fair */
export const stopAnswers = () => {
  if (stop !== "revoking" || !(ended || run === "planned")) {
    return;
  }
  stop = "done";
};

// Rules

/** A run that was fenced is never admitted. */
export const nothingStartsAfterTheFence = () => !startedFenced;

/** The spool works on one turn at a time, also after a caller left. */
export const turnsNeverOverlap = () => !(othersTurn && ownTurn);

const stopped = () => stop === "done";

/**
 * A stop ends, whether or not the disk ever answers.
 *
 * @leadsTo stopped
 */
export const stopEnds = () => stop === "asked";

export const settles = () => {
  if (stopped()) {
    process.exit();
  }
};
