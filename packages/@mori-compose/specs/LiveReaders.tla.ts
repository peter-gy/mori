/**
 * The cells that read a live value of a composite, which run again once a client commits
 * another value, in `Coordinator.ts`.
 *
 * Only the analysis of the document says which cells those are. An engine can take long
 * over it, fail it, or never finish it, and an edit can replace the document meanwhile. The
 * notebook then declines a run for the document before the edit, also when a second edit
 * brought the same content back, since it compares versions.
 *
 * A run reads the value for its cells of other engines before they begin. A commit after
 * that changes the value, so the reader gets the earlier one, shows outdated, and runs
 * again.
 *
 * The notebook takes one command at a time, so what a commit waits for holds up the stop
 * after it. Everything else the coordinator does here is fair, and so is an analysis,
 * unless the engine hangs.
 *
 * @covers packages/@mori-compose/src/Coordinator.ts#make.rerun 7383371bc4a791fe
 * @covers packages/@mori-compose/src/Coordinator.ts#make.backend 10daeea9c8e77ccc
 * @covers packages/@mori-compose/src/Coordinator.ts#newest 43c2ecab13ae4ac3
 * @bounds two commits, two edits of which the second undoes the first, one engine that hangs from any step on, an edited document whose analysis fails from any step on, one stop
 * @omits which cells read the value, because a run of all of them stands for each
 * @omits a commit the engine refuses, which changes nothing
 * @mutation commitWaits stopAnswers a commit answers before the analysis does
 * @mutation asksOnce readersCatchUp a run the notebook declined for an edit is asked for again
 * @mutation comparesContent readersCatchUp a declined run is noticed by the version of the document
 * @mutation forgetsFailed readersCatchUp an analysis that succeeds after a failed one asks for the run
 * @mutation asksTwice oneLooksAtATime a commit finds the fiber that already looks for the readers
 * @mutation losesRequests commitsFindTheirRun the requests of a declined run are asked for again with it
 * @mutation onlyNewest commitFailsNoReader a reader finds the value that its run read before a commit
 * @module
 */
const variant = "none" as
  | "none"
  | "commitWaits"
  | "asksOnce"
  | "comparesContent"
  | "forgetsFailed"
  | "asksTwice"
  | "losesRequests"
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
// The value that the run under way read, for its cells in other engines.
let taken: number | "none" = "none";
let readerFailed = false;

// Runtime.changed, and the fibers that look for readers, with the document each asked for.
let changed = false;
let looking = 0;
let asked = 0;
// Runtime.requests: the commits, by their value, whose run is still to be asked for, those
// the fiber asks for now, and those a run was published for.
let requests: ReadonlyArray<number> = [];
let asking: ReadonlyArray<number> = [];
let named: ReadonlyArray<number> = [];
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
  requests = [...requests, value];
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
  asking = requests;
  requests = [];
  step = "asking";
};

/** schedule(): the notebook takes the run for the version it holds, or declines it. @fair */
export const asks = () => {
  if (step !== "asking") {
    return;
  }
  if (asked === document) {
    queued = true;
    named = [...named, ...asking];
  } else if (variant !== "losesRequests") {
    requests = [...asking, ...requests];
  }
  asking = [];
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

/** The notebook begins the run, which first reads the value there is. @fair */
export const runs = () => {
  if (!queued || taken !== "none") {
    return;
  }
  queued = false;
  taken = value;
};

/** evaluate: the readers' segment stages the newest value that was read. @fair */
export const reads = () => {
  if (taken === "none") {
    return;
  }
  const staged = taken === value || variant !== "onlyNewest" ? taken : "none";
  readerFailed = readerFailed || staged === "none";
  shown = staged === "none" ? shown : staged;
  taken = "none";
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
  taken = "none";
};

// Rules

const caughtUp = () =>
  shown === value || stopping !== "none" || hangs || failed(document);

/** @leadsTo caughtUp */
export const readersCatchUp = () => shown !== value;

const answered = () => stopping === "answered";

/** @leadsTo answered */
export const stopAnswers = () => stopping === "asked";

/** Once nothing looks for readers, every commit found the run of its readers by its key. */
export const commitsFindTheirRun = () =>
  changed ||
  looking > 0 ||
  stopping !== "none" ||
  [1, 2].every((commit) => commit > value || named.includes(commit));

/** A commit that lands during a run fails none of its cells. */
export const commitFailsNoReader = () => !readerFailed;

/** One fiber at a time looks for readers, so no commit asks for a run of its own. */
export const oneLooksAtATime = () => looking <= 1;

export const settles = () => {
  if (
    stopping === "answered" ||
    hangs ||
    (looking === 0 && !queued && taken === "none" && analyzed === document)
  ) {
    process.exit();
  }
};
