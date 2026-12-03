/**
 * A link that ran before its source bound a name, asking its notebook to run it again.
 *
 * Once the source binds the name, a refresh of the link asks the notebook to schedule
 * the link's cell against the document's etag. The notebook declines when an edit moved
 * the etag in between. Every edit wakes the links through the coordinator's analysis,
 * so a declined link asks again. An accepted run executes the link, which holds a
 * sample of the name.
 *
 * @covers packages/@mori-compose/src/Links.ts
 * @covers packages/@mori-core/src/Notebook.ts
 * @sync b7a2764
 * @bounds one link, one name, two edits
 * @module
 */
// Whether the source bound the name, and whether the link holds a sample of it.
let bound = false;
let held = false;
// `link.queued`: absent, the request out, or a run the notebook accepted.
let queued: "none" | "asking" | "accepted" = "none";
// The document's etag, as an edit count, and the etag the request carried.
let etag = 0;
let asked = 0;
// The sliding wake queue of `Links.make`.
let woken = false;
// Observation: runs the notebook accepted for the link.
let accepted = 0;

// The source runs the cell that binds the name, and its stream wakes the link.
export const sourceBinds = () => {
  if (bound) {
    return;
  }
  bound = true;
  woken = true;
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
 * refresh() then rerun(): a bound, unheld name asks once. A refresh holds the links'
 * permit across the request, so the next one waits for the notebook's answer.
 *
 * @fair
 */
export const refresh = () => {
  if (!woken || queued === "asking") {
    return;
  }
  woken = false;
  if (bound && !held && queued === "none") {
    queued = "asking";
    asked = etag;
  }
};

/** Notebook.schedule under the host lock. @fair */
export const decide = () => {
  if (queued !== "asking") {
    return;
  }
  if (asked === etag) {
    queued = "accepted";
    accepted += 1;
    return;
  }
  queued = "none";
};

/** The accepted run executes the link, which samples the bound name. @fair */
export const linkRuns = () => {
  if (queued !== "accepted") {
    return;
  }
  held = true;
  queued = "none";
};

/** @terminating */
export const settled = () => held && etag === 2 && !woken;

// Rules

/** The notebook runs the link again at most once. */
export const oneRerun = () => accepted <= 1;

const holdsTheName = () => held;

/**
 * Once the source binds the name, the link comes to hold it.
 *
 * @leadsTo holdsTheName
 */
export const boundNameIsSampled = () => bound;
