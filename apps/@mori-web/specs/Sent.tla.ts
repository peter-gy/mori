/**
 * Shift+Enter on a cell, and everything that can come between that and the host having the
 * code, its run and the save: the page goes and loads again, an answer is lost, someone
 * else changes the cell, and the person changes their mind.
 *
 * `Sent` keeps the work in the tab in the same task as the key press. The code goes out
 * first, and the run and the save follow once the host took it. A page that loads sends
 * what was out once more under the same key. The host does the work of a key once and
 * answers it the same way for as long as it remembers the key. A request that left a page
 * can arrive after that page went. The provider that holds the work can also start again in
 * the same page, and goes on as after a load. While code is on its way its cell is locked.
 *
 * The run and the save are one request here, since `Settle` sends one after the other.
 * An identical request whose answer was lost gives its key to the next one, as
 * `RequestKeys.tla.ts` checks, and the tab keeps which key that was.
 *
 * @covers apps/@mori-web/src/views/notebook/Sent.ts 9a131d92062d14df
 * @covers packages/@mori-view/src/Notebook.ts#Keys 096cc72d50f26bd1
 * @covers packages/@mori-view/src/Notebook.ts#Settle f6f4e5d98900b0f9
 * @covers apps/@mori-web/src/views/notebook/NotebookView.ts#NotebookViewUpdate.run 6af985bb458d8df8
 * @bounds two texts typed, two presses, one load of the page, one more start of the provider in a page and one mishap, which is a lost answer, an edit by a peer or a stop of the runtime, or two of these with `--full`
 * @omits A press whose page goes in the same task, which the browser does not allow. A browser that refuses to keep the work, whose page asks before it goes. Values of controls, whose order `ValueWrites.tla.ts` checks and whose reload is that of code: `Sent.test.ts` covers it. A duplicated tab, which sends the same keys.
 * @mutation keepsLater whatWasAskedIsDone the write to the tab's storage in the task of the press
 * @mutation leavesUnlocked discardedCodeNeverLands the lock of a cell whose code goes out again, so nobody discards what still lands
 * @mutation namesNewKeys eachPressRunsOnce the keys the work keeps across pages, so the host knows its requests again
 * @mutation ignoresDoubt eachPressRunsOnce the key a request really went out under, which an identical one in doubt can give it
 * @mutation resumesLate eachPressRunsOnce the age up to which a run goes on, before the host forgets its key
 * @mutation resumesSilently whatWasAskedIsDone the notice when the work of an earlier page fails
 * @mutation forgetsTheStop aStoppedRunStaysOut the stop of the runtime, after which a page that loads runs nothing that waits
 * @mutation startsFromLoad whatWasAskedIsDone the read of what the tab keeps as the provider starts, so one that starts a second time in a page has what was done since the page loaded
 * @module
 */
const variant = "none" as
  | "none"
  | "keepsLater"
  | "leavesUnlocked"
  | "namesNewKeys"
  | "ignoresDoubt"
  | "resumesLate"
  | "resumesSilently"
  | "forgetsTheStop"
  | "startsFromLoad";

const tier = "quick" as "quick" | "full";
const mishaps = tier === "full" ? 2 : 1;

type Text = "mine" | "more";
const texts: ReadonlyArray<Text> = ["mine", "more"];
type Code = "start" | "theirs" | Text;

/** The work of one press: its code on the way, or the run and the save after it. */
interface Work {
  readonly stage: "write" | "follow";
  readonly code: Text;
  /** The code it replaces, which its etag names. */
  readonly base: Code;
  /** The key the page names, and the one its request goes out under. */
  readonly key: number;
  readonly sent: number;
  readonly runs: boolean;
}

/** A request on its way, from the `page`th page. */
interface Request extends Work {
  readonly page: number;
}

let isOpen = true;
let page = 0;
let presses = 0;
let keys = 0;
let draft: Text | null = null;
/** The work of the page, and the copy in the tab's storage. */
let work: Work | null = null;
let stored: Work | null = null;
/** What the tab kept as the page loaded, which only `startsFromLoad` reads. */
let found: Work | null = null;
let hasStartedAgain = false;
/** What the host said to the work that is out. */
let answer: "none" | "ok" | "refused" = "none";
let onTheirWay: ReadonlyArray<Request> = [];
/** A run whose answer was lost, whose key goes to the next one like it. */
let doubt: { readonly code: Text; readonly sent: number } | null = null;
let age: "young" | "late" | "forgotten" = "young";

// The host.
let held: Code = "start";
let known: ReadonlyArray<{
  readonly stage: "write" | "follow";
  readonly sent: number;
  readonly ok: boolean;
}> = [];
let saved: Code = "start";
let runs = 0;

// What else happens, each once at most.
let hasLost = false;
let peer = false;
let hasStopped = false;
/** The page in which someone stopped the runtime since the last press, or -1. */
let stop = -1;

// For the rules: how many runs were asked for, how many had happened before the last
// press and what it was to run, whether the person was told that the last
// press did not go through, what they discarded, and what went wrong.
let asked = 0;
let earlier = 0;
let last: Code = "start";
let told = true;
let discarded: ReadonlyArray<Text> = [];
let landedAnyway = false;
let ranAfterStop = false;

const isLocked = () =>
  work !== null && !(variant === "leavesUnlocked" && page > 0 && answer === "none");

/** Whether one more mishap may happen. */
const isSpared = () => Number(hasLost) + Number(peer) + Number(hasStopped) >= mishaps;

const keep = (next: Work | null) => {
  work = next;
  answer = "none";
  if (variant !== "keepsLater" || next === null) {
    stored = next;
  }
};

/** Keeps the work and sends its request, in one task. */
const send = (next: Work) => {
  keep(next);
  onTheirWay = [
    ...onTheirWay.filter(
      ({ stage, sent }) => stage !== next.stage || sent !== next.sent,
    ),
    { ...next, page },
  ];
};

// UpdatedDraft. A text typed a second time is new to the person, but not to the host.
export const types = (text: Text) => {
  if (!isOpen || isLocked() || draft === text || held === text) {
    return;
  }
  draft = text;
  discarded = discarded.filter((each) => each !== text);
};

// PressedDiscardShortcut
export const discards = () => {
  if (!isOpen || isLocked() || draft === null) {
    return;
  }
  discarded = texts.filter((each) => each === draft || discarded.includes(each));
  draft = null;
};

// run in NotebookView, then SentCode.
export const pressesRun = () => {
  if (!isOpen || work !== null || draft === null || presses >= 2) {
    return;
  }
  presses += 1;
  stop = -1;
  keys += 1;
  asked += 1;
  earlier = runs;
  last = draft;
  told = false;
  send({
    stage: "write",
    code: draft,
    base: held,
    key: keys,
    sent: keys,
    runs: true,
  });
};

// run in NotebookView without a draft, then AskedRun.
export const runsAgain = () => {
  if (
    !isOpen ||
    work !== null ||
    draft !== null ||
    presses >= 2 ||
    (held !== "mine" && held !== "more")
  ) {
    return;
  }
  presses += 1;
  stop = -1;
  keys += 1;
  told = false;
  // Nobody knows whether the run before this one happened, so the two are one.
  const same = doubt !== null && doubt.code === held;
  asked += same ? 0 : 1;
  earlier = same ? earlier : runs;
  last = held;
  send({
    stage: "follow",
    code: held,
    base: held,
    key: keys,
    sent: doubt !== null && same ? doubt.sent : keys,
    runs: true,
  });
};

// The host does the work of a new key, and answers the page that waits for it.
export const arrives = (first: boolean) => {
  const request = first ? onTheirWay[0] : onTheirWay[1];
  if (request === undefined) {
    return;
  }
  const { stage, sent, code, base } = request;
  onTheirWay = onTheirWay.filter((each) => each !== request);
  if (variant === "keepsLater" && isOpen) {
    stored = work;
  }
  const before = known.find((each) => each.stage === stage && each.sent === sent);
  const ok = before === undefined ? held === base || held === code : before.ok;
  if (before === undefined) {
    known = [...known, { stage, sent, ok }];
    if (ok && stage === "write") {
      landedAnyway ||= discarded.includes(code);
      held = code;
    }
    if (ok && stage === "follow") {
      if (request.runs) {
        runs += 1;
        ranAfterStop ||= stop >= 0 && request.page > stop;
      }
      saved = code;
    }
  }
  if (isOpen && work?.stage === stage && work.sent === sent) {
    answer = ok ? "ok" : "refused";
  }
};

// SucceededWrite, FailedChange and Settled.
export const responds = () => {
  if (!isOpen || work === null || answer === "none") {
    return;
  }
  const { stage, code, runs: isRun } = work;
  if (answer === "refused") {
    told ||= variant !== "resumesSilently" || page === 0;
    keep(null);
  } else if (stage === "write") {
    draft = null;
    keys += 1;
    send({ stage: "follow", code, base: code, key: keys, sent: keys, runs: isRun });
  } else {
    doubt = null;
    keep(null);
  }
};

// The client gave up on an answer, and the page says that nobody knows.
export const loses = () => {
  if (!isOpen || work === null || answer !== "ok" || hasLost || isSpared()) {
    return;
  }
  hasLost = true;
  told = true;
  if (work.stage === "follow" && work.runs) {
    doubt = { code: work.code, sent: work.sent };
  }
  keep(null);
};

export const goes = () => {
  if (!isOpen || page >= 1) {
    return;
  }
  isOpen = false;
  answer = "none";
  work = null;
  doubt = null;
  age = "young";
};

/** While the page is away. A page gives a request up long before the host forgets it. */
export const waits = () => {
  if (isOpen || onTheirWay.length > 0 || age === "forgotten") {
    return;
  }
  age = age === "young" ? "late" : "forgotten";
  if (age === "forgotten") {
    known = [];
  }
};

// stored in Sent.ts, and the page's init.
export const loads = () => {
  if (isOpen) {
    return;
  }
  isOpen = true;
  page += 1;
  if (variant === "startsFromLoad") {
    found = stored;
  }
  if (stored === null) {
    return;
  }
  if (age !== "young" && variant !== "resumesLate") {
    // Code stays a draft, and the page says that it did not finish a run.
    told = true;
    keep(null);
    return;
  }
  if (variant === "namesNewKeys") {
    keys += 1;
    send({ ...stored, key: keys, sent: keys });
  } else {
    send(variant === "ignoresDoubt" ? { ...stored, sent: stored.key } : stored);
  }
};

// The app takes the documents away and mounts them again in the same page.
export const startsAgain = () => {
  if (!isOpen || hasStartedAgain) {
    return;
  }
  hasStartedAgain = true;
  const next = variant === "startsFromLoad" ? found : stored;
  if (next === null) {
    work = null;
    answer = "none";
  } else {
    send(next);
  }
};

export const peerEdits = () => {
  if (!peer && presses > 0 && !isSpared()) {
    peer = true;
    held = "theirs";
  }
};

// StoppedRuntime
export const stops = () => {
  if (!isOpen || work === null || hasStopped || isSpared()) {
    return;
  }
  hasStopped = true;
  stop = page;
  if (variant !== "forgetsTheStop") {
    work = { ...work, runs: false };
    stored = work;
  }
};

export const rests = () => {
  if (isOpen && work === null && onTheirWay.length === 0) {
    process.exit();
  }
};

// Rules

/** What someone asked for is done once the page has nothing on its way, or they know. */
export const whatWasAskedIsDone = () =>
  !isOpen || work !== null || told || (saved === last && (runs > earlier || stop >= 0));

/** Code someone discarded never gets into the cell, and so never runs. */
export const discardedCodeNeverLands = () => !landedAnyway;

/** However often the page loads, a press runs its cell once. */
export const eachPressRunsOnce = () => runs <= asked;

/** What had not run when someone stopped the runtime does not run from a later page. */
export const aStoppedRunStaysOut = () => !ranAfterStop;
