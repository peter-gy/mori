/**
 * A link that ran before its source bound a name, asking its notebook to run it again,
 * and then asking it to run the cells that read each new sample.
 *
 * The transitions are the shipped reducer in `src/internal/rerun.ts`, which keeps two
 * wants per link. Each refresh of the link that finds the source's revision of the name
 * unheld wants the link's cell run for that revision and asks the notebook to schedule
 * it against the document's version. Once the link holds a sample, a refresh that finds a
 * newer revision commits it as a new sample, and that commit alone wants the reader
 * cells run, so a later refresh only asks for what is still owed. A refresh asks for the
 * reader run the commit wanted, then for the link run, then for an owed reader run, one
 * request at a time.
 *
 * The notebook declines when an edit moved the version in between, and every edit wakes
 * the links, so a declined want is asked for again. An admitted link run either executes
 * the link, which then holds the revision the source has at that moment, or is
 * cancelled before it gets there. Either way the run completes and the link learns it.
 *
 * @covers packages/@mori-compose/src/internal/rerun.ts#step 1a41af8d9d8e5c4c
 * @covers packages/@mori-compose/src/internal/rerun.ts#merge 1d7081acb6d25068
 * @covers packages/@mori-compose/src/Links.ts#make.ask 36dc20c36d693305
 * @covers packages/@mori-compose/src/Links.ts#refresh 2f3698484eb5d485
 * @covers packages/@mori-compose/src/Links.ts#upToDate 4557a22bafd570f9
 * @covers packages/@mori-core/src/Notebook.ts#schedule 31ec4fc05f0ff39a
 * @bounds one link, one name, one reader cell, three source revisions, two edits, one cancellation, one failed link run
 * @omits what a read of the source does, which `LinkCommit` checks, and a request that the
 * notebook answers with a run that waits already, which needs a second link: a link asks
 * for its readers again only once their run completed, and either run completes for both
 * @covers packages/@mori-compose/src/Links.ts#rerunLater e8a75f586ca85729
 * @mutation forgetsFailedRun failedRunIsMadeUp a run that failed to read its source is not made up
 * @mutation forgetsServed oneRunPerRevision a completed run no longer marks its revision as served
 * @mutation keepsReadersOwed oneReaderRunPerSample a completed reader run leaves the readers owed, whatever they read
 * @mutation ignoresWhatRan readersRunForNews a refresh asks for owed readers that already read the sample
 * @mutation wantsHeldRevision asksOnlyForWhatItLacks a refresh wants the link run for a revision it holds
 * @mutation ignoresCancellation publishedAfterCancelIsSampled a cancelled run never completes for the link
 * @mutation dropsDeclined sampleWantsItsReaders a request the notebook declined is not owed any more
 * @module
 */
import * as Rerun from "../src/internal/rerun.ts";

const variant = "none" as
  | "none"
  | "forgetsFailedRun"
  | "forgetsServed"
  | "keepsReadersOwed"
  | "ignoresWhatRan"
  | "wantsHeldRevision"
  | "ignoresCancellation"
  | "dropsDeclined";

// The source's revision of the name, 0 before it binds, and the revision the link holds.
let revision = 0;
let held = 0;
// The link's rerun demand, as the reducer keeps it.
let demand: Rerun.State = Rerun.initial;
// The link's demand that the cells reading its sample run, as the reducer keeps it.
let readers: Rerun.State = Rerun.initial;
// The document's version, as an edit count, and the want and version an
// outstanding request carries.
let version = 0;
let asking: number | "none" = "none";
let askingFor: "link" | "readers" = "link";
// The link run and the reader run the notebook admitted and has yet to complete.
let admitted: string | "none" = "none";
let readersAdmitted: string | "none" = "none";
// Whether the reader run began, and the sample the readers' latest result read.
let readersBegan = false;
let readerRead = 0;
let runs = 0;
// The sliding wake queue of `Links.make`.
let woken = false;
// Where a refresh stands: it asks for the link run, then for the reader run.
let pass: "idle" | "link" | "readers" = "idle";

// Observations: the revisions a run was admitted for, how many runs were cancelled,
// whether the source published a revision after the cancellation, the samples whose
// readers a commit wanted run, and the samples a reader run was admitted for.
const admittedFor: Array<number> = [];
let cancelled = 0;
let publishedAfterCancel = false;
let committed = 0;
// How many link runs failed to read the source, and whether one has yet to be made up.
let failures = 0;
let unread = false;
// Whether the link's last run failed, which keeps a refresh from asking at once.
let failed = false;
// Whether a client cancelled a run after the last failure.
let cancelledSince = false;
const readersAdmittedFor: Array<number> = [];
let ranForNothing = false;

const keyOf = (published: number) => "r" + String(published);

// The source binds the name or rebinds it, and its stream wakes the link.
export const sourcePublishes = () => {
  if (revision === 3) {
    return;
  }
  revision += 1;
  woken = true;
  publishedAfterCancel = cancelled > 0;
};

// An unrelated edit moves the version, and its analysis wakes the links.
export const edit = () => {
  if (version === 2) {
    return;
  }
  version += 1;
  woken = true;
};

/** ask(): records `want`, and asks the notebook when a run is owed. */
const ask = (which: "link" | "readers", want: Rerun.Want | null) => {
  let state = which === "link" ? demand : readers;
  if (want !== null) {
    state = Rerun.step(state, { _tag: "Wanted", want })[0];
  }
  const [next, request] = Rerun.step(state, { _tag: "Refreshed" });
  if (which === "link") {
    demand = next;
  } else {
    readers = next;
  }
  if (request !== null) {
    asking = version;
    askingFor = which;
  }
};

/**
 * refresh(): a held name whose source moved is committed as a new sample, and commit()
 * wants its readers run. The link refreshes on one fiber, which waits for the notebook's
 * answer to each request, so the rest of the refresh comes after it.
 *
 * @fair
 */
export const refresh = () => {
  if (!woken || asking !== "none" || pass !== "idle") {
    return;
  }
  woken = false;
  pass = "link";
  if (held > 0 && revision > held) {
    held = revision;
    committed = revision;
    ask("readers", { key: "s" + String(revision), cells: ["reader"] });
  }
};

/** refresh(): a bound, unheld revision is wanted, and an owed link run is asked for. @fair */
export const refreshLink = () => {
  if (pass !== "link" || asking !== "none") {
    return;
  }
  pass = "readers";
  ask(
    "link",
    (held === 0 && revision > held && !failed) ||
      (variant === "wantsHeldRevision" && held > 0)
      ? { key: keyOf(revision), cells: ["link"] }
      : null,
  );
};

/** refresh(): an owed reader run is asked for, with nothing new wanted. @fair */
export const refreshReaders = () => {
  if (pass !== "readers" || asking !== "none") {
    return;
  }
  pass = "idle";
  if (
    variant !== "ignoresWhatRan" &&
    variant !== "keepsReadersOwed" &&
    readers._tag === "Owed" &&
    readerRead === committed
  ) {
    readers = Rerun.step(readers, { _tag: "Read" })[0];
  }
  ask("readers", null);
};

/** Notebook.schedule under the host lock: admits while the version is the one asked for. @fair */
export const decide = () => {
  if (asking === "none") {
    return;
  }
  const state = askingFor === "link" ? demand : readers;
  let run: string | null = null;
  if (asking === version) {
    runs += 1;
    run = "run" + String(runs);
    if (askingFor === "link") {
      admitted = run;
      if (state._tag === "Asking") {
        admittedFor.push(Number(state.want.key.slice(1)));
      }
    } else {
      readersAdmitted = run;
      ranForNothing ||= readerRead === committed;
      if (state._tag === "Asking") {
        readersAdmittedFor.push(Number(state.want.key.slice(1)));
      }
    }
  }
  const next =
    variant === "dropsDeclined" && run === null
      ? Rerun.initial
      : Rerun.step(state, { _tag: "Answered", run })[0];
  if (askingFor === "link") {
    demand = next;
  } else {
    readers = next;
  }
  asking = "none";
};

/** The admitted reader run begins, and reads the sample the link holds by then. @fair */
export const readersBegin = () => {
  if (readersAdmitted === "none" || readersBegan) {
    return;
  }
  readersBegan = true;
  readerRead = committed;
};

/** The reader run completes, which wakes the links. @fair */
export const readersRun = () => {
  if (!readersBegan) {
    return;
  }
  readersBegan = false;
  readers =
    variant === "keepsReadersOwed" && readers._tag === "Admitted"
      ? { _tag: "Owed", want: readers.want }
      : Rerun.step(readers, { _tag: "Completed", run: readersAdmitted })[0];
  readersAdmitted = "none";
  woken = true;
};

/**
 * The admitted run executes the link, which samples the source's current revision. The
 * run makes a new link with nothing owed, and a refresh passes over it until it ends.
 *
 * @fair
 */
export const linkRuns = () => {
  if (admitted === "none") {
    return;
  }
  held = revision;
  failed = false;
  demand = Rerun.initial;
  admitted = "none";
};

/**
 * The admitted run fails, because the source does not answer the read. It makes a new link
 * as any run does, which holds nothing.
 */
export const linkRunFails = () => {
  if (admitted === "none" || failures === 1) {
    return;
  }
  failures += 1;
  unread = variant !== "forgetsFailedRun" || unread;
  failed = true;
  cancelledSince = false;
  demand = Rerun.initial;
  admitted = "none";
};

/** rerunLater(): the wait ends, and the link wants its names again. @fair */
export const readsAgain = () => {
  if (!unread) {
    return;
  }
  unread = false;
  failed = false;
  woken = true;
};

// A client cancels the admitted run before it reaches the link. The run completes, and
// the link's wait for it wakes the links.
export const cancel = () => {
  if (admitted === "none" || cancelled === 1) {
    return;
  }
  if (variant === "forgetsServed") {
    demand = Rerun.initial;
  } else if (variant !== "ignoresCancellation") {
    demand = Rerun.step(demand, { _tag: "Completed", run: admitted })[0];
  }
  admitted = "none";
  cancelled += 1;
  cancelledSince = true;
  woken = true;
};

const settled = () =>
  revision === 3 &&
  version === 2 &&
  !woken &&
  !unread &&
  pass === "idle" &&
  asking === "none" &&
  admitted === "none" &&
  readersAdmitted === "none";

// Rules

/** The notebook admits one run of the link for each source revision, and one for a failure. */
export const oneRunPerRevision = () =>
  admittedFor.length <= new Set(admittedFor).size + failures;

/** The notebook admits at most one run of the reader cells for each sample. */
export const oneReaderRunPerSample = () =>
  readersAdmittedFor.every(
    (wanted, index) => readersAdmittedFor.indexOf(wanted) === index,
  );

/** The link asks only for the revision it lacks. */
export const asksOnlyForWhatItLacks = () =>
  demand._tag === "Idle" || Number(demand.want.key.slice(1)) > held;

const holdsTheLatest = () => held === revision;

const holdsOrFailed = () => holdsTheLatest() || failed;

/**
 * A revision the source publishes after a cancellation comes to be held, so a cancelled
 * run never leaves the link waiting on its demand. {@link failedRunIsMadeUp} covers a run
 * that fails on the way.
 *
 * @leadsTo holdsOrFailed
 */
export const publishedAfterCancelIsSampled = () => publishedAfterCancel;

const holdsOrWasCancelled = () => holdsTheLatest() || cancelledSince;

/**
 * A link whose run failed to read a source that then stays quiet comes to hold its value,
 * unless a client cancels the run that would read it.
 *
 * @leadsTo holdsOrWasCancelled
 */
export const failedRunIsMadeUp = () => failed;

/** The notebook never runs the readers for a sample they already read. */
export const readersRunForNews = () => !ranForNothing;

const readersRanForTheSample = () => readerRead === committed;

/**
 * The readers of a committed sample read it once scheduling permits, even when the
 * notebook declined the first request and no later sample wants them again.
 *
 * @leadsTo readersRanForTheSample
 */
export const sampleWantsItsReaders = () => committed > 0;

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
