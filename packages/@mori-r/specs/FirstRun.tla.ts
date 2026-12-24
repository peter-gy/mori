/**
 * The first run of an R document, from the click to the worker: the page starts a
 * runtime, waits on its event stream until the worker attached its packages, and only
 * then submits the run, which the host refuses before the runtime is ready.
 *
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.failAll 018939c2816af073
 * @covers packages/@mori-r/src/internal/engine.ts#spawn.handleLine 73461be33402e10c
 * @covers packages/@mori-r/src/internal/session.ts#launch 2c21d94b1f69c60b
 * @covers packages/@mori-core/src/internal/cells.ts#make.shutdown d4aeb8223ee4e34e
 * @covers packages/@mori-core/src/internal/cells.ts#make.launch 6298be4275330d31
 * @covers packages/@mori-clients/src/Session.ts#until b8769c736e261304
 * @covers packages/@mori-clients/src/Session.ts#changing e5d8265d1f355c80
 * @covers packages/@mori-clients/src/Session.ts#readyRuntime cc1d957a853d346e
 * @covers packages/@mori-clients/src/Client.ts#follow 51e9f107810d5ed1
 * @covers packages/@mori-view/src/Notebook.ts#runWithRuntime 63c80673bc3f892c
 * @bounds One click on a document whose last runtime ended, one stop, one dropped event stream, and a wait that times out at any moment.
 * @omits The run's dispatch once the host accepted it, which `RunDispatch.tla.ts` checks.
 * @omits Lost replies and a second client's start, which `readyRuntime` joins through the same wait.
 * @mutation givesUp failsOnlyWithReason The page goes on waiting as long as the host shows the runtime on its way.
 * @mutation readsLast failsOnlyWithReason The page tells the end of the last runtime from the end of the one it started.
 * @mutation submitsEarly submittedRunRuns The page submits the run only once the runtime is ready, since the host refuses it before.
 * @mutation startsAgain clickedRunRuns The page starts one runtime for a click, and says why it ended.
 * @mutation missesReady clickedRunRuns The page looks at the state it has before it waits for the next event.
 * @mutation forgetsReplay clickedRunRuns A new event stream begins with the runtime as it is now.
 * @mutation stopWaits stopEnds A stop ends a worker that is not ready.
 *
 * @module
 */

const variant = "none" as
  | "none"
  | "givesUp"
  | "readsLast"
  | "startsAgain"
  | "submitsEarly"
  | "missesReady"
  | "forgetsReplay"
  | "stopWaits";

/** `last` is the runtime before, which ended. */
type Status = "last" | "starting" | "ready" | "stopping" | "ended";

let page: "idle" | "started" | "waiting" | "submitted" | "failed" = "idle";
let worker: "none" | "attaching" | "hanging" | "announced" | "gone" = "none";
/** The runtime as the host holds it. */
let runtime: Status = "last";
/** The runtime as the page's session shows it. */
let seen: Status = "last";
/** Whether the session has an event it was not woken for yet. */
let event = false;
let stream: "open" | "dropped" | "reopened" = "open";
/** Whether the page saw the runtime on its way since its wait last began. */
let news = false;
/** Whether the page gave up because it heard nothing. */
let unheard = false;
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
    look();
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
  if (worker !== "attaching" || runtime !== "starting") {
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
  if (worker === "announced" && runtime === "starting") {
    publish("ready");
  }
};

/** The person stops the runtime. */
export const stop = () => {
  if (runtime !== "starting" && runtime !== "ready") {
    return;
  }
  publish("stopping");
};

/**
 * `shutdown` ends the launch or the session
 *
 * @fair
 */
export const stopped = () => {
  if (runtime !== "stopping") {
    return;
  }
  if (variant === "stopWaits" && worker !== "announced") {
    return;
  }
  worker = "gone";
  publish("ended");
};

/** `changing`, which holds only while the session is connected */
const changing = () =>
  stream !== "dropped" && (seen === "starting" || seen === "stopping");

/** What a wait does with the state it reads, and the run the host accepts or refuses. */
const look = () => {
  if (stream === "dropped") {
    return;
  }
  news ||= changing();
  if (seen === "ended" && variant === "startsAgain") {
    worker = "attaching";
    publish("starting");
  } else if (seen === "ended" || (seen === "last" && variant === "readsLast")) {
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
    look();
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

/** `waitFor` times out, and `readyRuntime` waits again after news. */
export const timeout = () => {
  if (page !== "waiting") {
    return;
  }
  if (news && variant !== "givesUp") {
    news = changing();
    return;
  }
  page = "failed";
  unheard = !news;
};

/** Nothing happens any more, or only the person can end a worker that hangs. */
export const rests = () => {
  if (page === "submitted" || page === "failed" || worker === "hanging") {
    process.exit();
  }
};

// Rules

/** The page gives a click up only for a runtime that ended, or without news of it. */
export const failsOnlyWithReason = () =>
  page !== "failed" || runtime === "ended" || unheard;

const answered = () =>
  page === "submitted" || page === "failed" || worker === "hanging";

/**
 * A click runs the document or shows why not, unless the worker hangs.
 *
 * @leadsTo answered
 */
export const clickedRunRuns = () => page !== "idle" && !answered();

/** A submitted run reaches the runtime unless that was stopped. */
export const submittedRunRuns = () =>
  page !== "submitted" || ran || runtime === "stopping" || runtime === "ended";

const isEnded = () => runtime === "ended";

/**
 * A stop ends the runtime, also one whose worker hangs.
 *
 * @leadsTo isEnded
 */
export const stopEnds = () => runtime === "stopping";
