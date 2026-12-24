/**
 * The record a host keeps in @mori/core's Discovery: a host that publishes it, looks after
 * it while it runs and removes it when it stops or loses it by crashing, among programs
 * that clean the directory. `LocalHosts.tla.ts` models who reads the record.
 *
 * Every few seconds the host looks at its record, and writes it again in a later step when
 * it was gone. Stopping interrupts that work, waits for a look that began, and then removes
 * the record. Another program removes a record by its own rule at any time. One of mori's
 * hosts does when it starts, which asks for the process and removes the record in two
 * steps. It may run elsewhere, where a process id means another process, and the clock may
 * have been set, after which the start time of a process that runs reads differently.
 *
 * @covers packages/@mori-core/src/Discovery.ts#prune 58424386151317fa
 * @covers packages/@mori-core/src/Discovery.ts#stands 7d4d051fcb946370
 * @covers packages/@mori-core/src/Discovery.ts#publish b2a3e7e1acbee285
 * @covers packages/@mori-core/src/internal/origins.ts 610c40e5b6f07eaa
 * @bounds one host, two removals by another program, one of mori's hosts that starts here
 *   and one that starts elsewhere, one change of the clock
 * @omits what a record holds, since one that others changed is written again as one that
 *   is gone is
 * @omits a write that fails, which the next look repeats
 * @mutation neverLooks goneRecordComesBack a host looks after its record while it runs
 * @mutation stopsWithoutWaiting stoppedHostLeavesNone the record goes after a look ended
 * @mutation ignoresOrigin moriSparesRunningHosts a record from elsewhere is left alone
 * @mutation trustsStartTimes moriSparesRunningHosts a start time that differs says nothing
 * @module
 */
const variant = "none" as
  | "none"
  | "neverLooks"
  | "stopsWithoutWaiting"
  | "ignoresOrigin"
  | "trustsStartTimes";

type Place = "here" | "elsewhere";

let host: "running" | "stopping" | "stopped" | "crashed" = "running";
let recorded = true;
/** Whether a look found the record gone and writes it now. */
let writing = false;
let clockMoved = false;
let removals = 0;

/** What each of mori's hosts that start made of the record: it waits, or removes it. */
const pruning = {
  here: "idle" as "idle" | "judged" | "done",
  elsewhere: "idle" as "idle" | "judged" | "done",
};
let removedWhileRunning = false;

/** @fair */
export const look = () => {
  if (host !== "running" || recorded || writing || variant === "neverLooks") {
    return;
  }
  writing = true;
};

/** @fair */
export const write = () => {
  if (!writing || host === "crashed") {
    return;
  }
  writing = false;
  recorded = true;
};

// The scope closes: it interrupts the loop, whose look ends first.
export const stop = () => {
  if (host !== "running") {
    return;
  }
  host = "stopping";
};

/** @fair */
export const remove = () => {
  if (host !== "stopping" || (writing && variant !== "stopsWithoutWaiting")) {
    return;
  }
  recorded = false;
  host = "stopped";
};

export const crash = () => {
  if (host !== "running") {
    return;
  }
  host = "crashed";
  writing = false;
};

export const setClock = () => {
  if (clockMoved) {
    return;
  }
  clockMoved = true;
};

// Another program, such as a marimo host that cannot see the process.
export const clean = () => {
  if (!recorded || removals >= 2) {
    return;
  }
  removals += 1;
  recorded = false;
};

// prune(): a process id says something only where the record was written.
export const judge = (place: Place) => {
  if (pruning[place] !== "idle" || !recorded) {
    return;
  }
  const alive = host === "running" || host === "stopping";
  const sees = place === "here" && alive;
  const gone = variant === "trustsStartTimes" ? !sees || clockMoved : !sees;
  const mayJudge = place === "here" || variant === "ignoresOrigin";
  pruning[place] = gone && mayJudge ? "judged" : "done";
};

export const prune = (place: Place) => {
  if (pruning[place] !== "judged") {
    return;
  }
  pruning[place] = "done";
  if (recorded && host === "running") {
    removedWhileRunning = true;
  }
  recorded = false;
};

const foundOrOver = () => recorded || host !== "running";

// Rules

/**
 * A host that runs and lost its record to another program has it again soon.
 *
 * @leadsTo foundOrOver
 */
export const goneRecordComesBack = () => host === "running" && !recorded;

/** A host that stopped leaves no record behind, whatever it was doing to it. */
export const stoppedHostLeavesNone = () => host !== "stopped" || !recorded;

/** None of mori's hosts removes the record of a host that runs, here or elsewhere. */
export const moriSparesRunningHosts = () => !removedWhileRunning;

export const stops = () => {
  if (host === "stopped" || host === "crashed" || recorded) {
    process.exit();
  }
};
