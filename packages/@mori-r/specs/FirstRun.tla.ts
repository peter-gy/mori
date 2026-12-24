/**
 * The first run of an R document, from the click to the worker: the page starts a
 * runtime, waits on its event stream until the worker attached its packages, and only
 * then submits the run, which the host refuses before the runtime is ready.
 *
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.failAll 018939c2816af073
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.handleLine c94c846dda9fed99
 * @covers packages/@mori-r/src/internal/session.ts#launch 2c21d94b1f69c60b
 * @covers packages/@mori-clients/src/Session.ts#until b8769c736e261304
 * @covers packages/@mori-clients/src/Session.ts#readyRuntime cc1d957a853d346e
 * @bounds One click, one stop, one dropped event stream, and a wait that times out at any moment.
 * @omits The run's dispatch once the host accepted it, which `RunDispatch.tla.ts` checks.
 * @omits Lost replies to the start and run requests, which the page reports as failures.
 * @mutation givesUp failsOnlyOnceEnded The page stops waiting after a fixed time though the worker still starts.
 * @mutation submitsEarly submittedRunRuns The page submits the run before the runtime is ready, and the host refuses it.
 * @mutation startsAgain clickedRunRuns The page starts another runtime for each one that ends, and never says why.
 * @mutation missesReady deadlock The page waits for the next event without looking at the state it has.
 * @mutation forgetsReplay deadlock A new event stream begins without the runtime as it is now.
 * @mutation stopWaits stopEnds A stop waits until the worker is ready.
 *
 * @module
 */

const variant = "none" as
  | "none"
  | "givesUp"
  | "startsAgain"
  | "submitsEarly"
  | "missesReady"
  | "forgetsReplay"
  | "stopWaits";

type Status = "none" | "starting" | "ready" | "ended";

let page: "idle" | "started" | "waiting" | "submitted" | "failed" = "idle";
let worker: "none" | "attaching" | "hanging" | "announced" | "gone" = "none";
/** The runtime as the host holds it. */
let runtime: Status = "none";
/** The runtime as the page's session shows it. */
let seen: Status = "none";
/** Whether the session has an event it was not woken for yet. */
let event = false;
let stream: "open" | "dropped" | "reopened" = "open";
let stopping = false;
/** Whether the page waited longer than one timeout. */
let overdue = false;
let ran = false;

const publish = (status: Status) => {
  runtime = status;
  event = stream !== "dropped";
};

/** `ClickedRunStale`, whose `readyRuntime` sends the start */
export const click = () => {
  if (page !== "idle") {
    return;
  }
  page = "started";
  worker = "attaching";
  publish("starting");
};

/**
 * `readyRuntime` begins to wait once the start was answered. `until` first looks at the
 * state the session has.
 *
 * @fair
 */
export const wait = () => {
  if (page !== "started") {
    return;
  }
  page = "waiting";
  if (variant !== "missesReady") {
    settle();
  }
};

/**
 * `prelude.R` attached the document's packages
 *
 * @fair
 */
export const announce = () => {
  if (worker === "attaching") {
    worker = "announced";
  }
};

/** A package's `.onLoad` never returns. */
export const hang = () => {
  if (worker === "attaching") {
    worker = "hanging";
  }
};

/** The worker exits before it is ready. */
export const die = () => {
  if (worker !== "attaching" || stopping) {
    return;
  }
  worker = "gone";
  publish("ended");
};

/**
 * `handleLine` resolves the start on `ready`
 *
 * @fair
 */
export const ready = () => {
  if (worker === "announced" && runtime === "starting" && !stopping) {
    publish("ready");
  }
};

/** The person stops the runtime. */
export const stop = () => {
  if (stopping || (runtime !== "starting" && runtime !== "ready")) {
    return;
  }
  stopping = true;
};

/**
 * `shutdown` ends the launch or the session
 *
 * @fair
 */
export const stopped = () => {
  if (!stopping || runtime === "ended") {
    return;
  }
  if (variant === "stopWaits" && worker !== "announced") {
    return;
  }
  worker = "gone";
  publish("ended");
};

/** What a wait does with the state it reads, and the run the host accepts or refuses. */
const settle = () => {
  if (seen === "ended" && variant === "startsAgain" && !stopping) {
    worker = "attaching";
    publish("starting");
  } else if (seen === "ended") {
    page = "failed";
  } else if (seen === "ready" || variant === "submitsEarly") {
    page = "submitted";
    ran = runtime === "ready";
  }
};

/**
 * The session folds what the stream carries, and wakes its waits
 *
 * @fair
 */
export const deliver = () => {
  if (!event) {
    return;
  }
  event = false;
  seen = runtime;
  if (page === "waiting") {
    settle();
  }
};

export const drop = () => {
  if (stream !== "open") {
    return;
  }
  stream = "dropped";
  event = false;
};

/**
 * A new stream begins with a snapshot
 *
 * @fair
 */
export const reopen = () => {
  if (stream !== "dropped") {
    return;
  }
  stream = "reopened";
  event = variant !== "forgetsReplay";
};

/** `waitFor` times out, and `readyRuntime` goes on while the session shows `starting` */
export const timeout = () => {
  if (page !== "waiting" || overdue || seen !== "starting") {
    return;
  }
  overdue = true;
  if (variant === "givesUp") {
    page = "failed";
  }
};

/** Nothing happens any more, or only the person can end a worker that hangs. */
export const rests = () => {
  if (page === "submitted" || page === "failed" || worker === "hanging") {
    process.exit();
  }
};

// Rules

/** The page gives a click up only for a runtime that ended. */
export const failsOnlyOnceEnded = () => page !== "failed" || runtime === "ended";

const answered = () =>
  page === "submitted" || page === "failed" || worker === "hanging";

/**
 * A click runs the document or shows why not, unless the worker hangs.
 *
 * @leadsTo answered
 */
export const clickedRunRuns = () => page !== "idle" && !answered();

/** A submitted run reaches the runtime unless that was stopped. */
export const submittedRunRuns = () => page !== "submitted" || ran || stopping;

const isEnded = () => runtime === "ended";

/**
 * A stop ends the runtime, also one whose worker hangs.
 *
 * @leadsTo isEnded
 */
export const stopEnds = () => stopping && !isEnded();
