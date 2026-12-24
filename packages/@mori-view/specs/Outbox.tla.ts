/**
 * The edit, the run and the save of one Shift+Enter, in a page that loads again while they
 * are on their way.
 *
 * `Outbox` sends the three one after another, each once the one before was answered. The
 * tab keeps the job until it is through, and a page that loads begins it over under the
 * same keys. A request that left a page can reach the host after that page went, also
 * after the next page's. The host does the work of a key once and answers it the same way
 * for as long as it remembers the key.
 *
 * @covers packages/@mori-view/src/Notebook.ts#Outbox 5ccaa4d1d9204c0a
 * @covers packages/@mori-view/src/Notebook.ts#resumable 120438304cb5aef8
 * @bounds one job, two reloads
 * @omits A request the host refuses, whose job ends with a notice. A lost answer, after which `Mutations` sends the request again under its key, as `RequestKeys.tla.ts` checks. A duplicated tab, which sends the same keys. A host that restarts, whose runs end with it.
 * @mutation keepsNoJob whatWasAskedIsDone the write of a job to the tab's storage
 * @mutation dropsWhenCut whatWasAskedIsDone the look at interrupts in `work`, so a job whose page goes stays in storage
 * @mutation namesNewKeys theCellRunsOnce the keys a job keeps across pages, so the host knows its requests again
 * @mutation resumesLate theCellRunsOnce the age up to which a job goes on, before the host forgets its keys
 * @mutation savesFirst theRunComesBeforeTheSave the order of run and save, since a save can make a starting runtime read the document again
 * @module
 */
const variant = "none" as
  | "none"
  | "keepsNoJob"
  | "dropsWhenCut"
  | "namesNewKeys"
  | "resumesLate"
  | "savesFirst";

type Kind = "edit" | "run" | "save";
/** A request, by the page whose key it has. */
interface Request {
  readonly kind: Kind;
  readonly key: number;
}

// The page: how many loaded before it, the request its job is at, and whether that one
// went out and was answered.
let page = 0;
let next: Kind | null = null;
let isOut = false;
let isAnswered = false;
/** Whether the tab's storage has the job, and since when. */
let isStored = false;
let age: "young" | "late" | "forgotten" = "young";

let asked = false;
let onTheirWay: ReadonlyArray<Request> = [];

// The host.
let known: ReadonlyArray<Request> = [];
let runs = 0;
let isEdited = false;
let isSaved = false;

// For the rules: whether a page found the job too old to go on, and the order of work.
let tooLate = false;
let savedEarly = false;

const keyOf = () => (variant === "namesNewKeys" ? page : 0);
const same = (left: Request, right: Request) =>
  left.kind === right.kind && left.key === right.key;

// finish
export const submits = () => {
  if (asked) {
    return;
  }
  asked = true;
  isStored = variant !== "keepsNoJob";
  next = "edit";
};

export const sends = () => {
  if (next === null || isOut) {
    return;
  }
  isOut = true;
  const request: Request = { kind: next, key: keyOf() };
  if (!onTheirWay.some((other) => same(other, request))) {
    onTheirWay = [...onTheirWay, request];
  }
};

// The host does the work of a new key, and answers the page that waits for it.
export const arrives = (first: boolean) => {
  const request = first ? onTheirWay[0] : onTheirWay[1];
  if (request === undefined) {
    return;
  }
  onTheirWay = onTheirWay.filter((other) => !same(other, request));
  if (!known.some((other) => same(other, request))) {
    known = [...known, request];
    if (request.kind === "edit") {
      isEdited = true;
    } else if (request.kind === "run") {
      runs += 1;
    } else {
      savedEarly ||= runs === 0;
      isSaved = true;
    }
  }
  if (isOut && next === request.kind) {
    isAnswered = true;
  }
};

const after = (kind: Kind): Kind | null => {
  const order: ReadonlyArray<Kind> =
    variant === "savesFirst" ? ["edit", "save", "run"] : ["edit", "run", "save"];
  return order[order.indexOf(kind) + 1] ?? null;
};

export const goesOn = () => {
  if (next === null || !isAnswered) {
    return;
  }
  next = after(next);
  isOut = false;
  isAnswered = false;
  if (next === null) {
    isStored = false;
  }
};

// The page goes, and the next one begins what the tab kept.
export const loadsAgain = () => {
  if (page >= 2) {
    return;
  }
  page += 1;
  isOut = false;
  isAnswered = false;
  next = null;
  if (variant === "dropsWhenCut") {
    isStored = false;
  }
  if (isStored && (age === "young" || variant === "resumesLate")) {
    next = "edit";
  } else if (isStored) {
    tooLate = true;
    isStored = false;
  }
};

/**
 * Time passes while the page is away or idle. A page gives a request up after a minute,
 * so one that works on a job is through with it before the host forgets a key.
 */
export const waits = () => {
  if (!asked || next !== null || onTheirWay.length > 0 || age === "forgotten") {
    return;
  }
  age = age === "young" ? "late" : "forgotten";
  if (age === "forgotten") {
    known = [];
  }
};

// The page is away: nothing works on the job, and the tab still has it.
export const leaves = () => {
  if (next !== null && page < 2) {
    next = null;
    isOut = false;
    isAnswered = false;
    if (variant === "dropsWhenCut") {
      isStored = false;
    }
  }
};

export const rests = () => {
  if (asked && next === null && !isStored && onTheirWay.length === 0) {
    process.exit();
  }
};

// Rules

/** What someone asked for is done once no page and no storage has it any more. */
export const whatWasAskedIsDone = () =>
  !asked ||
  tooLate ||
  next !== null ||
  isStored ||
  onTheirWay.length > 0 ||
  (isEdited && runs > 0 && isSaved);

/** However often the page loads, the cell runs once. */
export const theCellRunsOnce = () => runs <= 1;

/** The host admits the run before it saves the document. */
export const theRunComesBeforeTheSave = () => !savedEarly;
