/**
 * Which reading of a document clients see, while edits, runs and restarts cross.
 *
 * An analysis reads the document with what the engine knows as it begins. A run that
 * imports a value reads the document again, which can find a mistake that no reading
 * without the value finds, and reports that reading in order with its results. The
 * notebook publishes both, and asks for another analysis where neither fits any more.
 *
 * @covers packages/@mori-core/src/internal/cells.ts#refine 7ba921bedbcf0ef0
 * @covers packages/@mori-core/src/internal/cells.ts#make.read 4c3e6645dfa32252
 * @covers packages/@mori-core/src/Notebook.ts#make.observe 7b7b6828953bed7a
 * @covers packages/@mori-core/src/Notebook.ts#make.finish 17fc4adc0eab04d8
 * @covers packages/@mori-core/src/Notebook.ts#make.reanalyze fa7705b2151042ef
 * @bounds one edit, one run that imports one value, one end of the runtime
 * @omits a value that replaces another one, whose reading replaces the earlier one in the same way
 * @omits the first reading of a run, which reports what the last run of the runtime imported
 * @omits an analysis that fails, after which the last one stays and the next edit asks again
 * @mutation publishesLate valueShows the count of what outdates an analysis under way, so one that began before the import replaces the reading of the run
 * @mutation publishesOldDocument editWins the comparison of the etag, so the reading of a run replaces the analysis of an edit made since
 * @mutation dropsOldDocument valueShows the analysis asked for when an edit crossed the run, so the mistake shows only after another edit
 * @mutation keepsEnded valueGoesWithItsRuntime the analysis asked for as a runtime ends, so its reading stays without the value
 * @module
 */
const variant = "none" as
  | "none"
  | "publishesLate"
  | "publishesOldDocument"
  | "dropsOldDocument"
  | "keepsEnded";

type Version = 0 | 1 | 2;

interface Reading {
  readonly document: Version;
  readonly knows: boolean;
}

/** The document, which one edit brings to its second version. */
let document: Version = 1;

// The engine
/** Whether the runtime holds the value, and whether it ended once. */
let holds = false;
let ended = false;
/** The run: the version it came with, and whether it still has to read that again. */
let run: "none" | "accepted" | "imported" | "done" = "none";
let runs: Version = 0;

// The notebook
/** `analyses`: whether an analysis is asked for. The first one is, as a notebook opens. */
let asked = true;
/** The analysis under way, with `superseding` as it began. */
let analysis: (Reading & { readonly before: number }) | null = null;
/** `inbox`: what the engine reported and the notebook has not applied. */
let inbox: ReadonlyArray<Reading | "ended"> = [];
let superseding = 0;
/** The analysis clients see, version 0 before the first one. */
let published: Reading = { document: 0, knows: false };
/** The latest version of any analysis that was published, for the rule. */
let newest: Version = 0;

const later = (a: Version, b: Version): Version => (a > b ? a : b);

const publish = (reading: Reading) => {
  published = reading;
  newest = later(newest, reading.document);
};

/** `publishChanged`: someone edits another cell. */
export const edit = () => {
  if (document === 1) {
    document = 2;
    asked = true;
  }
};

/** The analysis worker takes its turn, as `refine` begins. @fair */
export const analyze = () => {
  if (!asked || analysis !== null) {
    return;
  }
  asked = false;
  analysis = { document, knows: holds, before: superseding };
};

/** The analysis ends, and the notebook publishes it. @fair */
export const analyzed = () => {
  if (analysis === null) {
    return;
  }
  const { before, document: version, knows } = analysis;

  analysis = null;
  if (version === document && (before === superseding || variant === "publishesLate")) {
    publish({ document: version, knows });
  }
};

/** The notebook accepts a run of the document as it is. */
export const accept = () => {
  if (run === "none") {
    run = "accepted";
    runs = document;
  }
};

/** `runCells`: the import binds the value. @fair */
export const load = () => {
  if (run === "accepted") {
    run = "imported";
    holds = true;
  }
};

/** `read`: the run reads its document again and reports that. @fair */
export const read = () => {
  if (run !== "imported") {
    return;
  }
  run = "done";
  inbox = [...inbox, { document: runs, knows: true }];
};

/** The runtime ends with its run, as for a restart. The next one holds nothing. */
export const end = () => {
  if (!ended) {
    ended = true;
    holds = false;
    run = "done";
    inbox = [...inbox, "ended"];
  }
};

/** `observe` and `finish`: the notebook applies the oldest report. @fair */
export const apply = () => {
  const [report, ...rest] = inbox;

  if (report === undefined) {
    return;
  }
  inbox = rest;

  if (report === "ended") {
    if (variant !== "keepsEnded") {
      superseding += 1;
      asked = true;
    }

    return;
  }

  if (report.document === document || variant === "publishesOldDocument") {
    superseding += 1;
    publish(report);
  } else if (variant !== "dropsOldDocument") {
    asked = true;
  }
};

const quiet = () =>
  !asked &&
  analysis === null &&
  inbox.length === 0 &&
  (run === "none" || run === "done");

// Rules

/** Once nothing is under way, clients see the document read with the value there is. */
export const valueShows = () =>
  !quiet() || (published.document === document && (!holds || published.knows));

/** Once nothing is under way, no reading shows what a value was that is gone. */
export const valueGoesWithItsRuntime = () => !quiet() || holds || !published.knows;

/** The analysis of an edit is never replaced by one of the document before it. */
export const editWins = () => published.document === newest;

/**
 * What clients see, whether an analysis is under way, and the steps taken so far, which a
 * property test compares with the real notebook. It returns a record, not a boolean, so
 * tla-ts evaluates it without treating it as a rule.
 */
export const observe = () => ({
  published,
  analyzing: analysis !== null,
  taken: JSON.stringify({ document, run, ended, holds, analysis }),
});

export const stops = () => {
  if (quiet()) {
    process.exit();
  }
};
