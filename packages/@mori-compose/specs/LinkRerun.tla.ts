/**
 * A link that ran before its source bound a name, asking its notebook to run it again.
 *
 * The transitions are the shipped reducer in `src/internal/rerun.ts`. Each refresh of
 * the link that finds the source's revision of the name unheld wants the link's cell run
 * for that revision and asks the notebook to schedule it against the document's etag.
 * The notebook declines when an edit moved the etag in between, and every edit wakes
 * the links, so a declined link asks again. An admitted run either executes the link,
 * which then holds the revision the source has at that moment, or is cancelled before it
 * gets there. Either way the run completes and the link learns it.
 *
 * @covers packages/@mori-compose/src/Links.ts 50b1e5f6c594430d
 * @covers packages/@mori-compose/src/internal/rerun.ts 5c3b97ed17c78954
 * @covers packages/@mori-core/src/Notebook.ts 93ea43c8fc760c61
 * @bounds one link, one name, two source revisions, two edits, one cancellation
 * @module
 */
import * as Rerun from "../src/internal/rerun.ts";

// The source's revision of the name, 0 before it binds, and the revision the link holds.
let revision = 0;
let held = 0;
// The link's rerun demand, as the reducer keeps it.
let demand: Rerun.State = Rerun.initial;
// The document's etag, as an edit count, and the etag an outstanding request carries.
let etag = 0;
let asking: number | "none" = "none";
// The run the notebook admitted and has yet to complete.
let admitted: string | "none" = "none";
let runs = 0;
// The sliding wake queue of `Links.make`.
let woken = false;

// Observations: the revisions a run was admitted for, how many runs were cancelled,
// and whether the source published a revision after the cancellation.
const admittedFor: Array<number> = [];
let cancelled = 0;
let publishedAfterCancel = false;

const keyOf = (published: number) => "r" + String(published);

// The source binds the name or rebinds it, and its stream wakes the link.
export const sourcePublishes = () => {
  if (revision === 2) {
    return;
  }
  revision += 1;
  woken = true;
  publishedAfterCancel = cancelled > 0;
};

// An unrelated edit moves the etag, and its analysis wakes the links.
export const edit = () => {
  if (etag === 2) {
    return;
  }
  etag += 1;
  woken = true;
};

/**
 * refresh(): a bound, unheld revision is wanted, and an owed run is asked for. A
 * refresh holds the links' permit across the request, so the next one waits for the
 * notebook's answer.
 *
 * @fair
 */
export const refresh = () => {
  if (!woken || asking !== "none") {
    return;
  }
  woken = false;
  if (revision > held) {
    demand = Rerun.step(demand, {
      _tag: "Wanted",
      want: { key: keyOf(revision), cells: ["link"] },
    })[0];
  }
  const [next, ask] = Rerun.step(demand, { _tag: "Refreshed" });
  demand = next;
  if (ask !== null) {
    asking = etag;
  }
};

/** Notebook.schedule under the host lock: admits while the etag is the one asked for. @fair */
export const decide = () => {
  if (asking === "none") {
    return;
  }
  if (asking === etag) {
    runs += 1;
    admitted = "run" + String(runs);
    if (demand._tag === "Asking") {
      admittedFor.push(Number(demand.want.key.slice(1)));
    }
    demand = Rerun.step(demand, { _tag: "Answered", run: admitted })[0];
  } else {
    demand = Rerun.step(demand, { _tag: "Answered", run: null })[0];
  }
  asking = "none";
};

/**
 * The admitted run executes the link, which samples the source's current revision. The
 * run makes a new link with nothing owed.
 *
 * @fair
 */
export const linkRuns = () => {
  if (admitted === "none") {
    return;
  }
  held = revision;
  demand = Rerun.initial;
  admitted = "none";
};

// A client cancels the admitted run before it reaches the link. The run completes, and
// the link's wait for it wakes the links.
export const cancel = () => {
  if (admitted === "none" || cancelled === 1) {
    return;
  }
  demand = Rerun.step(demand, { _tag: "Completed", run: admitted })[0];
  admitted = "none";
  cancelled += 1;
  woken = true;
};

/** @terminating */
export const settled = () =>
  revision === 2 && etag === 2 && !woken && asking === "none" && admitted === "none";

// Rules

/** The notebook admits at most one run of the link for each source revision. */
export const oneRunPerRevision = () =>
  admittedFor.every((wanted, index) => admittedFor.indexOf(wanted) === index);

/** The link asks only for the revision it lacks. */
export const asksOnlyForWhatItLacks = () =>
  demand._tag === "Idle" || Number(demand.want.key.slice(1)) > held;

const holdsTheLatest = () => held === revision;

/**
 * A revision the source publishes after a cancellation comes to be held, so a cancelled
 * run never leaves the link waiting on its demand.
 *
 * @leadsTo holdsTheLatest
 */
export const publishedAfterCancelIsSampled = () => publishedAfterCancel;
