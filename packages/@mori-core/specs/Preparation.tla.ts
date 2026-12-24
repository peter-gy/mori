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
 * @covers packages/@mori-core/src/Notebook.ts 4cd06c06d932d699
 * @covers packages/@mori-core/src/internal/lifecycle.ts 1e6039aa5f01c798
 * @bounds two starts, one restart, one stop, one removal, three preparations
 * @module
 */
import * as Lifecycle from "../src/internal/lifecycle.ts";

type Client = "a" | "b";
type Id = "p1" | "p2" | "p3";
/** Where the fiber of a preparation is, from the step that began it. */
type Stage = "none" | "waiting" | "acquired" | "prepared";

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

// Which starts were made, and `Preparation.waiting`.
const asked = new Set<Client>();
const waiting = new Set<Client>();

// The one command that holds control across its backend call.
let control: "free" | "stop" = "free";
let restarted = false;
let stopAsked = false;
let stopAnswered = false;

// Observations for the rules: the runtimes the backend was sent a `start` for, and the
// ones a stop withdrew before that.
const started = new Set<Id>();
const withdrawn = new Set<Id>();

// release(): closes a preparation's scope in a fiber of its own.
const release = (id: Id) => {
  stages.set(id, "none");
  releasing.add(id);
};

// advance(): enters the step's state and lets go of what no runtime keeps.
const advance = (step: Lifecycle.Step<Lifecycle.State<Id, Id>, Id>) => {
  state = step.state;
  for (const resources of step.released) {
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
  if (waiting.size === 0) {
    giveUp();
  }
};

// preparing(): the backend's `prepare` begins once every earlier release is done.
export const acquire = (id: Id) => {
  if (stages.get(id) !== "waiting" || releasing.size > 0) {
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
};

// adopt(): under control, the first start publishes the runtime and starts it, and the
// ones that shared the preparation answer with it.
export const adopt = () => {
  if (
    control !== "free" ||
    state._tag !== "Preparing" ||
    stages.get(state.preparation) !== "prepared"
  ) {
    return;
  }
  const id = state.preparation;
  advance(Lifecycle.adopt(state, reserved(id), undefined, null));
  waiting.clear();
  started.add(id);
};

// The backend's Running report.
export const becomeReady = () => {
  if (state._tag !== "Starting" || state.owed) {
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

// launch(): the replacement's start goes out under control once it is prepared.
export const sendOwedStart = () => {
  if (
    control !== "free" ||
    state._tag !== "Starting" ||
    !state.owed ||
    stages.get(state.resources) !== "prepared"
  ) {
    return;
  }
  started.add(state.resources);
  state = Lifecycle.claim(state);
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
  if (releasing.size === 0) {
    return;
  }
  for (const id of releasing) {
    held.delete(id);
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

/** A runtime becomes ready only once the backend was sent its start. */
export const onlyStartedRuntimesAreReady = () =>
  state._tag !== "Ready" || started.has(state.resources);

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
