/**
 * Code typed into a notebook cell of the web app, from the keystroke until the host has
 * it or the person lets it go.
 *
 * `DraftEdits` decides what happens to a draft, and the spec calls it as the Notebook
 * view does. The host checks an edit's etag against the cell and applies it at once. The
 * tab shows a revision its stream brought, the answer to an edit reaches it later or
 * never, and a reload forgets everything but what the tab stored. An edit that was out
 * goes out again as it was, which the host answers once, and its cell stays locked. The
 * provider that holds the drafts can also start again in the same page. Code
 * typed after the answer starts from the page's own revision, also while the stream is
 * behind. The peer is anyone
 * else on the cell, such as a second tab, whose drafts this one does not show in its cells.
 *
 * @covers apps/@mori-web/src/views/notebook/DraftEdits.ts#typed ef0d6b15d4ff3a36
 * @covers apps/@mori-web/src/views/notebook/DraftEdits.ts#baseOf 4f1213bc345e806d
 * @covers apps/@mori-web/src/views/notebook/DraftEdits.ts#refused 3fe5fbca6894c981
 * @covers apps/@mori-web/src/views/notebook/DraftEdits.ts#landed f2d5c2bac887c008
 * @covers apps/@mori-web/src/views/notebook/Sent.ts#known 59e7f627d05dcf1f
 * @covers apps/@mori-web/src/views/notebook/Sent.ts#isSending 1e523f278a801bba
 * @covers apps/@mori-web/src/views/notebook/NotebookView.ts#NotebookViewUpdate c5a1b2af7ccec277
 * @covers apps/@mori-web/src/views/notebook/Drafts.ts#StoreDrafts 2d965f9ea04e42b8
 * @covers apps/@mori-web/src/views/notebook/Drafts.ts#Drafts c875bd4d056d305e
 * @covers apps/@mori-web/src/views/notebook/DraftTabs.ts#session 1df20a07151285d6
 * @covers apps/@mori-web/src/views/notebook/NotebookView.ts#NotebookViewUpdate.run 924af8711e79aa23
 * @bounds one tab, one cell, two texts typed one after the other, one edit and one change of settings by a peer, one reload or one more start of the provider in the page
 * @omits The drafts of closed tabs, which `DraftTabs.tla.ts` covers.
 * @omits A crash between a keystroke and its storage, which run in one task. A host's restart, which gives cells new ids: `Drafts.test.ts` checks which cell each draft finds. Deleting the cell, which keeps the draft and offers it back.
 * @omits Cells whose code runs while it is typed, whose drafts `Typing.tla.ts` checks.
 * @mutation forgetsOnReload typedCodeIsKept the tab's storage, so a reload starts without drafts
 * @mutation restoresHistory settledDraftsStayGone `restore: false`, so a reload brings back a draft the router saved with the page's history entry
 * @mutation namesFirstEtag onlyNewCodeConflicts the look at the cell's code in `baseOf`, so a change of the cell's settings refuses the draft
 * @mutation namesShownEtag nobodyIsOverwrittenUnseen the origin's etag in `baseOf`, so an edit replaces whatever the page shows
 * @mutation keepsSentDraft settledDraftsStayGone the drop of a draft whose answer was lost once the stream shows its code
 * @mutation typesOverOldCode onlyNewCodeConflicts the page's own revision in `known`, so code typed right after an answer is refused for the page's own edit
 * @mutation unlocksOnReload typedCodeIsKept the lock of a cell whose edit goes out again, whose answer would take what was typed meanwhile
 * @mutation startsFromLoad typedCodeIsKept the read of what the tab keeps as the provider starts, so one that starts a second time in a page has what was done since the page loaded
 * @finding refusedWhileBehind onlyNewCodeConflicts a draft sent before the page shows that someone changed the cell's name or settings is refused. The draft stays, its mark goes once the page shows the change, and running it again lands.
 * @module
 */
import * as DraftEdits from "../src/views/notebook/DraftEdits.ts";

const variant = "none" as
  | "none"
  | "forgetsOnReload"
  | "restoresHistory"
  | "namesFirstEtag"
  | "namesShownEtag"
  | "keepsSentDraft"
  | "typesOverOldCode"
  | "unlocksOnReload"
  | "startsFromLoad"
  | "refusedWhileBehind";

type Code = "start" | "mine" | "more" | "theirs";

/** The cell as the host holds it or the tab shows it. */
interface Cell {
  readonly code: Code;
  readonly hidden: boolean;
}

/** A revision of the cell. */
interface Held {
  readonly cell: Cell;
  readonly version: number;
}

interface Draft extends DraftEdits.Origin {
  readonly code: Code;
}

/** An edit on its way, with what its person knew as they sent it. */
interface Edit extends DraftEdits.Origin {
  readonly code: Code;
  readonly names: string;
  readonly seen: string;
}

const etagOf = (cell: Cell) => cell.code + (cell.hidden ? "/hidden" : "");
const shownAs = (cell: Cell): DraftEdits.Shown => ({
  code: cell.code,
  etag: etagOf(cell),
});

let host: Cell = { code: "start", hidden: false };
/** Counts the changes of the cell, as the document's version does. */
let version = 0;

// What the tab shows, the draft in its memory and storage, and the one the router would
// save with the page's history entry.
let shown: Cell = { code: "start", hidden: false };
let shownVersion = 0;
/** The cell as the page last wrote it, and the version that made. */
let own: Held | null = null;
let draft: Draft | null = null;
let history: Draft | null = null;
/** How often the drafts started again, with the page or in it. */
let starts = 0;

// The code the tab waits on an answer for, the edit still on its way to the host, and
// the answer still on its way back with the cell's etag.
let sending: Code | null = null;
let request: Edit | null = null;
let answer: "none" | "ok" | "stale" = "none";
const nothing: Held = { cell: { code: "start", hidden: false }, version: 0 };
let answered = nothing;
/** Whether a page that loaded again waits for the edit of the one before. */
let resumed = false;

// For the rules: the code the person typed until the host has it or they discard it, the
// texts the host had, and what went wrong.
let wanted: Code | null = null;
let reached: ReadonlySet<Code> = new Set<Code>(["start"]);
let overwroteUnseen = false;
let falseConflict = false;

/** known in Sent.ts */
const known = (): Cell =>
  own !== null && own.version > shownVersion && variant !== "typesOverOldCode"
    ? own.cell
    : shown;

const isLocked = () => sending !== null && !(variant === "unlocksOnReload" && resumed);

const keep = (origin: DraftEdits.Origin | undefined, code: Code) => {
  draft = origin === undefined ? null : { ...origin, code };
};

// UpdatedDraft in NotebookView. A cell is locked in every pane while its edit is out.
export const type = (code: "mine" | "more") => {
  if (reached.has(code) || draft?.code === code || isLocked()) {
    return;
  }
  keep(DraftEdits.typed(draft ?? undefined, shownAs(known()), code), code);
  wanted = code;
  if (variant === "restoresHistory") {
    history = draft;
  }
};

// PressedDiscardShortcut
export const discard = () => {
  if (draft === null || isLocked()) {
    return;
  }
  draft = null;
  wanted = null;
};

// run() in NotebookView
export const send = () => {
  if (draft === null || sending !== null || request !== null) {
    return;
  }
  const names =
    variant === "namesFirstEtag"
      ? draft.base
      : variant === "namesShownEtag"
        ? etagOf(known())
        : DraftEdits.baseOf(draft, shownAs(known()));
  sending = draft.code;
  request = { ...draft, names, seen: etagOf(known()) };
};

// The host applies the edit if the cell still has the etag it names.
export const arrive = () => {
  const edit = request;
  if (edit === null) {
    return;
  }
  request = null;
  if (edit.names !== etagOf(host)) {
    // A page that wrote the cell last is refused for its own change.
    falseConflict ||=
      own?.version === version ||
      (edit.from === host.code &&
        (edit.seen === etagOf(host) || variant === "refusedWhileBehind"));
    answer = "stale";
    answered = { cell: host, version };
    return;
  }
  // Another's code is replaced only by a person who was told, and whose page shows it.
  overwroteUnseen ||=
    edit.from !== host.code && !(edit.conflict && edit.seen === etagOf(host));
  // A document keeps its version while its content stays the same.
  version += host.code === edit.code ? 0 : 1;
  host = { ...host, code: edit.code };
  reached = new Set([...reached, edit.code]);
  if (wanted === edit.code) {
    wanted = null;
  }
  answer = "ok";
  answered = { cell: host, version };
};

// SucceededWrite and FailedChange in Sent.ts
export const respond = () => {
  if (sending === null || answer === "none") {
    return;
  }
  const accepted = answer === "ok";
  sending = null;
  answer = "none";
  resumed = false;
  if (accepted) {
    own = answered.version > shownVersion ? answered : null;
    draft = null;
  } else if (draft !== null) {
    draft = {
      ...DraftEdits.refused(draft, etagOf(answered.cell)),
      code: draft.code,
    };
  }
  answered = nothing;
};

// The host took the edit and its answer never comes. The page says so and keeps the draft.
export const lose = () => {
  if (answer === "ok") {
    sending = null;
    answer = "none";
    answered = nothing;
    resumed = false;
  }
};

const settle = () => {
  if (
    draft !== null &&
    variant !== "keepsSentDraft" &&
    DraftEdits.landed(draft, shownAs(shown))
  ) {
    draft = null;
  }
};

// ChangedNotebook: the stream shows the cell as it is, and a draft the host has goes.
export const observe = () => {
  if (shownVersion === version) {
    return;
  }
  shown = host;
  shownVersion = version;
  own = null;
  settle();
};

export const peerEdits = () => {
  if (!reached.has("theirs")) {
    host = { ...host, code: "theirs" };
    version += 1;
    reached = new Set([...reached, "theirs"]);
  }
};

// Someone hides the cell's code, which gives it a new etag.
export const hide = () => {
  if (host.hidden) {
    return;
  }
  host = { ...host, hidden: true };
  version += 1;
};

/** The drafts start from `kept`, and the notebook opens again. */
const start = (kept: Draft | null) => {
  draft = kept;
  resumed = sending !== null;
  shown = host;
  shownVersion = version;
  own = null;
  settle();
};

// The browser loads the page again. An edit that was out goes out once more under its key,
// so its answer comes to this page.
export const reload = () => {
  if (starts >= 1) {
    return;
  }
  starts += 1;
  start(
    variant === "forgetsOnReload"
      ? null
      : variant === "restoresHistory"
        ? (draft ?? history)
        : draft,
  );
};

// The app takes the documents away and mounts them again in the same page, which had no
// draft as it loaded.
export const startsAgain = () => {
  if (starts >= 1) {
    return;
  }
  starts += 1;
  start(variant === "startsFromLoad" ? null : draft);
};

// A page with no unsent code and no edit on its way can stay as it is.
export const rests = () => {
  if (draft === null && sending === null && request === null) {
    process.exit();
  }
};

// Rules

/** Typed code is in its tab until the host had it or the person discarded it. */
export const typedCodeIsKept = () => wanted === null || draft?.code === wanted;

/** Nobody's code is replaced by a person who was not told that the cell had changed. */
export const nobodyIsOverwrittenUnseen = () => !overwroteUnseen;

/** On a page that shows the cell as it is, only someone else's code refuses a draft. */
export const onlyNewCodeConflicts = () => !falseConflict;

/** A discarded draft stays gone, and so does one whose code the page shows. */
export const settledDraftsStayGone = () =>
  draft === null ||
  ((draft.code === wanted || reached.has(draft.code)) && draft.code !== shown.code);
