/**
 * Unsent code of tabs that open, load again, close and crash, and how one of the others
 * gets it.
 *
 * `DraftTabs` keeps a tab's drafts in the session storage, which ends with the tab, and in
 * a record that every tab can read. A page holds a lock while it is open. To look for the
 * drafts of closed tabs it waits for its turn, goes through the other records, and takes
 * over those whose lock is free. Another page can act between two records. A crash can
 * come between the two writes that take a record over, and nothing else can.
 *
 * Both tabs that type do so in one cell of the same document, `here`. A page can also look
 * for the drafts of a document that nobody typed into.
 *
 * @covers apps/@mori-web/src/views/notebook/DraftTabs.ts#DraftTabs 439bac21a2e74dc7
 * @covers apps/@mori-web/src/views/notebook/DraftTabs.ts#split 2cfe58c70c4e53e9
 * @covers apps/@mori-web/src/views/notebook/Drafts.ts#Drafts 0a55ba73f8744afb
 * @bounds three tabs, two of which type one text each, one reload, a page looks at most twice
 * @omits The thirty days after which a record goes, a duplicated tab, which gets an id of its own, and a browser without locks or with a full storage, which asks before the tab closes: `DraftTabs.test.ts` covers them. What happens to a draft in its own tab, which `Drafts.tla.ts` covers.
 * @omits A page that crashes between its two writes and loads again, which offers the code beside the next tab that looks.
 * @mutation takesFromOpenTabs openTabsKeepTheirCode the lock a page holds while it is open, so no other tab offers its code
 * @mutation emptiesTheirsFirst typedCodeIsKept the order of the two writes, so a crash between them leaves the code in both records
 * @mutation leavesTheirs codeIsOfferedOnce the removal from the closed tab's record, so only one tab offers the code
 * @mutation takesCopies codeIsOfferedOnce the look at the code in `known`, so a crash between the two writes leaves one offer
 * @mutation looksTogether everyLookFindsWhatIsLeft the turns, so a page never takes a closed tab for an open one while another page reads its record
 * @mutation settlesInMemory settledCodeStaysGone the write in `settle`, so code someone dealt with is not offered again
 * @mutation forgetsOffers typedCodeIsKept the offers a page reads back from its record as it loads again
 * @mutation claimsTooEarly typedCodeIsKept the wait for the lock in `keep`, so the page asks before it closes while nothing of it would last
 * @finding looksDuringReload openTabsKeepTheirCode a tab lets go of its lock for the moment it loads again. A tab that opens the same document in that moment offers the code as well. Both have it, and nothing is lost.
 * @module
 */
const variant = "none" as
  | "none"
  | "takesFromOpenTabs"
  | "emptiesTheirsFirst"
  | "leavesTheirs"
  | "takesCopies"
  | "looksTogether"
  | "settlesInMemory"
  | "forgetsOffers"
  | "claimsTooEarly"
  | "looksDuringReload";

type Tab = "a" | "b" | "c";
/** The text a tab types, by the tab's name. */
type Code = "a" | "b";
type Codes = ReadonlyArray<Code>;

const tabs: ReadonlyArray<Tab> = ["a", "b", "c"];
const codes: Codes = ["a", "b"];

/** The drafts a tab has and the offers it makes. */
interface Has {
  readonly drafts: Codes;
  readonly offers: Codes;
}
const nothing: Has = { drafts: [], offers: [] };

/** A tab may load long after the others did, so each starts out loading. */
const at = new Map<Tab, "loading" | "open" | "closed">([
  ["a", "loading"],
  ["b", "loading"],
  ["c", "loading"],
]);
/** What each page has in memory. The session storage has the same drafts. */
const pages = new Map<Tab, Has>([
  ["a", nothing],
  ["b", nothing],
  ["c", nothing],
]);
const records = new Map<Tab, Has>([
  ["a", nothing],
  ["b", nothing],
  ["c", nothing],
]);

/** A page's look through the records: those left, and the one whose lock it has. */
interface Look {
  readonly here: boolean;
  readonly left: ReadonlyArray<Tab>;
  readonly holds: Tab | null;
}
const looks = new Map<Tab, Look | null>([
  ["a", null],
  ["b", null],
  ["c", null],
]);

let looked = 0;
let reloads = 0;
let typed: Codes = [];

// For the rules: the code nobody dealt with yet, the code someone dealt with while no
// other copy was left, and whether a page passed over a closed tab's code.
let wanted: Codes = [];
let gone: Codes = [];
let missed = false;

const has = (from: ReadonlyMap<Tab, Has>, tab: Tab): Has => from.get(tab) ?? nothing;
const lives = (tab: Tab) => at.get(tab) === "loading" || at.get(tab) === "open";
const isEmpty = ({ drafts, offers }: Has) => drafts.length === 0 && offers.length === 0;
const holder = (tab: Tab) => tabs.find((other) => looks.get(other)?.holds === tab);

/** Whether a page runs its two writes, which nothing but a crash comes between. */
const isBusy = (tab: Tab) => (looks.get(tab)?.holds ?? null) !== null;

const write = (tab: Tab) => {
  records.set(tab, has(pages, tab));
};

// claim: the page waits for its lock, which a page that reads the record holds too.
export const claims = (tab: Tab) => {
  if (at.get(tab) !== "loading" || holder(tab) !== undefined) {
    return;
  }
  at.set(tab, "open");
  pages.set(tab, {
    drafts: has(pages, tab).drafts,
    offers: variant === "forgetsOffers" ? [] : has(records, tab).offers,
  });
  write(tab);
};

// KeptDraft, then keep.
export const types = (tab: "a" | "b") => {
  if (!lives(tab) || isBusy(tab) || typed.includes(tab)) {
    return;
  }
  typed = codes.filter((code) => code === tab || typed.includes(code));
  wanted = codes.filter((code) => code === tab || wanted.includes(code));
  const { drafts, offers } = has(pages, tab);
  pages.set(tab, { drafts: [...drafts, tab], offers });
  if (at.get(tab) === "open") {
    write(tab);
  }
};

/** Whether `code` is anywhere but in `tab`. */
const elsewhere = (tab: Tab, code: Code) =>
  tabs.some(
    (other) =>
      other !== tab &&
      [has(records, other), ...(lives(other) ? [has(pages, other)] : [])].some(
        ({ drafts, offers }) => drafts.includes(code) || offers.includes(code),
      ),
  );

/** Someone dealt with `done` in `tab`, which has `left` now. */
const settle = (tab: Tab, done: Codes, left: Has) => {
  gone = codes.filter(
    (code) => gone.includes(code) || (done.includes(code) && !elsewhere(tab, code)),
  );
  wanted = wanted.filter((code) => !done.includes(code));
  pages.set(tab, left);
};

// DroppedDrafts: the host has the drafts, or someone discarded them.
export const settlesDrafts = (tab: Tab) => {
  const { drafts, offers } = has(pages, tab);
  if (at.get(tab) !== "open" || isBusy(tab) || drafts.length === 0) {
    return;
  }
  settle(tab, drafts, { drafts: [], offers });
  write(tab);
};

// DiscardedOffer.
export const discards = (tab: Tab) => {
  const { drafts, offers } = has(pages, tab);
  if (at.get(tab) !== "open" || isBusy(tab) || offers.length === 0) {
    return;
  }
  settle(tab, offers, { drafts, offers: [] });
  if (variant !== "settlesInMemory") {
    write(tab);
  }
};

// RestoredOffer: the code goes back into its cell when nothing was typed there.
export const restores = (tab: Tab) => {
  const { drafts, offers } = has(pages, tab);
  const [first, ...rest] = offers;
  if (
    at.get(tab) !== "open" ||
    isBusy(tab) ||
    first === undefined ||
    drafts.length > 0
  ) {
    return;
  }
  pages.set(tab, { drafts: [first], offers: rest });
  write(tab);
};

// The first part of takeAll: the page gets its turn.
export const looksFor = (tab: Tab, here: boolean) => {
  const waits = tabs.some((other) => looks.get(other) !== null);
  if (
    at.get(tab) !== "open" ||
    looks.get(tab) !== null ||
    looked >= 2 ||
    (waits && variant !== "looksTogether")
  ) {
    return;
  }
  const left = tabs.filter((other) => other !== tab && !isEmpty(has(records, other)));
  if (left.length > 0) {
    looked += 1;
    looks.set(tab, { here, left, holds: null });
  }
};

/** Goes on with a look, which ends the page's turn when no record is left. */
const goOn = (tab: Tab, look: Look) =>
  looks.set(tab, look.left.length === 0 && look.holds === null ? null : look);

/** The offers that taking over `from` adds. */
const found = (tab: Tab, from: Tab): Codes => {
  const { drafts, offers } = has(records, from);
  const mine = has(pages, tab);
  return [...drafts, ...offers].filter(
    (code) =>
      variant === "takesCopies" ||
      !(mine.drafts.includes(code) || mine.offers.includes(code)),
  );
};

const takeOver = (tab: Tab, from: Tab) => {
  const { drafts, offers } = has(pages, tab);
  pages.set(tab, { drafts, offers: [...offers, ...found(tab, from)] });
  write(tab);
};
const empty = (from: Tab) => {
  if (variant !== "leavesTheirs") {
    records.set(from, nothing);
  }
};

// takeOver up to its first write, if the next record's lock is free.
export const reads = (tab: Tab) => {
  const look = looks.get(tab) ?? null;
  const from = look?.left[0];
  if (look === null || look.holds !== null || from === undefined) {
    return;
  }
  const left = look.left.slice(1);
  const isHeld =
    holder(from) !== undefined ||
    (at.get(from) === "open" && variant !== "takesFromOpenTabs") ||
    (at.get(from) === "loading" && variant !== "looksDuringReload");
  if (isHeld) {
    missed ||= look.here && at.get(from) === "closed" && !isEmpty(has(records, from));
    goOn(tab, { ...look, left });
    return;
  }
  goOn(tab, { ...look, left, holds: from });
  if (!look.here) {
    return;
  }
  if (variant === "emptiesTheirsFirst") {
    // What the closed tab had is only in this page's memory now.
    const { drafts, offers } = has(pages, tab);
    pages.set(tab, { drafts, offers: [...offers, ...found(tab, from)] });
    empty(from);
  } else {
    takeOver(tab, from);
  }
};

// The second write of takeOver, which lets go of the lock.
export const empties = (tab: Tab) => {
  const look = looks.get(tab) ?? null;
  if (look === null || look.holds === null) {
    return;
  }
  if (look.here) {
    if (variant === "emptiesTheirsFirst") {
      write(tab);
    } else {
      empty(look.holds);
    }
  }
  goOn(tab, { ...look, holds: null });
};

export const loadsAgain = (tab: Tab) => {
  if (at.get(tab) !== "open" || isBusy(tab) || reloads >= 1) {
    return;
  }
  reloads += 1;
  at.set(tab, "loading");
  looks.set(tab, null);
  pages.set(tab, { drafts: has(pages, tab).drafts, offers: [] });
};

// The tab closes, or its page crashes and nobody loads it again.
export const closes = (tab: Tab) => {
  if (!lives(tab)) {
    return;
  }
  if (at.get(tab) === "loading" && variant !== "claimsTooEarly") {
    // The browser asked, and someone let the drafts go that only this page has.
    const { drafts } = has(pages, tab);
    wanted = wanted.filter(
      (code) => !drafts.includes(code) || has(records, tab).drafts.includes(code),
    );
  }
  at.set(tab, "closed");
  looks.set(tab, null);
  pages.set(tab, nothing);
};

export const rests = () => {
  if (tabs.every((tab) => looks.get(tab) === null)) {
    process.exit();
  }
};

// Rules

const everywhere = (): ReadonlyArray<Has> => [
  ...tabs.flatMap((tab) =>
    lives(tab) ? [{ drafts: has(pages, tab).drafts, offers: [] }] : [],
  ),
  ...tabs.map((tab) => has(records, tab)),
];

/**
 * Typed code is where a crash does not reach it, until someone dealt with it or let it go
 * with a page that asked.
 */
export const typedCodeIsKept = () =>
  wanted.every((code) =>
    everywhere().some(
      ({ drafts, offers }) => drafts.includes(code) || offers.includes(code),
    ),
  );

/** No tab offers code that is a draft in another open one. */
export const openTabsKeepTheirCode = () =>
  tabs.every((tab) =>
    has(pages, tab).offers.every(
      (code) =>
        !tabs.some((other) => other !== tab && has(pages, other).drafts.includes(code)),
    ),
  );

/** All open tabs together offer a closed tab's code once. */
export const codeIsOfferedOnce = () =>
  codes.every(
    (code) =>
      tabs.flatMap((tab) => has(pages, tab).offers.filter((each) => each === code))
        .length <= 1,
  );

/** Code someone sent or discarded is not offered again. */
export const settledCodeStaysGone = () =>
  tabs.every((tab) => has(pages, tab).offers.every((code) => !gone.includes(code)));

/** A page that looks for a document's drafts finds those of every closed tab. */
export const everyLookFindsWhatIsLeft = () => !missed;
