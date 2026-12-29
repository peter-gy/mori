/**
 * A composite runtime and the child runtime its runs start in one engine, in
 * `Coordinator.ts`: runs that open the engine themselves, the cancellation, stop, and
 * fault that fence them, and the shutdown the next runtime waits for.
 *
 * An engine may never finish starting and a cell may never end, so neither has fairness.
 * A cancelled run still has to end, and a stop still has to go through. Everything the
 * coordinator does by itself is fair, since its fibers run until they wait. A child ends
 * once it is asked to, because `Child.ts` gives up on one that does not answer and the
 * coordinator then deletes it.
 *
 * Each action under the coordinator's lock is one step. `locked(...)` marks those in the
 * code, and a fault, a stop, a cancellation, and an admission are the ones that race. A stop
 * and a cancellation fence their runs before they wait for the lock.
 *
 * @covers packages/@mori-compose/src/Coordinator.ts#halt d60bfea1a2f5770a
 * @covers packages/@mori-compose/src/Coordinator.ts#make.revoke 70ea95be417c58cd
 * @covers packages/@mori-compose/src/Coordinator.ts#make.fault c65ab07d5ebd10bb
 * @covers packages/@mori-compose/src/Coordinator.ts#make.shutdown a24dc9da4d609c7b
 * @covers packages/@mori-compose/src/Coordinator.ts#make.correlate ca813778f714ca28
 * @covers packages/@mori-compose/src/Coordinator.ts#make.ensureRuntime 51204c2c96367224
 * @covers packages/@mori-compose/src/Coordinator.ts#make.segment cd8114607c33f500
 * @covers packages/@mori-compose/src/Coordinator.ts#make.backend 10daeea9c8e77ccc
 * @bounds one engine a run starts, two runtimes, two runs per runtime, faults of this engine and of another at any time
 * @omits what a second engine's child does, because each engine's start registers and settles on its own and a fault of one reaches the others as `otherEngineFaults`
 * @omits the preparation that starts an engine before the runtime is public, which Preparation.tla.ts in @mori/core covers and whose release halts a child as a run does
 * @omits a cell that is tried in a child, which runs nothing of the composite
 * @omits what the runtime found in the cells, which goes with the runtime, and which `Readings` in @mori/core follows to clients
 * @mutation startRunsToItsEnd cancelledRunEnds a fence interrupts the start a run waits for
 * @mutation stopKeepsRun stopEnds a stop fences its runs
 * @mutation stopFencesOnce stopEnds a stop fences again under the lock, for a run that began meanwhile
 * @mutation cancelLeavesChildRun cancelledRunEnds a cancellation cancels the child run
 * @mutation haltKeepsStart deadlock a start given up settles, so the shutdown goes on
 * @mutation skipsStarts stoppedLeavesNoChild a shutdown waits for a start under way
 * @mutation leavesStarted stoppedLeavesNoChild a start given up is stopped
 * @mutation reusesChild freshRuntimeStartsItsOwn a runtime waits for earlier shutdowns
 * @mutation admitsFenced fencedRunAdmitsNothing an admission checks the fence
 * @mutation stopChecksOutside endedStaysEnded a stop checks the phase under the lock
 * @mutation faultKeepsRun faultedRunEnds a fault fences its runs
 * @module
 */
const variant = "none" as
  | "none"
  | "startRunsToItsEnd"
  | "stopKeepsRun"
  | "stopFencesOnce"
  | "cancelLeavesChildRun"
  | "haltKeepsStart"
  | "skipsStarts"
  | "leavesStarted"
  | "reusesChild"
  | "admitsFenced"
  | "stopChecksOutside"
  | "faultKeepsRun";

type Runtime = 1 | 2;

// The composite runtime the coordinator holds, and `Runtime.phase`.
let runtime: 0 | Runtime = 0;
let phase: "none" | "live" | "stopping" | "ended" = "none";
// Whether the engine's start is registered in `Runtime.starting`.
let starting = false;
// Whether `Runtime.children` holds the child runtime the start answered with.
let adopted = false;
// The shutdown under way, which stops the child once no start is.
let shutdown: "none" | "waiting" | "stopped" = "none";
let shutdownOf: 0 | Runtime = 0;

// The child's runtime in the engine, and the composite runtime whose run started it.
let child: "none" | "starting" | "ready" = "none";
let owner: 0 | Runtime = 0;

// The run the coordinator works on, from `runCells` to its `RunDone`.
let run: "none" | "opening" | "starting" | "halting" | "writing" | "admitted" = "none";
let fenced = false;
let runs = 0;
// The child run of the admitted attempt.
let attempt: "none" | "running" | "ended" = "none";
// Core sent a stop, or a cancellation of the run, which waits for the lock.
let stopWaits = false;
let cancelWaits = false;

// Observation: the child admitted a run whose fence was set.
let admittedFenced = false;

const finish = () => {
  run = "none";
  fenced = false;
  attempt = "none";
  cancelWaits = false;
};

// start(): core hands over a preparation, which waited for `shutdowns`.
export const startsRuntime = () => {
  if (runtime === 2 || phase === "live" || phase === "stopping" || stopWaits) {
    return;
  }
  if (variant !== "reusesChild" && shutdown !== "none") {
    return;
  }
  runtime = runtime === 0 ? 1 : 2;
  phase = "live";
  adopted = false;
  runs = 0;
};

// runCells(): core hands over one run at a time.
export const beginsRun = () => {
  if (phase !== "live" || run !== "none" || runs === 2) {
    return;
  }
  runs += 1;
  run = "opening";
};

/** ensureRuntime(): finds the child running, or registers a start of its own. @fair */
export const ensures = () => {
  if (run !== "opening") {
    return;
  }
  if (fenced || phase !== "live") {
    finish();
    return;
  }
  // The child answers a start with the runtime it has, whoever started that.
  if (child === "ready") {
    adopted = true;
    run = "writing";
    return;
  }
  starting = true;
  child = "starting";
  owner = runtime;
  run = "starting";
};

// The engine finished starting, which it may never do.
export const becomesReady = () => {
  if (child !== "starting" || run !== "starting") {
    return;
  }
  child = "ready";
  adopted = true;
  starting = false;
  run = "writing";
};

/** unlessFenced(): the fence interrupts the start the run waits for. @fair */
export const givesUp = () => {
  if (variant === "startRunsToItsEnd" || run !== "starting" || !fenced) {
    return;
  }
  run = "halting";
};

/** halt(): the start's interruption stops what it left, then settles the start. @fair */
export const halts = () => {
  if (run !== "halting") {
    return;
  }
  if (variant !== "leavesStarted") {
    child = "none";
  }
  if (variant !== "haltKeepsStart") {
    starting = false;
  }
  finish();
};

/** segment(): the admission step, after the projection was written. @fair */
export const admits = () => {
  if (run !== "writing") {
    return;
  }
  if ((fenced && variant !== "admitsFenced") || phase === "ended") {
    finish();
    return;
  }
  // The child refuses a run without a runtime, and the run fails.
  if (child !== "ready") {
    finish();
    return;
  }
  admittedFenced ||= fenced;
  attempt = "running";
  run = "admitted";
};

// The child run ends, which it may never do on its own.
export const childRunEnds = () => {
  if (attempt === "running") {
    attempt = "ended";
  }
};

/** observe(): the attempt ended, and the run goes on to its `RunDone`. @fair */
export const completes = () => {
  if (run === "admitted" && attempt === "ended") {
    finish();
  }
};

// Run.fence(), which a command calls before it waits for the lock.
const fence = () => {
  if (run !== "none") {
    fenced = true;
  }
};

// revoke(), under the lock.
const revoke = () => {
  if (attempt === "running" && variant !== "cancelLeavesChildRun") {
    attempt = "ended";
  }
};

const shutsDown = () => {
  shutdown = "waiting";
  shutdownOf = runtime;
};

export const cancels = () => {
  if (run === "none" || fenced) {
    return;
  }
  fence();
  cancelWaits = true;
};

/** cancel(): under the lock, it cancels the child run the run was admitted with. @fair */
export const cancelTakesLock = () => {
  if (!cancelWaits) {
    return;
  }
  cancelWaits = false;
  revoke();
};

// stop(): core stops the runtime it knows as live, and the command waits for the lock.
export const stop = () => {
  if (phase !== "live" || stopWaits) {
    return;
  }
  stopWaits = true;
  if (variant !== "stopKeepsRun") {
    fence();
  }
};

/** stop(): the phase is checked in the step that cancels the child runs. @fair */
export const stopTakesLock = () => {
  if (!stopWaits) {
    return;
  }
  stopWaits = false;
  if (phase !== "live" && variant !== "stopChecksOutside") {
    return;
  }
  phase = "stopping";
  if (variant !== "stopKeepsRun") {
    if (variant !== "stopFencesOnce") {
      fence();
    }
    revoke();
  }
  shutsDown();
};

const faults = () => {
  phase = "ended";
  if (variant !== "faultKeepsRun") {
    fence();
    revoke();
  }
  shutsDown();
};

// correlate(): the child runtime ended without being asked to, which ends the composite
// runtime that adopted it.
export const childDies = () => {
  if (child !== "ready") {
    return;
  }
  child = "none";
  if (attempt === "running") {
    attempt = "ended";
  }
  if (phase === "live" && adopted) {
    faults();
  }
};

// fault(): another engine's runtime ended, or this one broke the protocol.
export const otherEngineFaults = () => {
  if (phase === "live") {
    faults();
  }
};

/** shutdown(): stops the child once no start is under way. @fair */
export const shutdownStops = () => {
  if (shutdown !== "waiting" || (starting && variant !== "skipsStarts")) {
    return;
  }
  if (adopted) {
    child = "none";
  }
  if (attempt === "running") {
    attempt = "ended";
  }
  shutdown = "stopped";
};

/** shutdown(): ends the attempts, closes the runtime's scope, and reports it. @fair */
export const shutdownEnds = () => {
  if (shutdown !== "stopped" || (run !== "none" && variant !== "skipsStarts")) {
    return;
  }
  if (shutdownOf === runtime) {
    phase = "ended";
  }
  shutdown = "none";
};

// Rules

/** Nothing of a run starts in an engine once the run was cancelled or stopped. */
export const fencedRunAdmitsNothing = () => !admittedFenced;

/** A runtime that ended, with its shutdown done, left no child runtime behind. */
export const stoppedLeavesNoChild = () =>
  phase !== "ended" || shutdown !== "none" || child === "none";

/** A runtime never works in a child runtime that an earlier one started. */
export const freshRuntimeStartsItsOwn = () =>
  child !== "ready" || !adopted || owner === runtime;

/** @always A runtime that ended never comes back under its own id. */
export const endedStaysEnded = (before: { phase: string; runtime: number }) =>
  before.phase !== "ended" || phase === "ended" || runtime !== before.runtime;

const idle = () => run === "none";
const ended = () => phase === "ended" && shutdown === "none";

/** @leadsTo idle */
export const cancelledRunEnds = () => fenced && phase === "live";

/** @leadsTo ended */
export const stopEnds = () => phase === "stopping";

/** @leadsTo idle */
export const faultedRunEnds = () => phase === "ended" && run === "starting";

/** What the coordinator and the engine show, for the property test that drives both. */
export const observe = () => ({
  live: phase === "live",
  ended: phase === "ended" && shutdown === "none",
  running: run !== "none",
  child,
  childRun: attempt === "running",
});

export const settles = () => {
  if (run === "none" && shutdown === "none" && !stopWaits) {
    process.exit();
  }
};
