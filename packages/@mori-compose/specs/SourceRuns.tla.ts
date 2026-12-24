/**
 * Two links of one composite host that need a name their source has not bound yet.
 *
 * `prepare` has the source run the cell that binds the name. Each link follows the source
 * on a stream of its own, so what one link sees can lag what the source did, and both can
 * find the source idle at once. A person who opens two notebooks that read a third
 * expects its cell to run once, and each link to end with the name. Each action moves the
 * source or a link forward, so a check that finds no deadlock shows that every link ends.
 *
 * @covers packages/@mori-compose/src/Sources.ts#prepare 9c5437d808079f1b
 * @bounds two links, one name, one source whose run always binds it, or fails once
 * @omits the wait graph, which `LinkWaits` checks, the reader's patience, which ends
 * every wait here that a source could leave open, and a stream that lags by more than a
 * second, after which a link asks again rather than wait for a run its source retired
 * @mutation asksRegardless sourceRunsOnce a link that finds the source idle asks without looking for another's request
 * @mutation forgetsTheRun sourceRunsOnce a link whose stream lags does not wait to see the run another link saw end
 * @mutation dropsRequest deadlock an asking link that ends never tells the links waiting on it
 * @module
 */
const variant = "none" as "none" | "asksRegardless" | "forgetsTheRun" | "dropsRequest";

type Link = "a" | "b";
const links: ReadonlyArray<Link> = ["a", "b"];

// The source: whether it runs, whether it binds the name, and how many runs it admitted.
let running = false;
let bound = false;
let admitted = 0;
let failures = 0;
// What each link's stream has shown of it.
const sees = new Map<Link, { running: boolean; bound: boolean; runs: number }>([
  ["a", { running: false, bound: false, runs: 0 }],
  ["b", { running: false, bound: false, runs: 0 }],
]);
// Where each link stands. An asking link holds the host's request until it saw the run
// end, and a waiting one watches for that.
const phase = new Map<Link, "looks" | "asks" | "watches" | "waits" | "ended">([
  ["a", "looks"],
  ["b", "looks"],
]);
let asked: Link | "none" = "none";
// The last run a link asked for that it saw end.
let lastEnded = 0;

const seenBy = (link: Link) =>
  sees.get(link) ?? { running: false, bound: false, runs: 0 };

/** The link's stream catches up with the source. */
export const delivers = (link: Link) => {
  const seen = seenBy(link);
  if (seen.running === running && seen.bound === bound && seen.runs === admitted) {
    return;
  }
  sees.set(link, { running, bound, runs: admitted });
};

/** bind: an idle source that lacks the name is asked, or another's request waited for. */
export const looks = (link: Link) => {
  const seen = seenBy(link);
  if (phase.get(link) !== "looks" || seen.running) {
    return;
  }
  if (seen.bound) {
    phase.set(link, "ended");
  } else if (asked !== "none" && variant !== "asksRegardless") {
    phase.set(link, "waits");
  } else if (seen.runs >= lastEnded || variant === "forgetsTheRun") {
    asked = link;
    phase.set(link, "asks");
  }
};

/** The source admits the run a link asked for. */
export const admits = (link: Link) => {
  if (phase.get(link) !== "asks" || running) {
    return;
  }
  running = true;
  admitted += 1;
  phase.set(link, "watches");
};

/** */
export const runEnds = () => {
  if (!running) {
    return;
  }
  running = false;
  bound = true;
};

/** The cell fails, so the source stays without the name. */
export const runFails = () => {
  if (!running || failures === 1) {
    return;
  }
  running = false;
  failures += 1;
};

/** The asking link sees its run completed and lets go of the request. */
export const sawTheEnd = (link: Link) => {
  const seen = seenBy(link);
  if (phase.get(link) !== "watches" || seen.running || seen.runs === 0) {
    return;
  }
  phase.set(link, "ended");
  lastEnded = seen.runs;
  if (variant !== "dropsRequest") {
    asked = "none";
  }
};

/** A link that waited for another's request looks again. */
export const looksAgain = (link: Link) => {
  if (phase.get(link) !== "waits" || asked !== "none") {
    return;
  }
  phase.set(link, "looks");
};

// Rules

/** The source runs the cell once for both links, and again only after it failed. */
export const sourceRunsOnce = () => admitted <= 1 + failures;

const bothEnded = () => links.every((link) => phase.get(link) === "ended");

export const stops = () => {
  if (bothEnded()) {
    process.exit();
  }
};
