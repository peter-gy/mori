/**
 * Edits and undos of one cell by an agent whose calls overlap, beside a person who edits
 * it too, as @mori/agent's handlers send them.
 *
 * A call waits for the agent's stream, names the revision it replaces, fills in what the
 * change leaves out from the cell the stream shows, and sends the whole cell. The host
 * takes it when the cell is still at that revision. The stream delivers every version in
 * order and may trail the host by any number of them. An etag names content, so a cell
 * that returns to an earlier content has its earlier etag again.
 *
 * `pinned`, `moved`, `reached` and `after` are the shipped functions.
 *
 * @covers packages/@mori-agent/src/internal/revisions.ts c59d40e5fe53c870
 * @covers packages/@mori-agent/src/Handlers.ts#applyCells a455b5e59b0e43b6
 * @covers packages/@mori-agent/src/Handlers.ts#caughtUp 5fc3edffaeec60a7
 * @covers packages/@mori-agent/src/Handlers.ts#layer.open b609d56517aa292b
 * @covers packages/@mori-agent/src/Handlers.ts#isDone 004b90ea99aececb
 * @covers packages/@mori-agent/src/Handlers.ts#rebased f71dce46c3caa7ce
 * @covers packages/@mori-agent/src/Undo.ts#cells 68b615c27c60b54d
 * @covers packages/@mori-clients/src/Edit.ts#compile.replace 96f5e1439be3d9d9
 * @bounds two overlapping calls, two edits of the agent, one edit of a person
 * @omits the cell order, whose etag follows the same rule, a cell that is created, which
 *   RepeatedCreate.tla.ts covers, and the etag of the whole document, which
 *   NotebookDelete.tla.ts covers
 * @mutation dropsUndoBase undoPutsBackWhatItsCallReplaced An undo names what its call left, so it does not replace what a person wrote since.
 * @mutation dropsRevisionCheck undoPutsBackWhatItsCallReplaced A call refuses a cell the stream shows at another revision, so its undo gives back nothing older.
 * @mutation fillsInAnyRevision keepsWhatItLeavesOut The planner refuses to fill in what a change leaves out from another revision, also without that check.
 * @mutation pinsWhatTheStreamShows replacesOnlyWhatTheAgentKnew A change names the revision the agent read, not the one on show.
 * @mutation dropsCatchUp refusesOnlyForSomeoneElse A call waits for the version the agent knows of, so its own edit is no conflict.
 * @mutation dropsReadCatchUp readShowsTheAgentsOwnEdits A read waits for the version the agent knows of, so it never shows a notebook from before the agent's edit.
 * @module
 */
import type { Change } from "@mori/clients/Edit";
import { after, moved, pinned, reached } from "../src/internal/revisions.ts";
import type { Known, Shown } from "../src/internal/revisions.ts";

const variant = "none" as
  | "none"
  | "dropsUndoBase"
  | "dropsRevisionCheck"
  | "fillsInAnyRevision"
  | "pinsWhatTheStreamShows"
  | "dropsCatchUp"
  | "dropsReadCatchUp";

type Call = "a" | "b";
type Part = "whole" | "name";
type Kind = Part | "undo";

const editLimit = 2;

/**
 * Every version of the cell, oldest first, as `code/name`, which is its etag too. The last
 * one is current.
 */
let history: ReadonlyArray<string> = ["c0/n0"];
/** How many versions the agent's stream has delivered. */
let delivered = 1;
let personEdited = false;

/** The etag and the document version the agent has on record. */
let etag = "";
let version = 0;
/** The contents the agent read or wrote itself. */
let knew: ReadonlyArray<string> = [];
let edits = 0;

/** A call on its way. `taken` is the version the host made of it, or 0 before that. */
interface Sent {
  readonly kind: Kind;
  /** The part it names, which an undo takes from the edit it undoes. */
  readonly part: Part;
  readonly base: string;
  readonly was: string;
  readonly content: string;
  readonly taken: number;
}
const none: Sent = {
  kind: "whole",
  part: "whole",
  base: "",
  was: "",
  content: "",
  taken: 0,
};
interface Calls {
  readonly a: Sent;
  readonly b: Sent;
}
let calls: Calls = { a: none, b: none };

/** The undo of the last answered edit: the parts it gives back, and what they replace. */
interface Undo {
  readonly part: Part;
  readonly was: string;
  readonly left: string;
}
let undo: Undo = { part: "whole", was: "", left: "" };

// Observations for the rules.
/** Whether the agent lost track of an edit: its call was cut off, or its stream stalled. */
let unheard = false;
let broken: "" | "unknown" | "older" | "undo" | "itself" | "past" = "";

const current = () => history.at(-1) ?? "";
const onShow = () => history[delivered - 1] ?? "";
const codeOf = (content: string) => content.split("/")[0] ?? "";
const nameOf = (content: string) => content.split("/")[1] ?? "";
const idle = (call: Call) => calls[call].base === "";
const put = (call: Call, sent: Sent): Calls =>
  call === "a" ? { a: sent, b: calls.b } : { a: calls.a, b: sent };
const settled = () => idle("a") && idle("b");

const shown = (content: string, at: number): Shown => ({
  cells: new Map([["tax", { etag: content }]]),
  document: { etag: "", order: ["tax"], order_etag: "o", version: at },
});
const known = (): Known => ({
  cells: etag === "" ? {} : { tax: etag },
  parameters: {},
  order: null,
  version,
  document: null,
});

/** The change a call asks for, with the parts it names. */
const changeOf = (kind: Kind): Change => {
  if (kind === "whole") {
    return {
      kind: "replace_cell",
      cell: { id: "tax", code: `c${edits + 1}`, name: "n1" },
    };
  }
  if (kind === "name") {
    return { kind: "replace_cell", cell: { id: "tax", name: "n2" } };
  }
  // Undo.cells: the parts the change named, under the etag the host answered.
  const cell =
    undo.part === "whole"
      ? { id: "tax", code: codeOf(undo.was), name: nameOf(undo.was) }
      : { id: "tax", name: nameOf(undo.was) };
  return variant === "dropsUndoBase"
    ? { kind: "replace_cell", cell }
    : { kind: "replace_cell", cell, base_etag: undo.left };
};

export const personEdits = () => {
  if (personEdited) {
    return;
  }
  personEdited = true;
  history = [...history, `c9/${nameOf(current())}`];
};

/** The stream reconnects and resumes until it has delivered everything. */
export const deliver = () => {
  if (delivered < history.length) {
    delivered += 1;
  }
};

const learn = (content: string) => {
  if (!knew.includes(content)) {
    knew = [...knew, content];
  }
};

// notebook_read (`cells`), after `open` waited for the version the agent knows of. The
// wait gives up in the end, and the read then goes on with an older notebook.
export const read = (inTime: boolean) => {
  const isReached = reached(shown(onShow(), delivered), known());
  if (
    (variant === "dropsReadCatchUp" ? !inTime : inTime !== isReached) ||
    (etag === onShow() && version === delivered)
  ) {
    return;
  }
  if (version > delivered) {
    unheard = true;
    broken = broken === "" && inTime ? "past" : broken;
  }
  etag = onShow();
  version = delivered;
  learn(onShow());
};

// `caughtUp` and `applyCells` up to the request.
export const send = (call: Call, kind: Kind, inTime: boolean) => {
  const state = shown(onShow(), delivered);
  if (
    !idle(call) ||
    // The calls are alike, so the second one only ever joins the first.
    (call === "b" && idle("a")) ||
    edits >= editLimit ||
    (kind === "undo" && undo.left === "") ||
    (variant === "dropsCatchUp" ? !inTime : inTime !== reached(state, known()))
  ) {
    return;
  }
  const asked = changeOf(kind);
  const changes: ReadonlyArray<Change> =
    variant === "pinsWhatTheStreamShows" &&
    asked.kind === "replace_cell" &&
    kind !== "undo"
      ? [{ ...asked, base_etag: onShow() }]
      : pinned(known(), [asked]);
  const change = changes[0];
  // CellEdit.plan refuses a cell the agent has not read.
  if (change?.kind !== "replace_cell" || change.base_etag === undefined) {
    return;
  }
  // CellEdit.plan: a replacement keeps what the change leaves out.
  const { code, name } = change.cell;
  const content = `${code ?? codeOf(onShow())}/${name ?? nameOf(onShow())}`;
  // isDone: a cell that already is as the change makes it is replaced with the same.
  const isMoved = moved(state, changes) !== undefined;
  const isDone = isMoved && content === onShow();
  const isFilledIn = code === undefined || name === undefined;
  const isChecked =
    variant !== "dropsRevisionCheck" &&
    !(variant === "fillsInAnyRevision" && isFilledIn);
  if (isMoved && !isDone && isChecked) {
    const others = personEdited || unheard || !settled() || kind === "undo";
    broken = broken === "" && inTime && !others ? "itself" : broken;
    return;
  }
  // CellEdit.plan names both revisions when it filled something in, which no host takes.
  if (isMoved && !isDone && isFilledIn && variant !== "fillsInAnyRevision") {
    return;
  }
  edits += 1;
  calls = put(call, {
    kind,
    part: kind === "undo" ? undo.part : kind,
    base: isDone ? onShow() : change.base_etag,
    was: onShow(),
    content,
    taken: 0,
  });
};

/** What taking `sent` breaks, which replaces the current content. */
const breaks = ({ kind, was, content }: Sent) => {
  // Replacing a cell with the same takes nothing from anyone.
  if (content === current()) {
    return "";
  }
  if (kind === "undo") {
    return current() === undo.left && content === undo.was ? "" : "undo";
  }
  if (!knew.includes(current())) {
    return "unknown";
  }
  if (kind === "name" && codeOf(content) !== codeOf(current())) {
    return "older";
  }
  // The call's own undo would put back `was`.
  return was === current() ? "" : "undo";
};

/** The host answers. Document.apply takes the cell at the revision a change names. */
export const take = (call: Call) => {
  const sent = calls[call];
  if (idle(call) || sent.taken !== 0) {
    return;
  }
  // The client goes on with an edit that is already there, whatever it names.
  if (current() !== sent.base && current() !== sent.content) {
    calls = put(call, none);
    return;
  }
  broken = broken === "" ? breaks(sent) : broken;
  if (sent.content !== current()) {
    history = [...history, sent.content];
  }
  calls = put(call, { ...sent, taken: history.length });
};

/** The answer arrives. The agent records it with `after`, and gets the undo. */
export const hear = (call: Call) => {
  const { kind, part, was, content, taken } = calls[call];
  if (idle(call) || taken === 0) {
    return;
  }
  const next = after(known(), {
    state: shown(was, 0),
    changes: [changeOf(part)],
    sent: [{ kind: "replace_cell", cell: { id: "tax" } }],
    response: {
      cells: { tax: { etag: content } },
      document: { etag: "", order: ["tax"], order_etag: "o", version: taken },
    },
  });
  etag = next.cells.tax ?? "";
  version = next.version;
  learn(content);
  if (kind !== "undo") {
    undo = { part, was, left: content };
  }
  calls = put(call, none);
};

// The client cancels the call, or its answer is lost, so the agent records nothing.
export const lose = (call: Call) => {
  if (idle(call) || calls[call].taken === 0) {
    return;
  }
  unheard = true;
  calls = put(call, none);
};

// Rules

/** An edit replaces only a cell whose code the agent read or wrote. */
export const replacesOnlyWhatTheAgentKnew = () => broken !== "unknown";

/** A change keeps what it leaves out as the cell had it when the host took the change. */
export const keepsWhatItLeavesOut = () => broken !== "older";

/** An undo replaces exactly what its call left, with exactly what its call replaced. */
export const undoPutsBackWhatItsCallReplaced = () => broken !== "undo";

/**
 * An agent that heard of every edit it made is refused only for what someone else did. An
 * undo is refused after a later edit of the agent too, since that changed the cell.
 */
export const refusesOnlyForSomeoneElse = () => broken !== "itself";

/** A read shows every edit a reply told the agent of. */
export const readShowsTheAgentsOwnEdits = () => broken !== "past";

/** Every step uses something up, so a call that could not end would be a deadlock. */
export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
