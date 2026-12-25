/**
 * The browser's Back on a sheet, which `Sheets.ts` handles with the decisions of
 * `BackStep.ts`: while a sheet is open the history has one entry more than the router
 * knows, the step. Back leaves the step and closes a sheet, a sheet that closes by itself
 * takes its step away, and the page leaves a step that a navigation left behind as soon
 * as Back arrives on it.
 *
 * The history is a list of entries, each a page the router knows or a step on it. The
 * browser moves in a step of its own, after the page asked it to, so a sheet may open
 * or close in between. Once the browser arrived, the page looks at its sheets again two
 * frames later, which `settle` stands for.
 *
 * A choice on a page, such as a cell someone selects, replaces the address of the entry
 * the browser is on. That can be a step, since a sheet's step stays until the sheet has
 * left the screen.
 *
 * The transitions are the shipped functions, so a variant changes what the page does with
 * their answers or what it tells them.
 *
 * @covers packages/@mori-design/src/BackStep.ts#follow a0a15b12002d61a7
 * @covers packages/@mori-design/src/BackStep.ts#arrive 7a2fa341b5563f20
 * @covers packages/@mori-design/src/Sheets.ts#followBack 4f6474e7e373f83b
 * @covers packages/@mori-design/src/Sheets.ts#layer 70217b1232c14981
 * @bounds three pages, four sheets opened one after another, three presses of Back, one
 *   choice on a step
 * @omits Forward, which passes an entry that looks like the one before it, and a jump over
 *   several entries. A press of Back and a navigation while the browser moves, or in the
 *   two frames before the page looks again, which no person is quick enough for
 * @mutation noStep backClosesTheSheet an open sheet gets a step of its own
 * @mutation forgetsStep oneBackPerPage the page keeps in mind which entries lie under a
 *   step that a navigation left behind
 * @mutation staysOnStep closedSheetTakesItsStep the page leaves the step of a sheet that
 *   closed
 * @mutation routerFirst choiceStays the page hears of the browser's moves before the
 *   router, which would take the address the entry had before
 * @mutation keepsOldAddress choiceStays the page gives the router's address to the entry
 *   under a step it left
 * @module
 */
import * as BackStep from "../src/BackStep.ts";

const variant = "none" as
  | "none"
  | "noStep"
  | "forgetsStep"
  | "staysOnStep"
  | "routerFirst"
  | "keepsOldAddress";

const pageLimit = 3;
const sheetLimit = 4;
const backLimit = 3;

// The history: the router's page of each entry, and whether the entry is a step on it.
let pages: ReadonlyArray<number> = [0];
let steps: ReadonlyArray<boolean> = [false];
// Whether the address of each entry has the person's choice.
let addresses: ReadonlyArray<boolean> = [false];
let at = 0;
// How far the browser is to move, or 0 when it rests.
let moving = 0;
// The page the router shows.
let index = 0;
// Whether the router's address has the person's choice.
let address = false;
let open = false;
let step: number | null = null;
let leaving = false;
let behind: ReadonlyArray<number> = [];
// Whether the page is to look at its sheets again.
let due = false;

// Observations: how often each happened, and what the last press of Back met and did.
let sheets = 0;
let presses = 0;
let pressed = false;
let hadSheet = false;
let from = 0;
// The page the person made a choice on, or null before one.
let chosen: number | null = null;

const state = (): BackStep.State => ({ step, leaving, behind });
const remember = (next: BackStep.State) => {
  step = next.step;
  leaving = next.leaving;
  behind = variant === "forgetsStep" ? [] : next.behind;
};

// reconcile(): runs after a sheet opened or closed, and after the router settled.
const reconcile = () => {
  const [next, action] = BackStep.follow(state(), { open, index });
  if (action === "push" && variant === "noStep") {
    return;
  }
  if (action === "back" && variant === "staysOnStep") {
    remember({ ...next, leaving: false });
    return;
  }
  remember(next);
  if (action === "push") {
    pages = [...pages.slice(0, at + 1), index];
    steps = [...steps.slice(0, at + 1), true];
    addresses = [...addresses.slice(0, at + 1), addresses[at] === true];
    at += 1;
  }
  if (action === "back") {
    moving = -1;
  }
};

export const openSheet = () => {
  if (open || sheets >= sheetLimit) {
    return;
  }
  open = true;
  sheets += 1;
  pressed = false;
  reconcile();
};

export const closeSheet = () => {
  if (!open) {
    return;
  }
  open = false;
  pressed = false;
  reconcile();
};

// A choice in a sheet that leads to another page: the sheet goes with the page it was on.
export const navigate = () => {
  if (moving !== 0 || due || index + 1 >= pageLimit) {
    return;
  }
  index += 1;
  pages = [...pages.slice(0, at + 1), index];
  steps = [...steps.slice(0, at + 1), false];
  addresses = [...addresses.slice(0, at + 1), false];
  address = false;
  if (chosen === index) {
    chosen = null;
  }
  at += 1;
  open = false;
  pressed = false;
  reconcile();
};

// The router replaces its address and settles, whatever the browser is doing. On an entry
// without a step the choice is where it belongs at once.
export const choose = () => {
  if (chosen !== null || steps[at] !== true) {
    return;
  }
  chosen = index;
  address = true;
  addresses = addresses.map((had, entry) => (entry === at ? true : had));
  reconcile();
};

export const pressBack = () => {
  if (moving !== 0 || due || at === 0 || presses >= backLimit) {
    return;
  }
  presses += 1;
  pressed = true;
  hadSheet = open;
  from = index;
  moving = -1;
};

// popstate: the browser moved, and the page or the router takes it.
/** @fair */
export const arrive = () => {
  if (moving === 0) {
    return;
  }
  at += moving;
  moving = 0;
  const [next, arrival] = BackStep.arrive(state(), { open, index });
  remember(next);
  if (arrival === "navigated" || variant === "routerFirst") {
    address = addresses[at] === true;
  }
  if ((arrival === "left" || arrival === "close") && variant !== "keepsOldAddress") {
    const shown = address;
    addresses = addresses.map((had, entry) => (entry === at ? shown : had));
  }
  if (arrival === "close") {
    open = false;
    due = true;
  } else if (arrival === "left") {
    due = true;
  } else if (arrival === "pass") {
    if (at > 0) {
      moving = -1;
    }
  } else if (arrival === "navigated") {
    index = pages[at] ?? 0;
    open = false;
    reconcile();
  }
};

/** @fair */
export const settle = () => {
  if (!due) {
    return;
  }
  due = false;
  reconcile();
};

export const end = () => {
  if (moving === 0 && !due && presses >= backLimit) {
    process.exit();
  }
};

/**
 * Back on a sheet closes it and leaves the person on the page.
 */
export const backClosesTheSheet = () =>
  !(pressed && moving === 0 && hadSheet) || (index === from && !open);

/**
 * Back without a sheet leads one page back, however many sheets came and went.
 */
export const oneBackPerPage = () =>
  !(pressed && moving === 0 && !hadSheet) || index === from - 1;

/** Once a sheet closed by itself, the browser rests on the page's own entry. */
export const closedSheetTakesItsStep = () =>
  moving !== 0 || due || open || pressed || steps[at] !== true;

/** What the person chose on a page stays, in the router and in the browser's address. */
export const choiceStays = () =>
  moving !== 0 || due || chosen !== index || (address && addresses[at] === true);
