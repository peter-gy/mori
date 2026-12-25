/**
 * An agent replacing a notebook's breakpoints while a person sets some in marimo.
 *
 * marimo keeps one list for the notebook and publishes it whole. Its `replace` takes the
 * new list and no condition, so the agent's side does the check: `notebook_edit` compares
 * the list its stream shows with the one the agent read, and then sends the request. A list
 * set in between is overwritten. The stream shows every list in order, so the one right
 * before the agent's own is the one it replaced, and the undo gives that one back.
 *
 * No mori host serves breakpoints, so no host of ours could add a condition, and marimo's
 * ignores a header it does not know. A name, a path and a host setting are changed the same
 * way, without a condition and with the same check and undo.
 *
 * `replacedBy` is the shipped function.
 *
 * @covers packages/@mori-agent/src/internal/revisions.ts#replacedBy d80ab2c494d636da
 * @covers packages/@mori-agent/src/Handlers.ts#watching f0cade0e6095c580
 * @covers packages/@mori-agent/src/Handlers.ts#editBreakpoints fbc10603385cafb4
 * @bounds one edit by the agent, two by the person
 * @omits a person who sets the very list the agent sends, which leaves nothing to give back
 * @mutation skipsCheck sentOnlyOverWhatItRead the agent refuses to replace a list that differs from the one it read
 * @mutation givesBackWhatItChecked overwrittenListComesBack the undo holds the list the edit replaced, not the one on show before the request
 * @finding streamStalls overwrittenListComesBack an answer waits two seconds for the stream, and an undo made without it can only hold the list the agent checked
 * @module
 */
import { replacedBy } from "../src/internal/revisions.ts";

const variant = "none" as
  | "none"
  | "skipsCheck"
  | "givesBackWhatItChecked"
  | "streamStalls";

type List = "empty" | "first" | "second" | "agent";

/** Every list the host had, oldest first, and how many the agent's stream delivered. */
let lists: ReadonlyArray<List> = ["empty"];
let delivered = 1;
let edits = 0;

let seen: List | "none" = "none";
let phase: "idle" | "sending" | "sent" | "done" | "refused" = "idle";
/** How many lists the stream had delivered at the check, and which one was replaced. */
let checkedAt = 0;
let replaced: List | "none" = "none";
let undo: List | "none" = "none";
let sentBlind = false;

const onShow = (): List => lists[delivered - 1] ?? "empty";

// A person sets breakpoints in marimo, at any time.
export const personEdits = () => {
  if (edits === 2) {
    return;
  }
  lists = [...lists, edits === 0 ? "first" : "second"];
  edits += 1;
};

export const deliver = () => {
  if (delivered < lists.length) {
    delivered += 1;
  }
};

// notebook_read: the agent keeps a digest of the list it was shown.
export const read = () => {
  if (phase === "idle" && seen !== onShow()) {
    seen = onShow();
  }
};

// notebook_edit: refuses unless the stream shows the list the agent read, then sends.
export const check = () => {
  if (phase !== "idle" || seen === "none") {
    return;
  }
  if (onShow() !== seen && variant !== "skipsCheck") {
    phase = "refused";
    return;
  }
  sentBlind = onShow() !== seen;
  checkedAt = delivered;
  phase = "sending";
};

// marimo: the request replaces whatever list is there.
export const replace = () => {
  if (phase !== "sending") {
    return;
  }
  replaced = lists.at(-1) ?? "empty";
  lists = [...lists, "agent"];
  phase = "sent";
};

// The answer, once the stream shows the agent's own list.
export const answers = () => {
  if (phase !== "sent") {
    return;
  }
  const shown = lists.slice(checkedAt - 1, delivered);
  const at = replacedBy(shown, "agent");
  if (at < 0 && variant !== "streamStalls") {
    return;
  }
  const checked = shown[0] ?? "empty";
  undo = variant === "givesBackWhatItChecked" ? checked : (shown[at] ?? checked);
  phase = "done";
};

// Rules

/** An edit is sent only while the agent's stream shows the list the agent read. */
export const sentOnlyOverWhatItRead = () => !sentBlind;

/** The undo gives back the list the edit replaced, also one the agent never saw. */
export const overwrittenListComesBack = () => phase !== "done" || undo === replaced;

export const ends = () => {
  if (phase === "done" || phase === "refused") {
    process.exit();
  }
};
