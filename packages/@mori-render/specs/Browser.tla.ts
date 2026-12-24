/**
 * The shared browser in @mori/render's Browser: renders that launch it, install it on
 * first use, share it, close it once idle, and lose it when it exits on its own.
 *
 * Each exported action is one indivisible step of `Browser.ts`. `acquire` runs under
 * the lifecycle lock, so the install and the launch it may do are one step, and so are
 * `release`, the idle timer's `closeIdle`, and `exited`. The pages are the turns of
 * `internal/turns.ts`, whose queue lets a render in before it launches anything. The spec
 * allows one page at a time so two renders contend for it. One more may wait, so the
 * third render to arrive is refused. The idle timer is a fiber of its own: `release` arms
 * it for the browser it held, and it fires later, after any number of other steps.
 *
 * A render may leave at any step before it releases, because its request was given up or
 * because its wait or its capture passed a deadline. `leave` gives up the turn it
 * holds, and `release` follows as after a capture that ended.
 *
 * @covers packages/@mori-render/src/Browser.ts 54b6810ddad42bdc
 * @covers packages/@mori-render/src/internal/turns.ts 4191b2eedf004773
 * @bounds three renders, two run once and one twice, one browser exit
 * @module
 */
type Render = "r1" | "r2" | "r3";
type Generation = 1 | 2 | 3 | 4;
type Step = "idle" | "holding" | "capturing" | "captured";

const renders: ReadonlyArray<Render> = ["r1", "r2", "r3"];
const generations = new Set<number>([1, 2, 3, 4]);
const pageLimit = 1;
const queueLimit = 1;
const runLimit = (render: Render) => (render === "r1" ? 2 : 1);

// The lifecycle `State` under the lock, and what the driver did.
let phase: "closed" | "open" = "closed";
let generation = 0;
let users = 0;
let installed = false;
let installs = 0;
let launches = 0;
// The turns at a page in use.
let pages = 0;
// Renders that entered the queue and did not leave it yet.
let admitted = 0;
let refused = 0;
// Idle timers armed for a generation and not fired yet.
const armed = new Set<number>();
let exits = 0;

// Each render's step, the generation it holds, and how often it ran.
const step = new Map<Render, Step>([
  ["r1", "idle"],
  ["r2", "idle"],
  ["r3", "idle"],
]);
const held = new Map<Render, number>([
  ["r1", 0],
  ["r2", 0],
  ["r3", 0],
]);
const runs = new Map<Render, number>([
  ["r1", 0],
  ["r2", 0],
  ["r3", 0],
]);

// Observations for the rules.
let idleClosedAHeldBrowser = false;

const holds = (render: Render) => step.get(render) !== "idle";

const ranOut = (render: Render) => (runs.get(render) ?? 0) >= runLimit(render);

// enter() refuses a render past the queue's bound before it holds anything. acquire():
// an open browser gains a user, a closed one installs if missing and launches.
export const acquire = (render: Render) => {
  if (step.get(render) !== "idle" || ranOut(render)) {
    return;
  }
  if (admitted >= pageLimit + queueLimit) {
    refused += 1;
    runs.set(render, (runs.get(render) ?? 0) + 1);
    return;
  }
  admitted += 1;
  if (phase === "open") {
    armed.clear();
    users += 1;
  } else {
    armed.clear();
    // launch(): the driver reports a missing browser once, and it installs it.
    if (!installed) {
      installs += 1;
      installed = true;
    }
    launches += 1;
    generation += 1;
    phase = "open";
    users = 1;
  }
  held.set(render, generation);
  step.set(render, "holding");
};

// capture(): the render waits for its turn at a page.
export const capture = (render: Render) => {
  if (step.get(render) !== "holding" || pages >= pageLimit) {
    return;
  }
  pages += 1;
  step.set(render, "capturing");
};

// The capture ends, or fails because the browser went away, and gives up its turn.
export const captured = (render: Render) => {
  if (step.get(render) !== "capturing") {
    return;
  }
  pages -= 1;
  step.set(render, "captured");
};

// A render gives up while it waits for a page or captures in one.
export const leave = (render: Render) => {
  if (step.get(render) !== "holding" && step.get(render) !== "capturing") {
    return;
  }
  if (step.get(render) === "capturing") {
    pages -= 1;
  }
  step.set(render, "captured");
};

// release(): only the browser the render held loses a user, and the last one out arms
// the idle timer for it. depart() then makes room in the queue.
export const release = (render: Render) => {
  if (step.get(render) !== "captured") {
    return;
  }
  const generationHeld = held.get(render) ?? 0;
  if (phase === "open" && generation === generationHeld) {
    users -= 1;
    if (users === 0) {
      armed.add(generationHeld);
    }
  }
  admitted -= 1;
  held.set(render, 0);
  step.set(render, "idle");
  runs.set(render, (runs.get(render) ?? 0) + 1);
};

// closeIdle(): the timer closes only the browser it was armed for, and only unused.
export const closeIdle = (armedFor: Generation) => {
  if (!armed.has(armedFor)) {
    return;
  }
  armed.delete(armedFor);
  if (phase === "open" && generation === armedFor && users === 0) {
    if (renders.some((render) => holds(render) && held.get(render) === armedFor)) {
      idleClosedAHeldBrowser = true;
    }
    phase = "closed";
  }
};

// exited(): a browser that exits on its own is forgotten if it is still the current one.
export const exited = () => {
  if (phase !== "open" || exits >= 1) {
    return;
  }
  exits += 1;
  phase = "closed";
};

const quiescent = () =>
  renders.every((render) => step.get(render) === "idle" && ranOut(render)) &&
  armed.size === 0;

// Rules

/** Renders that arrive together share one install. */
export const installsAtMostOnce = () => installs <= 1;

/** The driver launches only an installed browser. */
export const launchesOnlyInstalled = () => launches === 0 || installed;

/** The open browser counts exactly the renders that hold it. */
export const usersCountHolders = () =>
  phase === "closed" ||
  users ===
    renders.filter((render) => holds(render) && held.get(render) === generation).length;

/** The idle timer never closes a browser a render holds. */
export const idleNeverClosesAHeldBrowser = () => !idleClosedAHeldBrowser;

/** At most as many renders capture at once as there are pages. */
export const capturesBounded = () => pages >= 0 && pages <= pageLimit;

/** A page is in use exactly while a render captures in it, however renders end. */
export const pagesCountCaptures = () =>
  pages === renders.filter((render) => step.get(render) === "capturing").length;

/** At most the pages and the queue's places are taken, one by each render let in. */
export const queueBounded = () =>
  admitted === renders.filter(holds).length && admitted <= pageLimit + queueLimit;

/** A browser is launched only once per closed browser. */
export const oneLaunchPerGeneration = () => launches === generation;

/** Every generation the timer is armed for is one the browser had. */
export const timersArmedForKnownGenerations = () =>
  [...armed].every((armedFor) => generations.has(armedFor));

/**
 * The model's observable state, which the property test compares with the real
 * lifecycle. It returns a record, not a boolean, so tla-ts doesn't check it as a rule.
 */
export const observe = () => ({
  phase,
  users: phase === "open" ? users : 0,
  installs,
  launches,
  refused,
});

export const stops = () => {
  if (quiescent()) {
    process.exit();
  }
};
