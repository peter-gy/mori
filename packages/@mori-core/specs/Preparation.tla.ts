/**
 * A runtime's preparation in @mori/core's Notebook: the starts that share one, the
 * replacement that prepares after a restart, and the stop or the removal that cancels
 * either.
 *
 * The backend's `prepare` acquires what a runtime needs and may take as long as it
 * likes, so `finishPrepare` has no fairness here: a preparation may never end. A stop and
 * a removal still have to go through, and everything acquired still has to be released.
 *
 * The runtime's state is the shipped `internal/lifecycle.ts`, whose transitions the
 * actions take. A preparation and the resources of the runtime that adopts it share a
 * name. What it acquired is held until its scope has closed, which a fiber of the
 * notebook's does after the step that gave it up.
 *
 * A `prepare` that fails or interrupts itself answers with a fault, and the runtime it was
 * for ends `failed`.
 *
 * @covers packages/@mori-core/src/Notebook.ts#make.release 0cd32f69828f418a
 * @covers packages/@mori-core/src/Notebook.ts#make.preparing 760097e685a169bc
 * @covers packages/@mori-core/src/Notebook.ts#make.launch bfede0dbe9d99b1b
 * @covers packages/@mori-core/src/Notebook.ts#make.prepare d207f0c8cac05fc3
 * @covers packages/@mori-core/src/Notebook.ts#make.giveUp ae6b00cc8f970f3a
 * @covers packages/@mori-core/src/Notebook.ts#make.handle.start 3e03ff6c0039a4a2
 * @covers packages/@mori-core/src/Notebook.ts#make.handle.stop f50613969dc1b12e
 * @covers packages/@mori-core/src/Notebook.ts#make.faulted 90040e085be920d5
 * @covers packages/@mori-core/src/internal/engine.ts#make.call 4b0d44cdebd6db70
 * @covers packages/@mori-core/src/internal/engine.ts#make.prepare 15703aba41b2e7fe
 * @covers packages/@mori-core/src/internal/engine.ts#closing ed3dc43632e90478
 * @covers packages/@mori-core/src/internal/lifecycle.ts 1e6039aa5f01c798
 * @bounds two starts, one restart, one stop, one removal, three preparations
 * @omits decisions, which end a preparation as a stop does, runs, which `RunDispatch` checks, and a closing host, which answers its starts with an interruption
 * @mutation overlapsRelease onePreparationHoldsResources a preparation begins while an earlier one still releases
 * @mutation leaksResources everythingHeldHasAnOwner a runtime that ended does not release its preparation
 * @mutation keepsAbandoned someStartWaitsForThePreparation the last start to go away leaves the preparation
 * @mutation startsWithdrawn withdrawnRuntimeNeverStarts a prepared replacement is started without checking that it is still owed
 * @mutation startsUnprepared onlyPreparedRuntimesStart a start does not wait for its preparation
 * @mutation prepareHoldsControl stopIsAnswered a preparation runs under control, so a stop waits for it
 * @mutation releaseWaits removalReleasesEverything closing a preparation waits for `prepare` where it should stop it
 * @mutation dropsInterruption faultedPreparationEnds an interruption that `prepare` raises itself ends its fiber without an answer
 * @module
 */
import * as Lifecycle from "../src/internal/lifecycle.ts";

const variant = "none" as
  | "none"
  | "overlapsRelease"
  | "leaksResources"
  | "keepsAbandoned"
  | "startsWithdrawn"
  | "startsUnprepared"
  | "prepareHoldsControl"
  | "releaseWaits"
  | "dropsInterruption";

type Client = "a" | "b";
type Id = "p1" | "p2" | "p3";
/** Where the fiber of a preparation is, from the step that began it. */
type Stage = "none" | "waiting" | "acquired" | "prepared" | "faulted";

const ids: ReadonlyArray<Id> = ["p1", "p2", "p3"];

// A runtime as a start or a restart reserves it, named after its preparation. The
// transitions copy the ids and times and never read them.
const reserved = (id: Id): Lifecycle.Reserved<Id> => ({
  runtime: {
    // @ts-expect-error SAFETY: only the protocol's schemas make a branded id.
    id,
    // @ts-expect-error SAFETY: as above.
    notebook_id: "n1",
    marimo_version: null,
    // @ts-expect-error SAFETY: as above, for a timestamp.
    created_at: "t0",
    state: { status: "starting", message: null },
  },
  resources: id,
});

let state: Lifecycle.State<Id, Id> = Lifecycle.none;
let begun = 0;
const stages = new Map<Id, Stage>([
  ["p1", "none"],
  ["p2", "none"],
  ["p3", "none"],
]);
// What preparations acquired and have not released, and `releasing`, the scopes that a
// fiber of the notebook's is closing.
const held = new Set<Id>();
const releasing = new Set<Id>();

// launch(): the replacement whose prepared fiber waits for control to send its `start`. It
// goes on until its scope has closed.
let launching: Id | "none" = "none";

// Which starts were made, and `Preparation.waiting`.
const asked = new Set<Client>();
const waiting = new Set<Client>();

// The one command that holds control across its backend call.
let control: "free" | "start" | "stop" = "free";
let restarted = false;
let stopAsked = false;
let stopAnswered = false;

// Observations for the rules: the runtimes the backend was sent a `start` for, the ones a
// stop withdrew before that, and whether one was started before it was prepared.
const started = new Set<Id>();
const withdrawn = new Set<Id>();
let startedEarly = false;
// The preparations whose `prepare` ended in a fault.
const broken = new Set<Id>();

// release(): closes a preparation's scope in a fiber of its own.
const release = (id: Id) => {
  // Closing the scope stops the fiber, wherever it is.
  if (variant !== "releaseWaits" || stages.get(id) !== "acquired") {
    stages.set(id, "none");
  }
  releasing.add(id);
};

// advance(): enters the step's state and lets go of what no runtime keeps.
const advance = (step: Lifecycle.Step<Lifecycle.State<Id, Id>, Id>) => {
  state = step.state;
  for (const resources of variant === "leaksResources" ? [] : step.released) {
    release(resources);
  }
};

// The next preparation's name. The bounds below never ask for a fourth.
const next = (): Id => ids[begun] ?? "p3";

// giveUp(): the preparation goes unless a runtime adopted it, and its starts with it.
const giveUp = () => {
  const preparation = Lifecycle.preparation(state);
  if (preparation === null) {
    return;
  }
  state = Lifecycle.abandon(state);
  waiting.clear();
  release(preparation);
};

// start(): begins a preparation, or shares the one under way. One that finds a live
// runtime answers with it.
export const start = (client: Client) => {
  if (asked.has(client) || state._tag === "Closed") {
    return;
  }
  if (state._tag === "None" || state._tag === "Ended") {
    if (begun === ids.length) {
      return;
    }
    const id = next();
    begun += 1;
    state = Lifecycle.prepare(state, id);
    stages.set(id, "waiting");
  }
  asked.add(client);
  if (state._tag === "Preparing") {
    waiting.add(client);
  }
};

// start(): a caller goes away while it waits, and the last one gives the preparation up.
export const leave = (client: Client) => {
  if (!waiting.has(client)) {
    return;
  }
  waiting.delete(client);
  if (waiting.size === 0 && variant !== "keepsAbandoned") {
    giveUp();
  }
};

// preparing(): the backend's `prepare` begins once every earlier release is done.
export const acquire = (id: Id) => {
  const waits = releasing.size > 0 && variant !== "overlapsRelease";
  if (stages.get(id) !== "waiting" || waits) {
    return;
  }
  held.add(id);
  stages.set(id, "acquired");
};

// The backend's `prepare` returns. It may never do so.
export const finishPrepare = (id: Id) => {
  if (stages.get(id) !== "acquired") {
    return;
  }
  stages.set(id, "prepared");
  if (state._tag === "Starting" && state.owed && state.resources === id) {
    launching = id;
  }
};

// The backend's `prepare` fails or interrupts itself. engine.prepare answers with a fault,
// which `preparing` hands on as it does a value.
export const faultPrepare = (id: Id) => {
  if (stages.get(id) !== "acquired") {
    return;
  }
  broken.add(id);
  stages.set(id, variant === "dropsInterruption" ? "none" : "faulted");
};

/**
 * adopt(): under control, the first start publishes the runtime and starts it, and the
 * ones that shared the preparation answer with it. It keeps control until a fault has
 * ended the runtime.
 *
 * @fair
 */
export const adopt = () => {
  if (control !== "free" || state._tag !== "Preparing") {
    return;
  }
  const id = state.preparation;
  if (stages.get(id) === "faulted") {
    advance(Lifecycle.adopt(state, reserved(id), undefined, null));
    waiting.clear();
    control = "start";
    return;
  }
  if (stages.get(id) !== "prepared" && variant !== "startsUnprepared") {
    return;
  }
  startedEarly = startedEarly || stages.get(id) !== "prepared";
  advance(Lifecycle.adopt(state, reserved(id), undefined, null));
  waiting.clear();
  started.add(id);
};

/**
 * faulted(): under the lock, ends the runtime a fault was for, unless it is gone. A
 * start's fiber calls it with control, and a replacement's without.
 *
 * @fair
 */
export const endFaulted = () => {
  const live = Lifecycle.live(state);
  const faulted = live !== null && stages.get(live.resources) === "faulted";
  if (control !== "start" && !faulted) {
    return;
  }
  if (control === "start") {
    control = "free";
  }
  if (live !== null && faulted) {
    // @ts-expect-error SAFETY: only the protocol's schemas make a timestamp.
    advance(Lifecycle.end(live, { kind: "failed" }, "t3"));
  }
};

// The backend's Running report, which only a runtime it was sent a `start` for gets.
export const becomeReady = () => {
  if (
    state._tag !== "Starting" ||
    state.owed ||
    stages.get(state.resources) === "faulted"
  ) {
    return;
  }
  advance(Lifecycle.ready(state, null, []));
};

// restart(): reserves the replacement, whose scope holds nothing yet.
export const restart = () => {
  if (
    control !== "free" ||
    state._tag !== "Ready" ||
    restarted ||
    begun === ids.length
  ) {
    return;
  }
  restarted = true;
  const id = next();
  begun += 1;
  advance(Lifecycle.restart(state, reserved(id), null));
};

// finish(): the old runtime ended, and a replacement that took over begins to prepare.
export const end = () => {
  if (state._tag !== "Stopping" && state._tag !== "Replacing") {
    return;
  }
  // @ts-expect-error SAFETY: only the protocol's schemas make a timestamp.
  const step = Lifecycle.end(state, { kind: "stopped" }, "t1");
  advance(step);
  if (step.state._tag === "Starting") {
    stages.set(step.state.resources, "waiting");
  }
};

// launch(): the replacement's start goes out under control, unless a stop withdrew it.
export const sendOwedStart = () => {
  if (control !== "free" || launching === "none") {
    return;
  }
  const id = launching;
  launching = "none";
  const waits = state._tag === "Starting" && state.resources === id;
  if (!waits && variant !== "startsWithdrawn") {
    return;
  }
  started.add(id);
  if (state._tag === "Starting" && waits) {
    state = Lifecycle.claim(state);
  }
};

export const askStop = () => {
  if (stopAsked) {
    return;
  }
  stopAsked = true;
};

/**
 * stop(): cancels a first start's preparation, withdraws a replacement that prepares, or
 * asks the backend, holding control until that call returns.
 *
 * @fair
 */
export const stop = () => {
  if (!stopAsked || stopAnswered || control !== "free") {
    return;
  }
  if (
    variant === "prepareHoldsControl" &&
    ids.some((id) => stages.get(id) === "acquired")
  ) {
    return;
  }
  const live = Lifecycle.live(state);
  if (live !== null && !(live._tag === "Starting" && live.owed)) {
    advance(Lifecycle.stop(live, null));
    control = "stop";
    return;
  }
  if (live !== null && live._tag === "Starting") {
    withdrawn.add(live.resources);
    // @ts-expect-error SAFETY: only the protocol's schemas make a timestamp.
    advance(Lifecycle.withdraw(live, null, "t2"));
  } else {
    giveUp();
  }
  stopAnswered = true;
};

/** The backend answers the `stop` it was sent. @fair */
export const stopReturns = () => {
  if (control !== "stop") {
    return;
  }
  control = "free";
  stopAnswered = true;
};

// dispose(): the notebook goes, and its scope closes the preparation it held.
export const remove = () => {
  if (state._tag === "Closed") {
    return;
  }
  giveUp();
  advance(Lifecycle.close(state, null));
};

/** A scope finishes closing: `prepare` was stopped, and what it acquired is released. @fair */
export const finishRelease = () => {
  if (
    releasing.size === 0 ||
    (variant === "releaseWaits" &&
      [...releasing].some((id) => stages.get(id) === "acquired"))
  ) {
    return;
  }
  for (const id of releasing) {
    held.delete(id);
    if (launching === id) {
      launching = "none";
    }
  }
  releasing.clear();
};

const quiescent = () => releasing.size === 0 && control === "free";

// Rules

/** The backend holds what one preparation acquired at a time, so none finds the last. */
export const onePreparationHoldsResources = () => held.size <= 1;

/** Everything a preparation acquired belongs to the notebook's state or is being released. */
export const everythingHeldHasAnOwner = () => {
  const live = Lifecycle.live(state);
  const preparation = Lifecycle.preparation(state);

  return ids.every(
    (id) =>
      !held.has(id) ||
      releasing.has(id) ||
      preparation === id ||
      (live !== null && live.resources === id),
  );
};

/** A preparation lasts only while a start waits for it, so none leaves it to a later one. */
export const someStartWaitsForThePreparation = () =>
  Lifecycle.preparation(state) === null || waiting.size > 0;

/** The backend is never sent the start of a replacement a stop withdrew. */
export const withdrawnRuntimeNeverStarts = () =>
  ids.every((id) => !withdrawn.has(id) || !started.has(id));

/** The backend is sent the start of a runtime only once it prepared it. */
export const onlyPreparedRuntimesStart = () => !startedEarly;

const nothingBroken = () => {
  const live = Lifecycle.live(state);
  const preparation = Lifecycle.preparation(state);

  return ids.every(
    (id) =>
      !broken.has(id) ||
      (preparation !== id && (live === null || live.resources !== id)),
  );
};

/**
 * A preparation whose `prepare` failed or interrupted itself ends, and with it the runtime
 * it was for, so no start waits for it and no replacement stays `starting`.
 *
 * @leadsTo nothingBroken
 */
export const faultedPreparationEnds = () => broken.size > 0;

const answered = () => stopAnswered;

/**
 * A stop answers, even while the backend's `prepare` never returns.
 *
 * @leadsTo answered
 */
export const stopIsAnswered = () => stopAsked;

const nothingHeld = () => held.size === 0;

/**
 * A removed notebook releases everything, even while the backend's `prepare` never returns.
 *
 * @leadsTo nothingHeld
 */
export const removalReleasesEverything = () => state._tag === "Closed";

export const stops = () => {
  if (quiescent()) {
    process.exit();
  }
};
