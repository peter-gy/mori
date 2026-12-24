/**
 * The shared browser in @mori/render's Browser: renders that open it, install it on
 * first use, share it, close it once idle, and lose it when it crashes, does not open, or
 * the renderer closes.
 *
 * Each exported action is one indivisible step of `Browser.ts`. The first render to ask
 * starts opening a browser in the renderer's scope, and it opens or fails later, after any
 * number of other steps, however many of its renders are still there. The pages are the
 * turns of `internal/turns.ts`, whose queue lets a render in before it asks for the
 * browser. The spec allows one page at a time so two renders contend for it. One more may
 * wait, so the third render to arrive is refused. The renderer has one idle timer, a fiber
 * of its own: the last render out arms it, and so does a browser that opens with no render
 * left. A browser process that ends, closed or crashed, reports it later still, when
 * another browser may have taken its place.
 *
 * A render may leave at any step before it releases, because its request was given up or
 * because its wait or its capture passed a deadline. `leave` gives up the turn it holds,
 * and `release` follows as after a capture that ended.
 *
 * @covers packages/@mori-render/src/Browser.ts#make.forget 9b797d906a9588d1
 * @covers packages/@mori-render/src/Browser.ts#make.close 4b0003a25208bc8f
 * @covers packages/@mori-render/src/Browser.ts#make.arm 099da470b77a2719
 * @covers packages/@mori-render/src/Browser.ts#make.launch d93a7df22aeebd0f
 * @covers packages/@mori-render/src/Browser.ts#make.open 6e1c989cf664ad2c
 * @covers packages/@mori-render/src/Browser.ts#make.acquire 4e8142023c98ffb9
 * @covers packages/@mori-render/src/Browser.ts#make.release 5eda989c7d248f26
 * @covers packages/@mori-render/src/Browser.ts#make.capture 316a37b3d41f8aae
 * @covers packages/@mori-render/src/Browser.ts#make.page 144bfb0d7bf54fdf
 * @covers packages/@mori-render/src/internal/turns.ts#make 53e6455c2f28d011
 * @bounds three renders that run once, one page, one place in the queue, one browser
 *   crash, one launch that fails, one close of the renderer
 * @omits an install that fails, which ends as a launch that fails does and installs
 *   again, the length of the idle window and the deadlines, since each may pass at any
 *   step, and a launch that ends as the renderer closes, whose browser the driver closes
 * @mutation reinstalls installsAtMostOnce the install runs only for a missing browser
 * @mutation skipsInstall launchesOnlyInstalled a missing browser is installed first
 * @mutation opensBeside noBrowserLeaks a render joins the browser that opens or is open
 * @mutation forgetsNewBrowser noBrowserLeaks an exit forgets only the browser that ended
 * @mutation armsWhileOpening noBrowserLeaks a render that leaves arms no timer for a
 *   browser that still opens
 * @mutation armsForgotten unusedBrowserIsTimed a render out of a browser that ended leaves
 *   the timer of the next one alone
 * @mutation forgetsTimer unusedBrowserIsTimed a browser that opens with no render left
 *   arms its timer
 * @mutation closesHeldBrowser idleNeverClosesAHeldBrowser the timer checks for users
 * @mutation keepsFailure failureIsForgotten a launch that failed is forgotten
 * @mutation neverAnswers deadlock a launch the close ends answers the renders that wait
 * @mutation opensAfterClose nothingRunsAfterClose a closed renderer opens no browser
 * @mutation leavesOpen nothingRunsAfterClose the close closes the open browser
 * @mutation countsLeavers usersCountHolders a render that leaves is no user, also while
 *   the browser opens
 * @mutation waitsForLaunch leaverHoldsNoPlace a render leaves while the browser opens
 * @mutation drawsWithoutTurn capturesBounded a capture waits for a page
 * @mutation keepsPage pagesCountCaptures a render that leaves gives its page back
 * @mutation admitsEveryone queueBounded a render past the queue is refused
 * @mutation keepsPlace queueBounded a render that ends gives its place back
 * @module
 */
const variant = "none" as
  | "none"
  | "reinstalls"
  | "skipsInstall"
  | "opensBeside"
  | "forgetsNewBrowser"
  | "armsWhileOpening"
  | "armsForgotten"
  | "forgetsTimer"
  | "closesHeldBrowser"
  | "keepsFailure"
  | "neverAnswers"
  | "opensAfterClose"
  | "leavesOpen"
  | "countsLeavers"
  | "waitsForLaunch"
  | "drawsWithoutTurn"
  | "keepsPage"
  | "admitsEveryone"
  | "keepsPlace";

type Render = "r1" | "r2" | "r3";
type Generation = 1 | 2 | 3;
type Step = "idle" | "holding" | "capturing" | "captured" | "done";

const renders: ReadonlyArray<Render> = ["r1", "r2", "r3"];
const pageLimit = 1;
const queueLimit = 1;

// `current`: the browser renders share, by the number of the one it is.
let phase: "none" | "opening" | "open" = "none";
let generation = 0;
let users = 0;
/** The browser the idle timer is armed for, or 0. */
let armed = 0;
let scopeClosed = false;

// What the driver did: browsers that launch, whose process runs, and whose process ended
// without the lifecycle having heard of it yet.
let installed = false;
let installs = 0;
let launches = 0;
const launching = new Set<number>();
const running = new Set<number>();
const ended = new Set<number>();
let crashes = 0;
let failures = 0;

// The turns at a page in use, and the renders let in that did not depart yet.
let pages = 0;
let admitted = 0;
let refused = 0;

// Each render's step and the browser it asked for.
const step = { r1: "idle" as Step, r2: "idle" as Step, r3: "idle" as Step };
const held = { r1: 0, r2: 0, r3: 0 };
/** Whether each render's caller left and the render did not let go yet. */
const left = { r1: false, r2: false, r3: false };

// Observations for the rules.
let idleClosedAHeldBrowser = false;
let heardAnOldFailure = false;

const holds = (render: Render) => step[render] !== "idle" && step[render] !== "done";

/** Every render that waits for the browser `of` hears that it did not open. */
const answer = (of: number) => {
  for (const render of renders) {
    if (step[render] === "holding" && held[render] === of) {
      step[render] = "captured";
    }
  }
};

// enter() refuses a render past the queue's bound. acquire(): the first render starts
// opening a browser, and later ones join it.
export const acquire = (render: Render) => {
  if (step[render] !== "idle") {
    return;
  }
  if (admitted >= pageLimit + queueLimit && variant !== "admitsEveryone") {
    refused += 1;
    step[render] = "done";
    return;
  }
  if (scopeClosed && variant !== "opensAfterClose") {
    step[render] = "done";
    return;
  }
  admitted += 1;
  step[render] = "holding";
  if (phase === "none" || variant === "opensBeside") {
    phase = "opening";
    generation += 1;
    users = 1;
    launching.add(generation);
    // launch(): the driver reports a missing browser, and it installs it.
    if (variant !== "skipsInstall" && (!installed || variant === "reinstalls")) {
      installs += 1;
      installed = true;
    }
  } else {
    users += 1;
    if (phase === "opening" && !launching.has(generation)) {
      heardAnOldFailure = true;
      step[render] = "captured";
    }
  }
  held[render] = generation;
};

// open(): the browser launched. One that no render waits for any more arms its timer.
export const opened = (of: Generation) => {
  if (!launching.has(of)) {
    return;
  }
  launching.delete(of);
  running.add(of);
  launches += 1;
  if (of !== generation || phase !== "opening") {
    return;
  }
  phase = "open";
  if (users === 0 && variant !== "forgetsTimer") {
    armed = of;
  }
};

// open(): the launch failed. The next render tries again.
export const failed = (of: Generation) => {
  if (!launching.has(of) || failures > 0) {
    return;
  }
  failures += 1;
  launching.delete(of);
  answer(of);
  if (of === generation && variant !== "keepsFailure") {
    phase = "none";
  }
};

// capture(): the browser is open, and the render takes its turn at a page.
export const capture = (render: Render) => {
  if (
    step[render] !== "holding" ||
    (phase === "opening" && held[render] === generation) ||
    (pages >= pageLimit && variant !== "drawsWithoutTurn")
  ) {
    return;
  }
  // Once the renderer closed without an answer, the browser never opens.
  if (variant === "neverAnswers" && scopeClosed) {
    return;
  }
  pages += 1;
  step[render] = "capturing";
};

// The capture ends, or fails because the browser went away, and gives up its turn.
export const captured = (render: Render) => {
  if (step[render] !== "capturing") {
    return;
  }
  pages -= 1;
  step[render] = "captured";
};

// A render gives up while the browser opens, while it waits for a page, or in one. The
// caller of a render whose browser never opens may stay, so the mutation leaves that out.
export const leave = (render: Render) => {
  if (step[render] !== "holding" && step[render] !== "capturing") {
    return;
  }
  if (variant === "neverAnswers" && scopeClosed) {
    return;
  }
  if (!left[render]) {
    left[render] = true;
  }
  if (variant === "waitsForLaunch" && phase === "opening") {
    return;
  }
  if (step[render] === "capturing" && variant !== "keepsPage") {
    pages -= 1;
  }
  step[render] = "captured";
  left[render] = false;
};

// release(): the last render out of an open browser arms its idle timer. depart() then
// makes room in the queue.
export const release = (render: Render) => {
  if (step[render] !== "captured") {
    return;
  }
  const of = held[render];
  if (phase !== "none" && of === generation) {
    if (variant !== "countsLeavers" || phase === "open") {
      users -= 1;
    }
    if (users === 0 && (phase === "open" || variant === "armsWhileOpening")) {
      armed = of;
    }
  } else if (variant === "armsForgotten") {
    armed = of;
  }
  if (variant !== "keepsPlace") {
    admitted -= 1;
  }
  held[render] = 0;
  step[render] = "done";
};

// arm(): the idle time is over, and a browser that no render holds closes. Closing one
// that ended before changes nothing.
export const closeIdle = () => {
  if (armed === 0) {
    return;
  }
  const of = armed;
  armed = 0;
  if (of !== generation || phase === "none") {
    return;
  }
  if (users > 0 && variant !== "closesHeldBrowser") {
    return;
  }
  if (renders.some((render) => holds(render) && held[render] === of)) {
    idleClosedAHeldBrowser = true;
  }
  phase = "none";
  if (running.delete(of)) {
    ended.add(of);
  }
};

// The browser's process ends on its own. Until the lifecycle hears of it, renders still
// join it, and their captures fail.
export const crash = () => {
  if (!running.has(generation) || crashes > 0) {
    return;
  }
  crashes += 1;
  running.delete(generation);
  ended.add(generation);
};

// The lifecycle hears that a process ended, and forgets the browser if it is still the
// current one.
export const exited = (of: Generation) => {
  if (!ended.has(of)) {
    return;
  }
  ended.delete(of);
  if (of === generation || variant === "forgetsNewBrowser") {
    phase = "none";
  }
};

// The renderer's scope closes: a launch stops, and an open browser closes.
export const close = () => {
  if (scopeClosed) {
    return;
  }
  scopeClosed = true;
  armed = 0;
  ended.clear();
  if (phase === "opening") {
    launching.clear();
    if (variant !== "neverAnswers") {
      answer(generation);
    }
  }
  if (variant !== "leavesOpen") {
    running.clear();
  }
  phase = "none";
};

// Rules

/** Renders that arrive together share one install, also when the first one leaves. */
export const installsAtMostOnce = () => installs <= 1;

/** The driver launches only an installed browser. */
export const launchesOnlyInstalled = () => launches === 0 || installed;

/** The only browser process that runs is the one renders join and the timer closes. */
export const noBrowserLeaks = () =>
  scopeClosed || [...running].every((of) => phase === "open" && of === generation);

/** An open browser that no render holds has a timer that closes it. */
export const unusedBrowserIsTimed = () =>
  phase !== "open" || users > 0 || armed === generation;

/** The idle timer never closes a browser a render holds. */
export const idleNeverClosesAHeldBrowser = () => !idleClosedAHeldBrowser;

/** A render that arrives after a launch failed gets a launch of its own. */
export const failureIsForgotten = () => !heardAnOldFailure;

/** No browser runs or opens once the renderer closed. */
export const nothingRunsAfterClose = () =>
  !scopeClosed || (running.size === 0 && launching.size === 0);

/** The browser counts exactly the renders that wait for it or hold it. */
export const usersCountHolders = () =>
  phase === "none" ||
  users ===
    renders.filter((render) => holds(render) && held[render] === generation).length;

/** A render whose caller left gives up its place, also while the browser installs. */
export const leaverHoldsNoPlace = () =>
  renders.every(
    (render) =>
      !left[render] || (step[render] !== "holding" && step[render] !== "capturing"),
  );

/** At most as many renders capture at once as there are pages. */
export const capturesBounded = () => pages >= 0 && pages <= pageLimit;

/** A page is in use exactly while a render captures in it, however renders end. */
export const pagesCountCaptures = () =>
  pages === renders.filter((render) => step[render] === "capturing").length;

/** At most the pages and the queue's places are taken, one by each render let in. */
export const queueBounded = () =>
  admitted === renders.filter(holds).length && admitted <= pageLimit + queueLimit;

/**
 * The model's observable state, which the property test compares with the real
 * lifecycle. It returns a record, not a boolean, so tla-ts doesn't check it as a rule.
 */
export const observe = () => ({
  phase: phase === "open" ? ("open" as const) : ("closed" as const),
  users: phase === "open" ? users : 0,
  installs,
  launches,
  refused,
});

export const stops = () => {
  if (
    renders.every((render) => step[render] === "done") &&
    armed === 0 &&
    launching.size === 0 &&
    ended.size === 0
  ) {
    process.exit();
  }
};
