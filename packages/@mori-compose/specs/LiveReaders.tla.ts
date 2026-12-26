/**
 * The cells that read a live value of a composite, which run again once a client commits
 * another value, in `Coordinator.ts`.
 *
 * Only the analysis of the document says which cells those are. An engine can take long
 * over it, fail it, or never finish it, and an edit can replace the document meanwhile. The
 * notebook then declines a run for the document before the edit, also when a second edit
 * brought the same content back, since it compares versions.
 *
 * A reader in another engine reads what the cell of the value exported as the run began. A
 * commit between the two changes the value and exports nothing, so the reader takes the
 * export of the earlier value, shows outdated, and runs again.
 *
 * The notebook takes one command at a time, so what a commit waits for holds up the stop
 * after it. Everything else the coordinator does here is fair, and so is an analysis,
 * unless the engine hangs.
 *
 * @covers packages/@mori-compose/src/Coordinator.ts#make.rerun 5b88d540e8d2e53e
 * @covers packages/@mori-compose/src/Coordinator.ts#make.backend 936f4f4934710f97
 * @covers packages/@mori-compose/src/Coordinator.ts#newestCapture e0d431cf4fbee27f
 * @bounds two commits, two edits of which the second undoes the first, one engine that hangs from any step on, an edited document whose analysis fails from any step on, one stop
 * @omits which cells read the value, because a run of all of them stands for each
 * @omits a commit the engine refuses, which changes nothing
 * @mutation commitWaits stopAnswers a commit answers before the analysis does
 * @mutation asksOnce readersCatchUp a run the notebook declined for an edit is asked for again
 * @mutation comparesContent readersCatchUp a declined run is noticed by the version of the document
 * @mutation forgetsFailed readersCatchUp an analysis that succeeds after a failed one asks for the run
 * @mutation asksTwice oneLooksAtATime a commit finds the fiber that already looks for the readers
 * @mutation onlyNewest commitFailsNoReader a reader finds the export of an earlier value
 * @module
 */
const variant = "none" as
  | "none"
  | "commitWaits"
  | "asksOnce"
  | "comparesContent"
  | "forgetsFailed"
  | "asksTwice"
  | "onlyNewest";

// Whether the engine never finishes an analysis, and whether it fails that of the edited
// document.
let hangs = false;
let fails = false;

// The version of the notebook's document, the committed value, and the value the readers
// last ran with. The second edit undoes the first, so versions 0 and 2 have one content.
let document = 0;
let value = 0;
let shown = 0;
// Whether a run of the readers is queued, which reads the value as it begins.
let queued = false;
// The value the run under way exported, which its readers in other engines wait for.
let exported: number | "none" = "none";
let readerFailed = false;

// Runtime.changed, and the fibers that look for readers, with the document each asked for.
let changed = false;
let looking = 0;
let asked = 0;
let step: "none" | "analyzing" | "analyzed" | "asking" = "none";
// The latest document the notebook itself had analyzed, whose success looks for readers.
let analyzed = 0;

// The command that holds control.
let control: "free" | "commit" = "free";
let stopping: "none" | "asked" | "answered" = "none";

const contentOf = (version: number) => version % 2;
const failed = (of: number) => fails && contentOf(of) === 1;
/** Whether an edit came since the fiber took the document it asks for. */
const replaced = () =>
  variant === "comparesContent"
    ? contentOf(asked) !== contentOf(document)
    : asked !== document;

export const engineHangs = () => {
  if (!hangs) {
    hangs = true;
  }
};

export const firstEditFails = () => {
  if (!fails) {
    fails = true;
  }
};

/** rerun: starts to look for the readers unless a fiber does already. */
const look = () => {
  if (!changed || stopping === "answered") {
    return;
  }
  if (looking > 0 && variant !== "asksTwice") {
    return;
  }
  looking += 1;
  asked = document;
  step = "analyzing";
};

// commitBinding(): the engine took the value.
export const commits = () => {
  if (value === 2 || control !== "free" || stopping !== "none") {
    return;
  }
  value += 1;
  changed = true;
  look();
  if (variant === "commitWaits") {
    control = "commit";
  }
};

export const edits = () => {
  if (document === 2) {
    return;
  }
  document += 1;
};

/** analyze(): the notebook has each document analyzed, and a success looks. @fair */
export const notebookAnalyzes = () => {
  if (hangs || analyzed === document) {
    return;
  }
  analyzed = document;
  if (!failed(document) && variant !== "forgetsFailed") {
    look();
  }
};

/** analyzer.latest(): the analysis the fiber waits for. @fair */
export const answers = () => {
  if (step !== "analyzing" || hangs) {
    return;
  }
  step = "analyzed";
};

const stopsLooking = () => {
  looking = 0;
  step = "none";
  if (control === "commit") {
    control = "free";
  }
};

/** rerun: finds the readers, or looks again when an edit came first. @fair */
export const finds = () => {
  if (step !== "analyzed") {
    return;
  }
  if (replaced()) {
    asked = document;
    step = "analyzing";
    return;
  }
  if (failed(asked)) {
    stopsLooking();
    return;
  }
  changed = false;
  step = "asking";
};

/** schedule(): the notebook takes the run for the version it holds, or declines it. @fair */
export const asks = () => {
  if (step !== "asking") {
    return;
  }
  queued ||= asked === document;
  if (replaced() && variant !== "asksOnce") {
    changed = true;
  }
  if (changed) {
    asked = document;
    step = "analyzing";
    return;
  }
  stopsLooking();
};

/** The notebook begins the run, whose first segment exports the value there is. @fair */
export const runs = () => {
  if (!queued || exported !== "none") {
    return;
  }
  queued = false;
  exported = value;
};

/** evaluate: the readers' segment stages the newest export of the value. @fair */
export const reads = () => {
  if (exported === "none") {
    return;
  }
  const staged = exported === value || variant !== "onlyNewest" ? exported : "none";
  readerFailed = readerFailed || staged === "none";
  shown = staged === "none" ? shown : staged;
  exported = "none";
};

export const stop = () => {
  if (stopping === "none") {
    stopping = "asked";
  }
};

/** The stop takes control, which ends the runtime and what its fibers do. @fair */
export const stopTakesControl = () => {
  if (stopping !== "asked" || control !== "free") {
    return;
  }
  stopping = "answered";
  stopsLooking();
  queued = false;
  exported = "none";
};

// Rules

const caughtUp = () =>
  shown === value || stopping !== "none" || hangs || failed(document);

/** @leadsTo caughtUp */
export const readersCatchUp = () => shown !== value;

const answered = () => stopping === "answered";

/** @leadsTo answered */
export const stopAnswers = () => stopping === "asked";

/** A commit that lands during a run fails none of its cells. */
export const commitFailsNoReader = () => !readerFailed;

/** One fiber at a time looks for readers, so no commit asks for a run of its own. */
export const oneLooksAtATime = () => looking <= 1;

export const settles = () => {
  if (
    stopping === "answered" ||
    hangs ||
    (looking === 0 && !queued && exported === "none" && analyzed === document)
  ) {
    process.exit();
  }
};
