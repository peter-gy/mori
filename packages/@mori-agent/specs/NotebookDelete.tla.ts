/**
 * An agent that deletes a notebook, while a person and the agent itself edit it.
 *
 * The agent knows the etag of the whole document from its last read, and its own edits
 * move that on. The delete goes out while the agent's stream shows that etag. The protocol
 * takes no condition for a delete, so the check and the request are two steps.
 *
 * `documentAfter` is the shipped function.
 *
 * @covers packages/@mori-agent/src/internal/revisions.ts#documentAfter 57cfd71f2af079bc
 * @covers packages/@mori-agent/src/internal/revisions.ts#after 5fb7ba728e809d61
 * @covers packages/@mori-agent/src/Tools.ts#Approval e77cc6cbad206fe8
 * @covers packages/@mori-agent/src/Handlers.ts#deleteNotebook c5cf3d8845385a8a
 * @covers packages/@mori-agent/src/Handlers.ts#saveNotebook 7aa328995e30529d
 * @bounds one edit and one save by the agent, and one edit by a person
 * @omits which notebook the id names, since every host makes ids of its own
 * @mutation skipsCheck deletesOnlyWhatItKnows a delete needs a read of the document as it is
 * @mutation countsAnyEdit deletesOnlyWhatItKnows an edit that lands on a person's change does not make the agent know that change
 * @mutation countsASave deletesOnlyWhatItKnows a save that takes the file's text into the notebook does not make the agent know that text
 * @mutation asksOnce deletesOnlyWhatItKnows the notebook is compared again once the person agreed
 * @finding writesBetween deletesOnlyWhatItKnows a delete takes no condition, so a change that reaches the host while the request is on its way goes with the file
 * @module
 */
import { documentAfter } from "../src/internal/revisions.ts";

const variant = "none" as
  | "none"
  | "skipsCheck"
  | "countsAnyEdit"
  | "asksOnce"
  | "countsASave"
  | "writesBetween";

/** Every version of the document, as who changed it. It is the version's etag too. */
let versions: ReadonlyArray<string> = ["."];
let delivered = 1;
let agentEdits = 0;
let personEdits = 0;
let hasReloaded = false;

/** The etag on record, and the versions whose every change the agent was shown or made. */
let known: string | null = null;
let understood: ReadonlyArray<string> = [];
/** The version the agent's stream showed when it sent its edit, while that is under way. */
let sentFrom = 0;

let step: "idle" | "asking" | "sending" | "deleted" = "idle";
let deleted = "";

const current = () => versions.at(-1) ?? "";
const onShow = () => versions[delivered - 1] ?? "";
const hasArrived = () => delivered === versions.length;

// The stream brings a change within the time of a request. Only the finding lets one
// reach the host unseen while the delete is under way.
export const personChanges = () => {
  if (
    personEdits === 1 ||
    step === "deleted" ||
    (step === "sending" && variant !== "writesBetween")
  ) {
    return;
  }
  personEdits += 1;
  versions = [...versions, `${current()}p`];
};

export const deliver = () => {
  if (!hasArrived()) {
    delivered += 1;
  }
};

export const read = () => {
  if (step !== "idle" || sentFrom !== 0 || known === onShow()) {
    return;
  }
  known = onShow();
  understood = [...understood, onShow()];
};

// An edit of a part that the person does not touch, so the host takes it on any version.
export const agentSends = () => {
  if (step === "idle" && sentFrom === 0 && agentEdits < 1) {
    agentEdits += 1;
    sentFrom = delivered;
  }
};
export const agentHears = () => {
  if (sentFrom === 0) {
    return;
  }
  const before = versions[sentFrom - 1] ?? "";
  const under = current();
  versions = [...versions, `${under}a`];
  if (understood.includes(under)) {
    understood = [...understood, current()];
  }
  const after = { etag: current(), version: versions.length };
  known =
    variant === "countsAnyEdit" && known === before
      ? after.etag
      : documentAfter(known, { etag: before, version: sentFrom }, after);
  sentFrom = 0;
};

// notebook_save with the decision to reload: the file someone wrote becomes the document.
export const saveReloads = () => {
  if (step !== "idle" || sentFrom !== 0 || hasReloaded || !hasArrived()) {
    return;
  }
  hasReloaded = true;
  const before = { etag: current(), version: versions.length };
  versions = [...versions, `${current()}f`];
  if (variant === "countsASave") {
    const after = { etag: current(), version: versions.length };
    known = documentAfter(known, before, after);
  }
};

const isCurrent = () => known !== null && onShow() === known && hasArrived();

// notebook_delete: the check, the person's answer, the check again, and the request.
export const asks = () => {
  if (step !== "idle" || sentFrom !== 0 || !hasArrived()) {
    return;
  }
  if (isCurrent() || variant === "skipsCheck") {
    step = "asking";
  }
};
export const personAgrees = () => {
  if (step !== "asking") {
    return;
  }
  const isChecked = variant !== "asksOnce" && variant !== "skipsCheck";
  if (isChecked && !hasArrived()) {
    return;
  }
  step = isCurrent() || !isChecked ? "sending" : "idle";
};
export const hostDeletes = () => {
  if (step === "sending") {
    step = "deleted";
    deleted = current();
  }
};

// Rules

/** A deleted notebook holds no change that the agent neither made nor was shown. */
export const deletesOnlyWhatItKnows = () =>
  step !== "deleted" || understood.includes(deleted);

export const stops = () => {
  if (step === "idle" || step === "deleted") {
    process.exit();
  }
};
