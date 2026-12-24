/**
 * An agent replacing a notebook's breakpoints while a person sets some in marimo.
 *
 * marimo keeps one list for the notebook and publishes it whole. Its `replace` takes the
 * new list and no condition, so the agent's side does the check: `notebook_edit` compares
 * the list its stream shows with the digest of the list the agent read, and then sends the
 * request. The check and the request are two steps.
 *
 * No mori host serves breakpoints, so no host of ours could add a condition, and marimo's
 * ignores a header it does not know. The window is one request to the same machine.
 *
 * @covers packages/@mori-agent/src/Reads.ts#digest 76167c1ae3a10f07
 * @bounds one edit by the agent, two by the person
 * @omits the undo, which names in its `base` the list the edit left and passes the same
 *   check. The undo of a name, a path and a host setting checks before its request too, and
 *   marimo's protocol takes no condition for those either, so they share the finding.
 * @mutation skipsCheck replacesOnlyWhatItRead the agent refuses to replace a list that differs from the one it read
 * @finding writesBetween replacesOnlyWhatItRead marimo's replace takes no precondition, so a list set while the request is on its way is lost
 * @module
 */
const variant = "none" as "none" | "skipsCheck" | "writesBetween";

type List = "empty" | "first" | "second" | "agent";

// The list the host holds, the one the agent's stream shows, and the one the agent read.
let host: List = "empty";
let shown: List = "empty";
let seen: List | "none" = "none";
let phase: "idle" | "sending" | "done" | "refused" = "idle";
let edits = 0;

// Whether the request replaced a list that the agent never read.
let lost = false;

// A person sets breakpoints in marimo. Only the finding lets that happen while the
// agent's request is on its way, or before the stream showed the last change.
export const personEdits = () => {
  if (
    edits === 2 ||
    (variant !== "writesBetween" && (phase === "sending" || shown !== host))
  ) {
    return;
  }
  host = edits === 0 ? "first" : "second";
  edits += 1;
};

// The stream brings the agent the host's list.
export const show = () => {
  if (shown === host) {
    return;
  }
  shown = host;
};

// notebook_read: the agent keeps a digest of the list it was shown.
export const read = () => {
  if (phase !== "idle" || seen === shown) {
    return;
  }
  seen = shown;
};

// notebook_edit: refuse unless the stream shows the list the agent read, then send.
export const check = () => {
  if (phase !== "idle" || seen === "none") {
    return;
  }
  // The stream catches up within a request's time, so the check waits for it here.
  if (variant !== "writesBetween" && shown !== host) {
    return;
  }
  phase = shown === seen || variant === "skipsCheck" ? "sending" : "refused";
};

// marimo: the request replaces whatever list is there.
export const replace = () => {
  if (phase !== "sending") {
    return;
  }
  lost = host !== seen;
  host = "agent";
  phase = "done";
};

/** An agent's edit replaces only a list the agent read. */
export const replacesOnlyWhatItRead = () => !lost;

export const ends = () => {
  if (phase === "done" || phase === "refused") {
    process.exit();
  }
};
