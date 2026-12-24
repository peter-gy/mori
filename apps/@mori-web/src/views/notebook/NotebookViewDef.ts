/**
 * The notebook view's definition: its Model, its messages, and the code it sent for
 * cells. Code typed and not sent lives in `Drafts.ts`, which outlives the view.
 * `NotebookView.ts` gives it its `update` and `view`, and `CellView.ts` draws each cell.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as EditPlan from "@mori/clients/Edit";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  AfterglowFields,
  ChangedNotebook,
  TouchedCells,
  resultsOf,
} from "../../components/Afterglow.ts";
import { ScratchRequest, isLeft } from "../database/ScratchResult.ts";
import type * as CellOrder from "./CellOrder.ts";
import { Draft, Drafts } from "./Drafts.ts";

/**
 * Code this view sent for a cell, from the edit until the stream shows it.
 *
 * `Sending` waits for the host to take the code and admit its run, and `Accepted` for
 * the stream to catch up with the revision the code became.
 */
export const Submission = Schema.Union([
  Schema.TaggedStruct("Sending", { code: Schema.String }),
  Schema.TaggedStruct("Accepted", {
    code: Schema.String,
    etag: Schema.String,
    version: Schema.Number,
  }),
]);
export type Submission = typeof Submission.Type;

/** What the view holds for one cell beside the host's record. */
export interface Held {
  readonly draft: Draft | undefined;
  readonly submission: Submission | undefined;
}

export const LivePreview = Schema.Struct({
  cell: Schema.String,
  code: Schema.String,
  revision: Schema.Number,
  output: Schema.NullOr(Snapshot.Media),
  error: Schema.NullOr(Schema.String),
});
export type LivePreview = typeof LivePreview.Type;

/**
 * A quiet note at the foot of the notebook that offers a way back: a deleted cell
 * that can be restored, or a move the host refused that can be tried again.
 */
export const Notice = Schema.Union([
  Schema.TaggedStruct("Deleted", {
    cell: EditPlan.NewCell,
    label: Schema.String,
    /** The cell's index in the host's order when it was deleted. */
    index: Schema.Number,
    /** The code typed into the cell and not sent, which an undo brings back too. */
    draft: Schema.NullOr(Draft),
  }),
  Schema.TaggedStruct("Unmoved", {
    cell: Schema.String,
    label: Schema.String,
    /** The cell the move placed it after, or null for first. */
    after: Schema.NullOr(Schema.String),
    /** Set when another client changed the order first. */
    conflict: Schema.Boolean,
  }),
]);
export type Notice = typeof Notice.Type;

const Lift: Schema.Codec<CellOrder.Lift> = Schema.Struct({
  cell: Schema.String,
  from: Schema.Number,
  to: Schema.Number,
  order: Schema.Array(Schema.String),
  base: Schema.NullOr(Schema.String),
  via: Schema.Literals(["pointer", "keyboard"]),
});

const PendingOrder: Schema.Codec<CellOrder.Pending> = Schema.Struct({
  cell: Schema.String,
  order: Schema.Array(Schema.String),
  accepted: Schema.NullOr(Schema.Number),
  queue: Schema.Array(
    Schema.Struct({ cell: Schema.String, after: Schema.NullOr(Schema.String) }),
  ),
});

export const NotebookViewMessage = UiSchema.TaggedEnum({
  ClickedCell: { cell: Schema.String },
  SelectedProducer: { cell: Schema.String },
  UpdatedDraft: { cell: Schema.String, code: Schema.String },
  PressedRunShortcut: { cell: Schema.String },
  RanSql: { cell: Schema.String, selection: Schema.String },
  ToggledLivePreview: { cell: Schema.String },
  ResolvedLivePreview: { revision: Schema.Number, output: Snapshot.Media },
  RejectedLivePreview: { revision: Schema.Number, error: Notebook.OperationFailed },
  AcceptedSelection: { cell: Schema.String, run: Schema.String },
  RejectedSelection: { cell: Schema.String, error: Notebook.OperationFailed },
  DismissedSelection: { cell: Schema.String },
  CancelledRun: { run: Schema.String },
  CollapsedCell: {},
  PressedDiscardShortcut: { cell: Schema.String },
  PressedRun: { cell: Schema.String },
  RequestedOpenCellMenu: { cell: Schema.String },
  RequestedCloseCellMenu: {},
  PickedCellMenuAction: { cell: Schema.String, action: Schema.String },
  RequestedOpenCellContextMenu: { cell: Schema.String },
  RequestedCloseCellContextMenu: {},
  PickedCellContextMenuAction: { action: Schema.String },
  PressedCellShortcut: {
    cell: Schema.String,
    action: Schema.String,
    /** The control the key was pressed on, which keeps focus after a move. */
    on: Schema.Literals(["handle", "name"]),
  },
  ClickedHandle: { cell: Schema.String },
  PressedHandleKey: { cell: Schema.String, key: Schema.String },
  BlurredHandle: { cell: Schema.String },
  LiftedCell: { cell: Schema.String },
  DroppedCell: { cell: Schema.String, to: Schema.Number },
  CancelledCellDrag: { cell: Schema.String },
  AcceptedMove: { cell: Schema.String, accepted: Notebook.Accepted },
  FailedMove: { cell: Schema.String, error: Notebook.OperationFailed },
  ClickedRetryMove: {},
  AcceptedDelete: {
    cell: Schema.String,
    /** The cell as an undo restores it, or null when the host withholds its code. */
    restore: Schema.NullOr(EditPlan.NewCell),
    label: Schema.String,
    index: Schema.Number,
    accepted: Notebook.Accepted,
  },
  ClickedUndoDelete: {},
  SucceededUndoDelete: {
    cell: Schema.String,
    draft: Schema.NullOr(Draft),
    accepted: Notebook.Accepted,
  },
  ClickedRestoreDraft: { cell: Schema.String },
  ClickedDiscardDraft: { cell: Schema.String },
  DismissedNotice: {},
  CompletedWaitBeforeNoticeExpires: { notice: Schema.Number },
  ClickedAddCell: { index: Schema.NullOr(Schema.Number) },
  UpdatedCellName: { value: Schema.String },
  SubmittedCellName: {},
  CancelledCellRename: {},
  ClickedShowOutput: { cell: Schema.String },
  ClickedCode: { cell: Schema.String, show: Schema.Boolean },
  ClickedAllCode: { show: Schema.Boolean },
  SucceededCopyCode: { label: Schema.String },
  FailedCopyCode: { message: Schema.String },
  ApproachedCells: { cells: Schema.Array(Schema.String) },
  SucceededSubmit: { cell: Schema.String, submitted: Notebook.Submitted },
  AcceptedStructure: { accepted: Notebook.Accepted },
  SucceededCreate: { cell: Schema.String, accepted: Notebook.Accepted },
  ChangedNotebook,
  TouchedCells,
  SucceededSave: { etag: Schema.String },
  ClickedDownloadOutput: { id: Schema.String, revision: Schema.String },
  FailedSubmit: { cell: Schema.String, error: Notebook.OperationFailed },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
  FailedOperation: { error: Notebook.OperationFailed },
});
export type NotebookViewMessage = typeof NotebookViewMessage.Type;

export const NotebookViewDef = Html.component({
  name: "NotebookView",
  props: View.Props,
  // A gesture, an edit or a move in flight, or a timed notice depends on work that Back
  // doesn't restart, so none of them is saved.
  restore: (model) => ({
    ...model,
    submissions: new Map(),
    selections: new Map(
      [...model.selections].filter(([, request]) => !isLeft(request)),
    ),
    livePreview: null,
    menu: null,
    context: null,
    lifted: null,
    pending: null,
    notice: null,
    renaming: null,
    written: null,
  }),
  model: Schema.Struct({
    submissions: Schema.ReadonlyMap(Schema.String, Submission),
    selections: Schema.ReadonlyMap(Schema.String, ScratchRequest),
    livePreview: Schema.NullOr(LivePreview),
    previewRevision: Schema.Number,
    expanded: Schema.NullOr(Schema.String),
    /** The cell whose action menu is open. */
    menu: Schema.NullOr(Schema.String),
    /** The cell whose context menu is open. */
    context: Schema.NullOr(Schema.String),
    /** Cells past the first `eagerCells` that came near enough to edit. */
    near: Schema.ReadonlySet(Schema.String),
    /** The cell a pointer or the keyboard picked up. */
    lifted: Schema.NullOr(Lift),
    /**
     * The document version this view's last edit gave, or null before one. Until the
     * stream shows it, a cell the view just added looks like one that was deleted.
     */
    written: Schema.NullOr(Schema.Number),
    /** The order shown while a move waits for the host. */
    pending: Schema.NullOr(PendingOrder),
    /** What the live region last said about a move or a deletion. */
    announcement: Schema.String,
    notice: Schema.NullOr(Notice),
    /** Counts notices, so an expiry only closes the notice it was started for. */
    notices: Schema.Number,
    /** The cell whose name is being edited, and the name typed so far. */
    renaming: Schema.NullOr(
      Schema.Struct({ cell: Schema.String, value: Schema.String }),
    ),
    /** Cells whose output is collapsed in this view. */
    folded: Schema.ReadonlySet(Schema.String),
    /** Code shown (`true`) or hidden (`false`) in this view, by cell. */
    code: Schema.ReadonlyMap(Schema.String, Schema.Boolean),
    ...AfterglowFields,
  }),
  message: NotebookViewMessage,
  events: View.Events,
  reads: { drafts: Drafts },
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
      dropPrevious: true,
      onChange: (result) =>
        NotebookViewMessage.ChangedNotebook({ results: resultsOf(result) }),
    },
    catalog: {
      query: Notebook.SqlCatalog,
      args: ({ props, queries }) =>
        Notebook.catalogArgs(View.target(props), Notebook.ready(queries.notebook)),
      restore: false,
    },
  },
});

/** The handle that moves a cell, for returning focus to it after a move. */
export const CellHandle = Html.ref("CellHandle", "button");

/** The button that names a cell, for returning focus to it after a rename or move. */
export const CellName = Html.ref("CellName", "button");

/** The field that renames a cell. */
export const CellNameInput = Html.ref("CellNameInput", "input");

export const snapshotOf = (
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, Notebook.Disconnected>,
) => (AsyncResult.isSuccess(result) ? result.value : Snapshot.empty);

/** Whether the view waits for the host to take a cell's code and admit its run. */
export const isSending = (submission: Submission | undefined) =>
  submission !== undefined && submission._tag === "Sending";

/** The etag of the revision an edit wrote, while the stream still shows an earlier one. */
export const aheadOf = (cell: Snapshot.Cell, submission: Submission | undefined) =>
  submission === undefined ||
  submission._tag === "Sending" ||
  cell.version >= submission.version
    ? undefined
    : submission.etag;

/** The code the editor shows: what was typed, then what was sent, then the host's. */
export const shownCode = (cell: Snapshot.Cell, { draft, submission }: Held) =>
  draft?.code ??
  (submission !== undefined &&
  (submission._tag === "Sending" || aheadOf(cell, submission) !== undefined)
    ? submission.code
    : (cell.code ?? ""));

/** The run of `cell` that is still going, if any. */
export const activeRun = (
  snapshot: Snapshot.Snapshot,
  cell: string,
  selection: ScratchRequest | undefined,
) =>
  snapshot.runs.find(
    (run) =>
      run.status !== "completed" &&
      ((selection?.kind === "accepted" && run.id === selection.run) ||
        run.cells.includes(cell) ||
        snapshot.executions.some(
          (execution) => execution.run === run.id && execution.cell === cell,
        )),
  );
