/**
 * The calls on a DuckDB database beside its close: a close refuses later calls, waits for
 * the open ones no longer than a limit, and lets go of the database once none is open.
 *
 * Each exported action is one indivisible step of `DuckDbCalls.ts`. A call may never
 * settle, so nothing promises that `settle` runs.
 *
 * @covers packages/@mori-sql/src/DuckDbCalls.ts#make 7ea9f9e062e9981e
 * @bounds two calls, one close
 * @omits the signal that a close aborts, since a call it stops settles like any other
 * @mutation admitsLateCalls releasedUnderNoCall a call that comes after the close began
 *   is refused
 * @mutation releasesAtOnce releasedUnderNoCall the database stays open until the last
 *   call on it has settled
 * @mutation waitsForever closeReturns a call that never settles holds the close up no
 *   longer than the limit
 * @mutation givesUp settledDatabaseIsReleased a call that settles after the limit still
 *   lets go of the database
 * @module
 */
const variant = "none" as
  | "none"
  | "admitsLateCalls"
  | "releasesAtOnce"
  | "waitsForever"
  | "givesUp";

type Call = "a" | "b";
type Step = "idle" | "open" | "settled" | "refused";

const calls = new Map<Call, Step>([
  ["a", "idle"],
  ["b", "idle"],
]);
let closing = false;
let released = false;
let returned = false;

const isOpen = () => [...calls.values()].includes("open");

// run()
export const start = (call: Call) => {
  if (calls.get(call) === "idle") {
    calls.set(call, closing && variant !== "admitsLateCalls" ? "refused" : "open");
  }
};

export const settle = (call: Call) => {
  if (calls.get(call) === "open") {
    calls.set(call, "settled");
  }
};

// close(): refuses what comes later.
export const close = () => {
  closing = true;
};

// close(): the open calls have settled.
/** @fair */
export const release = () => {
  if (
    closing &&
    !released &&
    (!isOpen() || variant === "releasesAtOnce") &&
    !(returned && variant === "givesUp")
  ) {
    released = true;
    returned = true;
  }
};

// close(): the limit passes.
/** @fair */
export const expire = () => {
  if (closing && isOpen() && variant !== "waitsForever") {
    returned = true;
  }
};

export const releasedUnderNoCall = () => !(released && isOpen());

const hasReturned = () => returned;

/** @leadsTo hasReturned */
export const closeReturns = () => closing;

const isReleased = () => released || isOpen();

/** @leadsTo isReleased */
export const settledDatabaseIsReleased = () => closing && !isOpen();

export const stops = () => {
  if (returned && (released || isOpen())) {
    process.exit();
  }
};

/** What the test compares with the code. */
export const observe = () => ({ calls: Object.fromEntries(calls), released, returned });
