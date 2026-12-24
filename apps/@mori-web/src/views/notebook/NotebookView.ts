/**
 * The notebook as a document: what each cell produced, with its code to read, edit
 * and run in place.
 *
 * A cell's output reads first. Cells with hidden source and cells displaying prose,
 * HTML or images reveal their available code on selection or edit, and the eye in a
 * cell's toolbar shows or hides any cell's code, as `CodeVisibility.ts` describes. A
 * cell showing a bare value ordinarily keeps its definition beside it. The code is
 * highlighted in its language as it is typed. `CellView.ts` draws each cell and its
 * actions, which a toolbar, a menu and a right click offer.
 *
 * A draft remembers the cell's etag from the keystroke that started it, and its edit
 * names that etag, so a change another client made while it was typed fails with
 * `412` instead of being overwritten. The draft is kept, rebased on the etag the host
 * reported, and marked, so running it again replaces theirs on purpose. Drafts live in
 * `Drafts.ts`, beside the views. When another client deletes a cell that has one, a
 * notice offers to add it back.
 *
 * An edited cell submits its run with the cell etag the edit returned. The host
 * admits the run before the view requests a save, which can change cell revisions.
 * The sent code stays visible until the stream catches up. While the edit or run request
 * is pending, the view keeps the Run control disabled. A cell whose source sets
 * parameters, as its host declares in `mori.syntax`, has controls that edit each
 * literal and can run the accepted revision. A cell with SQL opens in the SQL editor,
 * which completes, comments, and runs the SQL inside the span the host declared.
 *
 * Cells move by dragging their handle, from the keyboard, or from their menu. The new
 * order shows at once and is sent as one `set_order` against the order etag the move
 * started from, as `CellOrder.ts` describes. When the host refuses it, the cells slide
 * back and a notice offers to try again. A deleted cell can be restored from the
 * notice that follows.
 *
 * A cell waiting at Python's `input()` shows its prompt where the console reached it,
 * with a field to answer when the notebook permits `input.reply`.
 *
 * While the stream catches up after a lost connection or a reset, the view shows the
 * notebook as it last was. People can go on typing, and what would reach the host waits.
 *
 * @module
 */
import { Command, Component, Mount } from "effect/ui";
import { ContextMenu, Dialog, ToastProvider } from "effect/ui/kit";
import { HtmlCommand } from "effect/ui/html";
import type { Renderer } from "effect/ui";
import { Button, Icon } from "@mori/design";
import { SrOnly } from "@mori/design/Kit";
import { languageOf } from "@mori/design/Code";
import * as EditPlan from "@mori/clients/Edit";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import * as View from "@mori/view/View";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  agentCalls,
  glowOf,
  initial,
  observe,
  touch,
} from "../../components/Afterglow.ts";
import { TrackNear } from "@mori/render/Approach";
import { failure, notice as toast } from "../../components/Notice.ts";
import {
  SaveDecisionProvider,
  decide,
  overtaken,
} from "../../components/SaveDecision.ts";
import type { ScratchRequest } from "../database/ScratchResult.ts";
import { BindingEditor } from "../inputs/BindingEditor.ts";
import { InputPrompt } from "../inputs/InputPrompt.ts";
import { cellActions, isCellAction } from "./CellActions.ts";
import * as CodeVisibility from "./CodeVisibility.ts";
import type { CellActionValue } from "./CellActions.ts";
import * as CellOrder from "./CellOrder.ts";
import {
  CellView,
  MenuEntries,
  contextCell,
  factsOf,
  itemsOf,
  labelOf,
} from "./CellView.ts";
import {
  CellHandle,
  CellName,
  CellNameInput,
  NotebookViewDef,
  NotebookViewMessage,
  activeRun,
  aheadOf,
  isSending,
  shownCode,
  snapshotOf,
} from "./NotebookViewDef.ts";
import type { LivePreview, Notice, Submission } from "./NotebookViewDef.ts";
import * as DraftEdits from "./DraftEdits.ts";
import * as Drafts from "./Drafts.ts";
import { SortCells } from "./SortCells.ts";
import "./notebook.css";

/**
 * How many leading cells always mount their editor. Later cells show their code as
 * plain text until they come near the visible part of the pane, so a long notebook
 * mounts editors and highlighting only for the cells someone reaches.
 */
const eagerCells = 24;

/** Waits while a notice stays up, then reports which notice it was. */
export const WaitBeforeNoticeExpires = Command.make(
  "WaitBeforeNoticeExpires",
  { args: { notice: Schema.Number } },
  () => Effect.sleep("10 seconds"),
);

type Submissions = ReadonlyMap<string, Submission>;

const withSubmission = (
  submissions: Submissions,
  cell: string,
  submission: Submission,
): Submissions => new Map(submissions).set(cell, submission);

const withoutSubmission = (submissions: Submissions, cell: string): Submissions => {
  const next = new Map(submissions);
  next.delete(cell);

  return next;
};

const toggled = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(id)) {
    next.add(id);
  }
  return next;
};

/** The submissions the stream has not caught up with. */
const settled = (
  submissions: Submissions,
  snapshot: Snapshot.Snapshot,
): Submissions => {
  if (snapshot.phase !== "live" || submissions.size === 0) {
    return submissions;
  }

  return new Map(
    [...submissions].filter(([id, submission]) => {
      const cell = Snapshot.cell(snapshot, id);

      return (
        isSending(submission) ||
        (cell !== undefined && aheadOf(cell, submission) !== undefined)
      );
    }),
  );
};

/**
 * A deleted cell as an undo creates it again, with its settings, or null when the host
 * withholds its code, which an undo cannot restore.
 */
const restoreOf = (cell: Snapshot.Cell): EditPlan.NewCell | null =>
  cell.code === null
    ? null
    : {
        id: cell.id,
        code: cell.code,
        name: cell.name,
        config: {
          column: cell.config.column,
          disabled: cell.config.disabled,
          hide_code: cell.config.hideCode,
          expand_output: cell.config.expandOutput,
        },
      };

/** Where a cell created at `index` of `order` goes, as a create's anchor. */
const placedAt = (order: ReadonlyArray<string>, index: number) => {
  const after = order[index - 1];
  const before = order[0];
  return after !== undefined ? { after } : before !== undefined ? { before } : {};
};

const failed = (error: Notebook.OperationFailed) =>
  NotebookViewMessage.FailedOperation({ error });

const focus = <N extends HTMLElement>(ref: Renderer.Ref<N>) =>
  HtmlCommand.Focus.make({ ref }).pipe(Command.asNoop);

/** The control focus returns to after a move: the cell's handle or its name. */
type Refocus = Renderer.Ref<HTMLButtonElement> | undefined;

const NotebookViewUpdate = NotebookViewDef.update(($, message) => {
  const target = View.target($.props);
  const snapshot = snapshotOf($.queries.notebook);
  const permits = (operation: string) => snapshot.operations.includes(operation);
  /** Whether someone may ask for `operation` now, on the notebook as it is on screen. */
  const may = (operation: string) =>
    Notebook.ready($.queries.notebook) !== undefined && permits(operation);
  const drafts = Drafts.of($.reads.drafts, target);
  const keep = (cell: string, draft: Drafts.Draft) =>
    Drafts.DraftsMessage.KeptDraft({ target, cell, draft });
  const drop = (cells: ReadonlyArray<string>) =>
    Drafts.DraftsMessage.DroppedDrafts({ target, cells });
  const labelFor = (id: string) => {
    const cell = Snapshot.cell(snapshot, id);
    return cell === undefined ? id : labelOf(cell);
  };
  const shown = () =>
    CellOrder.shown(snapshot, $.model.lifted, $.model.pending).map((cell) => cell.id);

  const nextPreview = (cell: string, code: string): LivePreview => ({
    cell,
    code,
    revision: $.model.previewRevision + 1,
    output: null,
    error: null,
  });

  const previewDraft = ({ code, revision }: LivePreview) =>
    code.trim() === ""
      ? Command.interrupt(Notebook.PreviewSqlDraft)
      : Notebook.PreviewSqlDraft.make({ target, code }).pipe(
          Command.match({
            onSuccess: (output) =>
              NotebookViewMessage.ResolvedLivePreview({ revision, output }),
            onFailure: (error) =>
              NotebookViewMessage.RejectedLivePreview({ revision, error }),
          }),
        );

  const stoppedPreview = () =>
    $.evolve({ livePreview: null }).run(Command.interrupt(Notebook.PreviewSqlDraft));

  const runCell = (cell: string, etag: string, accepted?: Notebook.Accepted) =>
    Notebook.Run.make({ target, cells: [{ id: cell, etag }] }).pipe(
      Command.match({
        onSuccess: () =>
          accepted === undefined
            ? Component.noop
            : NotebookViewMessage.FinishedEditRun({ cell, accepted, error: null }),
        onFailure: (error) =>
          accepted === undefined
            ? failed(error)
            : NotebookViewMessage.FinishedEditRun({ cell, accepted, error }),
      }),
    );

  const save = (accepted: Notebook.Accepted) =>
    Notebook.Save.make({ target, etag: accepted.document }).pipe(
      Command.match({
        onSuccess: (etag) => NotebookViewMessage.SucceededSave({ etag }),
        onFailure: (error) =>
          NotebookViewMessage.FailedSave({ etag: accepted.document, error }),
      }),
    );
  const saving = (accepted: Notebook.Accepted) =>
    permits("notebook.save") ? [save(accepted)] : [];

  /** Plans `changes` against the etags on screen. */
  const change = (changes: ReadonlyArray<EditPlan.Change>) =>
    Notebook.Edit.make({ target, read: Snapshot.read(snapshot), changes });

  const edit = (changes: ReadonlyArray<EditPlan.Change>) =>
    change(changes).pipe(
      Command.match({
        onSuccess: (accepted) => NotebookViewMessage.AcceptedStructure({ accepted }),
        onFailure: failed,
      }),
    );

  const run = (id: string) => {
    const cell = Snapshot.cell(snapshot, id);
    const draft = drafts.get(id);
    const submission = $.model.submissions.get(id);

    if (!may("runtime.run") || cell === undefined || isSending(submission)) {
      return $.model;
    }

    const step = $.model.livePreview === null ? $ : stoppedPreview();
    if (draft === undefined) {
      return step.run(runCell(id, aheadOf(cell, submission) ?? cell.etag));
    }
    const { code } = draft;
    const base = DraftEdits.baseOf(draft, cell);

    return step
      .evolve({
        submissions: (submissions) =>
          withSubmission(submissions, id, { _tag: "Editing", code }),
      })
      .run(
        change([
          {
            kind: "replace_cell",
            cell: { id, code },
            base_etag: base,
          },
        ]).pipe(
          Command.match({
            onSuccess: (accepted) =>
              NotebookViewMessage.SucceededEdit({ cell: id, accepted }),
            onFailure: (error) => NotebookViewMessage.FailedEdit({ cell: id, error }),
          }),
        ),
      );
  };

  const cancelRun = (run: string) =>
    may("runtime.cancel")
      ? $.run(
          Notebook.Cancel.make({ target, run }).pipe(
            Command.match({ onSuccess: () => Component.noop, onFailure: failed }),
          ),
        )
      : $.model;

  // Moves

  const sendOrder = (cell: string, order: EditPlan.Change) =>
    change([order]).pipe(
      Command.match({
        onSuccess: (accepted) => NotebookViewMessage.AcceptedMove({ cell, accepted }),
        onFailure: (error) => NotebookViewMessage.FailedMove({ cell, error }),
      }),
    );

  /** Ends a lift without moving the cell. */
  const putBack = (lift: CellOrder.Lift) =>
    $.evolve({
      lifted: null,
      announcement: `${labelFor(lift.cell)} returned to position ${lift.from + 1} of ${lift.order.length}.`,
    });

  /** Shows a move at once and sends it, or queues it behind the one in flight. */
  const commit = (lift: CellOrder.Lift, to: number, refocus: Refocus) => {
    if (!may("notebook.edit")) {
      return putBack(lift);
    }
    const label = labelFor(lift.cell);
    const count = lift.order.length;
    const result = CellOrder.drop(lift, $.model.pending, CellOrder.host(snapshot), to);
    const step = $.evolve({ lifted: null, menu: null, context: null });
    const focusing = refocus === undefined ? [] : [focus(refocus)];
    if (result._tag === "Unmoved") {
      return step
        .evolve({
          announcement: `${label} returned to position ${lift.from + 1} of ${count}.`,
        })
        .run(...focusing);
    }
    const moved = step.evolve({
      pending: result.pending,
      notice: (notice) => (notice?._tag === "Unmoved" ? null : notice),
      announcement: `Moved ${label} to position ${result.pending.order.indexOf(lift.cell) + 1} of ${count}.`,
    });

    return result._tag === "Queued"
      ? moved.run(...focusing)
      : moved.run(sendOrder(lift.cell, result.change), ...focusing);
  };

  /** Picks a cell up, unless nobody may move it now. */
  const pickUp = (cell: string, via: "pointer" | "keyboard") =>
    may("notebook.edit")
      ? CellOrder.lift(snapshot, $.model.pending, cell, via)
      : undefined;

  const moveBy = (cell: string, by: number, refocus?: Refocus) => {
    const lift = pickUp(cell, "keyboard");
    if (lift === undefined || $.model.lifted !== null) {
      return $.model;
    }
    const to = lift.from + by;

    return to < 0 || to >= lift.order.length ? $.model : commit(lift, to, refocus);
  };

  /** The pending move's next step once the host's order or the edit's answer is known. */
  const followPending = (pending: CellOrder.Pending | null) => {
    if (pending === null) {
      return { pending: null, commands: [] };
    }
    const next = CellOrder.settle(pending, CellOrder.host(snapshot));

    return next !== null && "change" in next
      ? { pending: next.pending, commands: [sendOrder(next.pending.cell, next.change)] }
      : { pending: next, commands: [] };
  };

  // Notices

  const noticed = (notice: Notice, announcement: string) => {
    const count = $.model.notices + 1;

    return $.evolve({ notice, notices: count, announcement }).run(
      WaitBeforeNoticeExpires.make({ notice: count }).pipe(
        Command.map(() =>
          NotebookViewMessage.CompletedWaitBeforeNoticeExpires({ notice: count }),
        ),
      ),
    );
  };

  // Cell actions

  const remove = (id: string) => {
    const found = Snapshot.cell(snapshot, id);
    const index = snapshot.document?.order.indexOf(id) ?? -1;

    return found === undefined || !may("notebook.edit")
      ? $.model
      : $.evolve({ menu: null, context: null }).run(
          change([{ kind: "delete_cell", id }]).pipe(
            Command.match({
              onSuccess: (accepted) =>
                NotebookViewMessage.AcceptedDelete({
                  cell: id,
                  restore: restoreOf(found),
                  label: labelOf(found),
                  index: Math.max(index, found.index),
                  accepted,
                }),
              onFailure: failed,
            }),
          ),
        );
  };

  /** Adds an empty cell at `index` of the order on screen, and selects it once added. */
  const addAt = (index: number) => {
    const id = EditPlan.cellId();

    return may("notebook.edit")
      ? $.run(
          change([
            {
              kind: "create_cell",
              cell: { id, code: "" },
              ...placedAt(shown(), index),
            },
          ]).pipe(
            Command.match({
              onSuccess: (accepted) =>
                NotebookViewMessage.SucceededCreate({ cell: id, accepted }),
              onFailure: failed,
            }),
          ),
        )
      : $.model;
  };

  // Selection reaches this view as a prop, so an override that stopped mattering when
  // the selection moved still sits in the model until the next update prunes it.
  const overrides = () =>
    CodeVisibility.prune($.model.code, snapshot, $.props.selected);

  const viewing = (cell: Snapshot.Cell): CodeVisibility.Viewing => ({
    override: overrides().get(cell.id),
    selected: $.props.selected === cell.id,
    editing:
      drafts.has(cell.id) ||
      $.model.submissions.has(cell.id) ||
      $.model.expanded === cell.id,
  });

  /** Shows or hides a cell's code here, and writes `hide_code` when the host permits. */
  const showCode = (id: string, show: boolean) => {
    const found = Snapshot.cell(snapshot, id);
    if (found === undefined || found.code === null) {
      return $.model;
    }
    const change = CodeVisibility.setCode(found, show, may("notebook.edit"));
    const step = $.evolve({
      code: CodeVisibility.prune(
        new Map(overrides()).set(id, change.override),
        snapshot,
        $.props.selected,
      ),
    });

    return change.hideCode === undefined
      ? step
      : step.run(
          edit([
            {
              kind: "replace_cell",
              cell: { id, config: { hide_code: change.hideCode } },
            },
          ]),
        );
  };

  const disable = (id: string, disabled: boolean) => {
    const found = Snapshot.cell(snapshot, id);

    return found === undefined || found.code === null || !may("notebook.edit")
      ? $.model
      : $.run(edit([{ kind: "replace_cell", cell: { id, config: { disabled } } }]));
  };

  const act = (id: string, action: CellActionValue) => {
    const found = Snapshot.cell(snapshot, id);
    if (found === undefined) {
      return $.model;
    }
    const position = shown().indexOf(id);
    switch (action) {
      case "run":
        return run(id);
      case "cancel": {
        const active = activeRun(snapshot, id, $.model.selections.get(id));
        return active === undefined ? $.model : cancelRun(active.id);
      }
      case "expand":
        return $.evolve({ expanded: id, menu: null, context: null });
      case "add-above":
        return addAt(position);
      case "add-below":
        return addAt(position + 1);
      case "rename":
        return may("notebook.edit") && found.code !== null
          ? $.evolve({
              renaming: { cell: id, value: found.name === "_" ? "" : found.name },
            }).run(focus(CellNameInput.at(id)))
          : $.model;
      case "copy":
        return found.code === null
          ? $.model
          : $.run(
              Table.Copy.make({ value: found.code }).pipe(
                Command.match({
                  onSuccess: () =>
                    NotebookViewMessage.SucceededCopyCode({ label: labelOf(found) }),
                  onFailure: (error) =>
                    NotebookViewMessage.FailedCopyCode({ message: error.message }),
                }),
              ),
            );
      case "toggle-code":
        return showCode(id, !CodeVisibility.codeShown(found, viewing(found)));
      case "disable":
      case "enable":
        return disable(id, action === "disable");
      case "up":
      case "down":
        return moveBy(id, action === "down" ? 1 : -1);
      case "fold":
      case "unfold":
        return $.evolve({ folded: (folded) => toggled(folded, id) });
      case "delete":
        return remove(id);
    }
  };

  // Selecting a cell shows its code, and selecting it again clears the selection. An
  // override set while the cell was selected goes with the selection, so selecting
  // the cell later reveals its code again.
  const toggle = (cell: string) => {
    const next = cell === $.props.selected ? null : cell;
    return $.evolve({
      code: CodeVisibility.prune(overrides(), snapshot, next),
    }).emit(View.Events.Selected({ cell: next }));
  };

  return NotebookViewMessage.match(message, {
    TouchedCells: ({ cells, key }) => $.evolve(touch($.model, snapshot, cells, key)),
    ClickedCell: ({ cell }) => toggle(cell),
    SelectedProducer: ({ cell }) => $.emit(View.Events.Selected({ cell })),
    UpdatedDraft: ({ cell, code }) => {
      const found = Snapshot.cell(snapshot, cell);
      const draft = drafts.get(cell);
      const submission = $.model.submissions.get(cell);

      const was = draft?.was ?? (found === undefined ? null : restoreOf(found));
      if (found === undefined || was === null || isSending(submission)) {
        return $.model;
      }
      // Typing over sent code starts from the revision it wrote.
      const origin = DraftEdits.typed(
        draft,
        {
          code: shownCode(found, { draft: undefined, submission }),
          etag: aheadOf(found, submission) ?? found.etag,
        },
        code,
      );
      const step = $.send(
        Drafts.Drafts,
        origin === undefined
          ? drop([cell])
          : keep(cell, {
              ...origin,
              code,
              was,
              label: labelOf(found),
              after: snapshot.document?.order[found.index - 1] ?? null,
            }),
      );
      const active = $.model.livePreview;
      if (active?.cell !== cell || active.code === code) {
        return step;
      }
      const livePreview = nextPreview(cell, code);
      return step
        .evolve({ livePreview, previewRevision: livePreview.revision })
        .run(previewDraft(livePreview));
    },
    ToggledLivePreview: ({ cell }) => {
      if ($.model.livePreview?.cell === cell) {
        return stoppedPreview();
      }
      const found = Snapshot.cell(snapshot, cell);
      const submission = $.model.submissions.get(cell);
      if (
        !may("mori.sql.preview") ||
        !may("notebook.edit") ||
        found === undefined ||
        found.code === null ||
        isSending(submission)
      ) {
        return $.model;
      }
      const livePreview = nextPreview(
        cell,
        shownCode(found, { draft: drafts.get(cell), submission }),
      );
      return $.evolve({ livePreview, previewRevision: livePreview.revision }).run(
        previewDraft(livePreview),
      );
    },
    ResolvedLivePreview: ({ revision, output }) => {
      const preview = $.model.livePreview;
      return preview?.revision === revision
        ? $.evolve({ livePreview: { ...preview, output } })
        : $.model;
    },
    RejectedLivePreview: ({ revision, error }) => {
      const preview = $.model.livePreview;
      return preview?.revision === revision
        ? $.evolve({ livePreview: { ...preview, error: error.detail ?? error.title } })
        : $.model;
    },
    PressedRunShortcut: ({ cell }) => run(cell),
    RanSql: ({ cell, selection }) => {
      if (!selection) {
        return run(cell);
      }
      if (
        !may("runtime.execute") ||
        $.model.selections.get(cell)?.kind === "submitting"
      ) {
        return $.model;
      }
      return $.evolve({
        selections: (selections) =>
          new Map(selections).set(cell, { kind: "submitting" }),
      }).run(
        Notebook.Execute.make({ target, code: selection }).pipe(
          Command.match({
            onSuccess: (run) => NotebookViewMessage.AcceptedSelection({ cell, run }),
            onFailure: (error) =>
              NotebookViewMessage.RejectedSelection({ cell, error }),
          }),
        ),
      );
    },
    AcceptedSelection: ({ cell, run }) =>
      $.evolve({
        selections: (selections) =>
          new Map(selections).set(cell, { kind: "accepted", run }),
      }),
    RejectedSelection: ({ cell, error }) =>
      $.evolve({
        selections: (selections) =>
          new Map(selections).set(cell, {
            kind: "rejected",
            message: error.detail ?? error.title,
          }),
      }),
    DismissedSelection: ({ cell }) =>
      $.evolve({
        selections: (selections) => {
          const next = new Map(selections);
          next.delete(cell);
          return next;
        },
      }),
    CancelledRun: ({ run }) => cancelRun(run),
    CollapsedCell: () => $.evolve({ expanded: null }),
    PressedRun: ({ cell }) => run(cell),
    PressedDiscardShortcut: ({ cell }) =>
      isSending($.model.submissions.get(cell)) || !drafts.has(cell)
        ? $.model
        : $.send(Drafts.Drafts, drop([cell])),
    RequestedOpenCellMenu: ({ cell }) =>
      $.model.lifted === null ? $.evolve({ menu: cell, context: null }) : $.model,
    RequestedCloseCellMenu: () => $.evolve({ menu: null }),
    RequestedOpenCellContextMenu: ({ cell }) =>
      $.model.lifted === null ? $.evolve({ context: cell, menu: null }) : $.model,
    RequestedCloseCellContextMenu: () => $.evolve({ context: null }),
    // A menu asks to close as it reports the pick, so the pick only acts.
    PickedCellMenuAction: ({ cell, action }) =>
      isCellAction(action) ? act(cell, action) : $.model,
    PickedCellContextMenuAction: ({ action }) =>
      $.model.context === null || !isCellAction(action)
        ? $.model
        : act($.model.context, action),
    PressedCellShortcut: ({ cell, action, on }) =>
      action === "up" || action === "down"
        ? moveBy(
            cell,
            action === "down" ? 1 : -1,
            (on === "handle" ? CellHandle : CellName).at(cell),
          )
        : isCellAction(action)
          ? act(cell, action)
          : $.model,
    ClickedHandle: ({ cell }) => {
      const lifted = $.model.lifted;
      if (lifted !== null) {
        return lifted.via === "keyboard" && lifted.cell === cell
          ? commit(lifted, lifted.to, CellHandle.at(cell))
          : $.model;
      }
      const lift = pickUp(cell, "keyboard");
      return lift === undefined
        ? $.model
        : $.evolve({
            lifted: lift,
            menu: null,
            context: null,
            announcement: `Picked up ${labelFor(cell)}, position ${lift.from + 1} of ${lift.order.length}. Use the up and down arrow keys to move it, Space to drop it, or Escape to put it back.`,
          });
    },
    PressedHandleKey: ({ cell, key }) => {
      const lifted = $.model.lifted;
      if (lifted?.via !== "keyboard" || lifted.cell !== cell) {
        return $.model;
      }
      if (key === "Escape") {
        return putBack(lifted);
      }
      const next = CellOrder.step(lifted, key);
      return next.to === lifted.to
        ? $.model
        : $.evolve({
            lifted: next,
            announcement: `${labelFor(cell)}, position ${next.to + 1} of ${next.order.length}.`,
          });
    },
    BlurredHandle: ({ cell }) =>
      $.model.lifted?.via === "keyboard" && $.model.lifted.cell === cell
        ? putBack($.model.lifted)
        : $.model,
    LiftedCell: ({ cell }) => {
      const lift = pickUp(cell, "pointer");
      return lift === undefined || $.model.lifted !== null
        ? $.model
        : $.evolve({
            lifted: lift,
            menu: null,
            context: null,
            renaming: null,
            announcement: `Picked up ${labelFor(cell)}.`,
          });
    },
    DroppedCell: ({ cell, to }) =>
      $.model.lifted?.via === "pointer" && $.model.lifted.cell === cell
        ? commit($.model.lifted, to, undefined)
        : $.model,
    CancelledCellDrag: ({ cell }) =>
      $.model.lifted?.cell === cell ? putBack($.model.lifted) : $.model,
    AcceptedMove: ({ accepted }) => {
      const pending = $.model.pending;
      const next = followPending(
        pending === null ? null : { ...pending, accepted: accepted.version },
      );
      return $.evolve({ pending: next.pending }).run(
        ...saving(accepted),
        ...next.commands,
      );
    },
    FailedMove: ({ cell, error }) => {
      const label = labelFor(cell);
      const after = CellOrder.anchorOf($.model.pending?.order ?? shown(), cell);
      const conflict = error.status === 412;
      return noticed(
        { _tag: "Unmoved", cell, label, after, conflict },
        conflict
          ? `Another client changed the order first, so ${label} went back.`
          : `${label} couldn't be moved: ${error.title}.`,
      ).evolve({ pending: null, lifted: null });
    },
    ClickedRetryMove: () => {
      const notice = $.model.notice;
      const known = CellOrder.host(snapshot);
      if (
        notice?._tag !== "Unmoved" ||
        known === undefined ||
        !may("notebook.edit") ||
        $.model.pending !== null
      ) {
        return $.model;
      }
      const change = CellOrder.retry(known, notice.cell, notice.after);
      return change === undefined
        ? $.evolve({ notice: null })
        : $.evolve({
            notice: null,
            pending: {
              cell: notice.cell,
              order: change.order,
              accepted: null,
              queue: [],
            },
            announcement: `Moved ${notice.label}.`,
          }).run(sendOrder(notice.cell, change));
    },
    AcceptedDelete: ({ cell, restore, label, index, accepted }) => {
      const step = (
        restore === null
          ? $.evolve({ announcement: `Deleted ${label}.` })
          : noticed(
              {
                _tag: "Deleted",
                cell: restore,
                label,
                index,
                draft: drafts.get(cell) ?? null,
              },
              `Deleted ${label}. Undo restores it.`,
            )
      )
        .evolve({
          submissions: (submissions) => withoutSubmission(submissions, cell),
          folded: (folded) => (folded.has(cell) ? toggled(folded, cell) : folded),
        })
        .run(...saving(accepted));

      return drafts.has(cell) ? step.send(Drafts.Drafts, drop([cell])) : step;
    },
    ClickedUndoDelete: () => {
      const notice = $.model.notice;
      return notice?._tag !== "Deleted" || !may("notebook.edit")
        ? $.model
        : $.evolve({ notice: null, announcement: `Restored ${notice.label}.` }).run(
            change([
              {
                kind: "create_cell",
                cell: notice.cell,
                ...placedAt(snapshot.document?.order ?? [], notice.index),
              },
            ]).pipe(
              Command.match({
                onSuccess: (accepted) =>
                  NotebookViewMessage.SucceededUndoDelete({
                    cell: notice.cell.id ?? "",
                    draft: notice.draft,
                    accepted,
                  }),
                onFailure: failed,
              }),
            ),
          );
    },
    SucceededUndoDelete: ({ cell, draft, accepted }) => {
      const step = $.evolve({ written: accepted.version })
        .emit(View.Events.Selected({ cell }))
        .run(...saving(accepted));
      return draft === null ? step : step.send(Drafts.Drafts, keep(cell, draft));
    },
    // The cell comes back under its own id, so its draft settles once the stream has it.
    ClickedRestoreDraft: ({ cell }) => {
      const draft = drafts.get(cell);
      return draft === undefined || !may("notebook.edit")
        ? $.model
        : $.evolve({ announcement: `Adding ${draft.label} back.` }).run(
            change([
              {
                kind: "create_cell",
                cell: { ...draft.was, id: cell, code: draft.code },
                ...Snapshot.placement(snapshot, draft.after),
              },
            ]).pipe(
              Command.match({
                onSuccess: (accepted) =>
                  NotebookViewMessage.SucceededCreate({ cell, accepted }),
                onFailure: failed,
              }),
            ),
          );
    },
    ClickedDiscardDraft: ({ cell }) => $.send(Drafts.Drafts, drop([cell])),
    DismissedNotice: () => $.evolve({ notice: null }),
    CompletedWaitBeforeNoticeExpires: ({ notice }) =>
      notice === $.model.notices ? $.evolve({ notice: null }) : $.model,
    ClickedAddCell: ({ index }) => {
      if (index !== null) {
        return addAt(index);
      }
      const id = EditPlan.cellId();

      if (!may("notebook.edit")) {
        return $.model;
      }

      return $.run(
        change([
          {
            kind: "create_cell",
            cell: { id, code: "" },
            ...Snapshot.placement(snapshot, $.props.selected),
          },
        ]).pipe(
          Command.match({
            onSuccess: (accepted) =>
              NotebookViewMessage.SucceededCreate({ cell: id, accepted }),
            onFailure: failed,
          }),
        ),
      );
    },
    UpdatedCellName: ({ value }) =>
      $.model.renaming === null
        ? $.model
        : $.evolve({ renaming: { ...$.model.renaming, value } }),
    SubmittedCellName: () => {
      const renaming = $.model.renaming;
      // The name typed so far waits in its field while the stream catches up.
      if (renaming === null || Notebook.ready($.queries.notebook) === undefined) {
        return $.model;
      }
      const found = Snapshot.cell(snapshot, renaming.cell);
      const name = renaming.value.trim();
      const step = $.evolve({ renaming: null }).run(focus(CellName.at(renaming.cell)));
      return found === undefined ||
        found.code === null ||
        name === "" ||
        name === found.name ||
        !permits("notebook.edit")
        ? step
        : step.run(edit([{ kind: "replace_cell", cell: { id: found.id, name } }]));
    },
    CancelledCellRename: () =>
      $.model.renaming === null
        ? $.model
        : $.evolve({ renaming: null }).run(focus(CellName.at($.model.renaming.cell))),
    ClickedCode: ({ cell, show }) => showCode(cell, show),
    ClickedAllCode: ({ show }) =>
      $.evolve({
        code: CodeVisibility.prune(
          new Map(
            snapshot.cells.flatMap((cell) =>
              cell.code === null ? [] : [[cell.id, show] as const],
            ),
          ),
          snapshot,
          $.props.selected,
        ),
      }),
    ClickedShowOutput: ({ cell }) =>
      $.evolve({
        folded: (folded) => (folded.has(cell) ? toggled(folded, cell) : folded),
      }),
    SucceededCopyCode: ({ label }) =>
      $.send(
        ToastProvider,
        toast({ id: "cell-copied", title: `Copied the code of ${label}` }),
      ),
    FailedCopyCode: ({ message }) =>
      $.send(
        ToastProvider,
        toast({
          id: "cell-copy-failed",
          title: "Couldn't copy the code",
          description: message,
          type: "error",
        }),
      ),
    SucceededEdit: ({ cell, accepted }) => {
      const revision = Notebook.revisionOf(accepted, cell);
      const submission = $.model.submissions.get(cell);
      const draft = drafts.get(cell);

      if (submission === undefined || revision === undefined) {
        return $.evolve({
          submissions: (submissions) => withoutSubmission(submissions, cell),
        }).run(...saving(accepted));
      }
      const { code } = submission;
      const { etag, version } = revision;
      const step = $.evolve({
        submissions: (submissions) =>
          withSubmission(submissions, cell, { _tag: "Running", code, etag, version }),
      }).run(runCell(cell, etag, accepted));

      // Another pane may have typed on while this one sent the code.
      const left =
        draft === undefined ? undefined : DraftEdits.accepted(draft, code, etag);
      return draft === undefined || left === undefined
        ? step.send(Drafts.Drafts, drop([cell]))
        : step.send(Drafts.Drafts, keep(cell, { ...draft, ...left }));
    },
    FinishedEditRun: ({ cell, accepted, error }) => {
      const next = $.evolve({
        submissions: (submissions) => {
          const submission = submissions.get(cell);
          return submission?._tag === "Running"
            ? settled(
                withSubmission(submissions, cell, { ...submission, _tag: "Accepted" }),
                snapshot,
              )
            : submissions;
        },
      });
      const step =
        error === null ? next : next.send(ToastProvider, toast(failure(error)));
      // Runtime startup can reload a saved document. The host captures the source
      // at run admission, before a save can rewrite it.
      return error?.status === 412 ? step : step.run(...saving(accepted));
    },
    AcceptedStructure: ({ accepted }) => $.run(...saving(accepted)),
    SucceededCreate: ({ cell, accepted }) =>
      $.evolve({ written: accepted.version })
        .emit(View.Events.Selected({ cell }))
        .run(...saving(accepted)),
    ChangedNotebook: ({ results }) => {
      const preview = $.model.livePreview;
      const stop =
        preview !== null &&
        (!may("mori.sql.preview") ||
          !may("notebook.edit") ||
          (Snapshot.cell(snapshot, preview.cell)?.code ?? null) === null);
      const step = stop ? stoppedPreview() : $;
      const next = followPending($.model.pending);
      const lifted = $.model.lifted;
      const known = (id: string | null) =>
        id === null ? null : Snapshot.cell(snapshot, id) === undefined ? null : id;

      // Code that reached the host, whoever sent it, is no longer a draft.
      const landed =
        snapshot.phase === "live"
          ? snapshot.cells.flatMap((cell) => {
              const draft = drafts.get(cell.id);
              return draft !== undefined && DraftEdits.landed(draft, cell)
                ? [cell.id]
                : [];
            })
          : [];

      const changed = step
        .evolve({
          ...observe($.model, results),
          submissions: (submissions) => settled(submissions, snapshot),
          code: (code) => CodeVisibility.prune(code, snapshot, $.props.selected),
          expanded: known,
          menu: known,
          context: known,
          pending: next.pending,
          lifted:
            lifted !== null &&
            CellOrder.host(snapshot) !== undefined &&
            Snapshot.cell(snapshot, lifted.cell) !== undefined
              ? lifted
              : null,
          renaming: (renaming) =>
            renaming !== null && Snapshot.cell(snapshot, renaming.cell) !== undefined
              ? renaming
              : null,
        })
        .run(...next.commands);
      return landed.length === 0 ? changed : changed.send(Drafts.Drafts, drop(landed));
    },
    ApproachedCells: ({ cells }) =>
      $.evolve({ near: (near) => new Set([...near, ...cells]) }),
    SucceededSave: () => $.model,
    ClickedDownloadOutput: ({ id, revision }) =>
      $.run(
        Notebook.DownloadOutput.make({ target, id, revision }).pipe(
          Command.match({ onSuccess: () => Component.noop, onFailure: failed }),
        ),
      ),
    FailedEdit: ({ cell, error }) => {
      const draft = drafts.get(cell);
      const step = $.evolve({
        submissions: (submissions) => withoutSubmission(submissions, cell),
      }).send(ToastProvider, toast(failure(error)));

      // Rebased on the cell as the host has it now, the draft replaces that revision
      // when it runs again, and says so until then.
      return draft === undefined || error.status !== 412
        ? step
        : step.send(
            Drafts.Drafts,
            keep(cell, {
              ...draft,
              ...DraftEdits.refused(draft, error.current),
            }),
          );
    },
    FailedSave: ({ etag, error }) =>
      overtaken(error)
        ? $.model
        : $.send(SaveDecisionProvider, decide(target, etag, error)),
    FailedOperation: ({ error }) => $.send(ToastProvider, toast(failure(error))),
  });
});

/** What the notice at the foot of the notebook says. */
const noticeText = (notice: Notice) =>
  notice._tag === "Deleted"
    ? `Deleted ${notice.label}.`
    : notice.conflict
      ? `Another client changed the order first, so ${notice.label} went back.`
      : `${notice.label} couldn't be moved.`;

/** The quiet bar at the foot of the notebook, with a way back and a way to let go. */
const NoticeBar = NotebookViewDef.fragment(
  (
    h,
    notice: {
      readonly text: string;
      readonly action: string;
      readonly accept: NotebookViewMessage;
      /** Names the close button for assistive technology. */
      readonly dismiss: string;
      readonly close: NotebookViewMessage;
      readonly ready: boolean;
    },
  ) =>
    h.div
      .class("nb-notice")
      .attr("role", "note")
      .children(
        h.span.class("nb-notice-text").children(notice.text),
        Button(h, { variant: "quiet", size: "sm" })
          .disabled(h.isRunning(Notebook.Edit) || !notice.ready)
          .on("click", notice.accept)
          .children(notice.action),
        h.button
          .class("md-icon-button")
          .attrs({
            type: "button",
            "aria-label": notice.dismiss,
            title: notice.dismiss,
          })
          .on("click", notice.close)
          .children(Icon(h, "close", 14)),
      ),
);

/** The first draft whose cell another client deleted, once the stream says so. */
const orphanOf = (snapshot: Snapshot.Snapshot, drafts: Drafts.CellDrafts) => {
  if (snapshot.phase !== "live") {
    return undefined;
  }
  const cells = new Set(snapshot.cells.map((cell) => cell.id));
  const found = [...drafts].find(([id]) => !cells.has(id));

  return found === undefined ? undefined : { cell: found[0], label: found[1].label };
};

export const NotebookView = NotebookViewDef.make({
  init: () => ({
    submissions: new Map<string, Submission>(),
    selections: new Map<string, ScratchRequest>(),
    livePreview: null,
    previewRevision: 0,
    expanded: null,
    menu: null,
    context: null,
    near: new Set<string>(),
    written: null,
    lifted: null,
    pending: null,
    announcement: "",
    notice: null,
    notices: 0,
    renaming: null,
    folded: new Set<string>(),
    code: new Map<string, boolean>(),
    ...initial,
  }),
  update: NotebookViewUpdate,
  subscriptions: ({ props }) => [
    agentCalls(props, (touched) => NotebookViewMessage.TouchedCells(touched)),
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const editable = snapshot.operations.includes("notebook.edit");
        const runnable = snapshot.operations.includes("runtime.run");
        const connected = Notebook.ready(h.queries.notebook) !== undefined;
        const target = View.target(h.props);
        const drafts = Drafts.of(h.reads.drafts, target);
        const inputActions = {
          edit: editable,
          run: Snapshot.canRun(snapshot),
          answer: new Set(
            Snapshot.canReply(snapshot)
              ? snapshot.prompts.map(({ input }) => input.id)
              : [],
          ),
          save: snapshot.operations.includes("notebook.save"),
          ready: connected,
        };
        // This view's own delete drops the draft when its edit settles.
        const orphan =
          h.isRunning(Notebook.Edit) ||
          (model.written ?? 0) > (snapshot.document?.version ?? 0)
            ? undefined
            : orphanOf(snapshot, drafts);
        const scratch = snapshot.prompts.filter(({ cell }) => cell === null);
        const canCommit = Snapshot.canCommitBinding(snapshot);
        const transfers = snapshot.composite
          ? Composite.plannedTransfers(snapshot)
          : undefined;
        const cells = CellOrder.shown(snapshot, model.lifted, model.pending);
        const count = cells.length;
        const reorderable = CellOrder.host(snapshot) !== undefined && count > 1;
        const insertable = editable && connected;
        const notebook = h.div.class("nb");
        const catalog = AsyncResult.isSuccess(h.queries.catalog)
          ? h.queries.catalog.value
          : undefined;
        const expanded = Snapshot.cell(snapshot, model.expanded);
        const keyboard =
          model.lifted?.via === "keyboard"
            ? { cell: model.lifted.cell, to: model.lifted.to }
            : null;
        const overrides = CodeVisibility.prune(model.code, snapshot, h.props.selected);
        const codeShown = (cell: Snapshot.Cell) =>
          CodeVisibility.codeShown(cell, {
            override: overrides.get(cell.id),
            selected: h.props.selected === cell.id,
            editing: drafts.has(cell.id) || model.submissions.has(cell.id),
          });
        const groupsOf = (cell: Snapshot.Cell, index: number) =>
          cellActions(
            factsOf(snapshot, cell, {
              submission: model.submissions.get(cell.id),
              selection: model.selections.get(cell.id),
              folded: model.folded.has(cell.id),
              expanded: false,
              position: reorderable ? { index, count } : undefined,
            }),
          );
        const withCode = snapshot.cells.filter((cell) => cell.code !== null);
        const anyHidden = withCode.some((cell) => !codeShown(cell));
        const context = Snapshot.cell(snapshot, model.context);
        const contextGroups =
          context === undefined
            ? []
            : groupsOf(
                context,
                cells.findIndex((cell) => cell.id === context.id),
              );

        const renderCell = (
          cell: Snapshot.Cell,
          index: number,
          trigger?: Parameters<typeof CellView>[1]["trigger"],
        ) => {
          const fullscreen = trigger === undefined;
          return CellView(h, {
            cell,
            draft: drafts.get(cell.id),
            submission: model.submissions.get(cell.id),
            editable: editable && cell.code !== null,
            runnable,
            inputActions,
            glow: fullscreen ? undefined : glowOf(model.glowing, cell),
            menu: !fullscreen && model.menu === cell.id,
            active:
              !fullscreen && (model.menu === cell.id || model.context === cell.id),
            language: languageOf(cell.language),
            link: Object.hasOwn(snapshot.links, cell.id)
              ? snapshot.links[cell.id]
              : undefined,
            transfers: transfers?.get(cell.id) ?? [],
            near: fullscreen || index < eagerCells || model.near.has(cell.id),
            snapshot,
            catalog,
            selection: model.selections.get(cell.id),
            livePreview: model.livePreview?.cell === cell.id ? model.livePreview : null,
            expanded: fullscreen,
            position: { index, count },
            movable: reorderable && !fullscreen,
            lifted: keyboard?.cell === cell.id,
            renaming:
              !fullscreen && model.renaming?.cell === cell.id
                ? model.renaming.value
                : undefined,
            folded: model.folded.has(cell.id),
            code: overrides.get(cell.id),
            insertable: insertable && !fullscreen && model.lifted === null,
            trigger,
          });
        };

        const list = h.div.class("nb-cells");

        return (
          snapshot.cells.length > eagerCells
            ? notebook.onMount(
                TrackNear().pipe(
                  Mount.map((cells) => NotebookViewMessage.ApproachedCells({ cells })),
                ),
              )
            : notebook
        ).children(
          SrOnly(h).attr("role", "status").children(model.announcement),
          withCode.length > 0 &&
            h.div.class("nb-head").children(
              Button(h, { variant: "quiet", size: "sm" })
                .attrs({
                  title: anyHidden
                    ? "Show every cell's code in this view"
                    : "Hide every cell's code in this view",
                })
                .on("click", NotebookViewMessage.ClickedAllCode({ show: anyHidden }))
                .children(
                  Icon(h, anyHidden ? "eye" : "eye-off", 14),
                  anyHidden ? "Show all code" : "Hide all code",
                ),
            ),
          snapshot.cells.length === 0 &&
            snapshot.phase === "live" &&
            h.p.class("view-empty").children("This document has no cells yet."),
          snapshot.bindings.length > 0 &&
            h.section
              .class("input-group")
              .attr("aria-label", "Live bindings")
              .children(
                h.h2.children("Live bindings"),
                snapshot.bindings.map((binding) =>
                  BindingEditor(h, {
                    key: JSON.stringify([binding.runtime_id, binding.id]),
                    props: { target, binding, writable: canCommit, ready: connected },
                  }),
                ),
              ),
          scratch.length > 0 &&
            h.section
              .class("input-group")
              .attr("aria-label", "Scratch prompts")
              .children(
                h.h2.children("Scratch prompts"),
                scratch.map(({ input }) =>
                  InputPrompt(h, {
                    key: input.id,
                    props: {
                      target,
                      input,
                      writable: inputActions.answer.has(input.id),
                      ready: connected,
                    },
                  }),
                ),
              ),
          ContextMenu(h, {
            key: "cell-context",
            props: {
              open: context !== undefined,
              items: itemsOf(contextGroups),
              disabled: model.lifted !== null,
            },
            onEmit: {
              RequestedOpen: ({ triggerId }) => {
                const cell = contextCell(triggerId);
                return cell === undefined
                  ? undefined
                  : NotebookViewMessage.RequestedOpenCellContextMenu({ cell });
              },
              RequestedClose: () => NotebookViewMessage.RequestedCloseCellContextMenu(),
              Picked: ({ value }) =>
                NotebookViewMessage.PickedCellContextMenuAction({ action: value }),
              Highlighted: () => undefined,
              Settled: () => undefined,
            },
            view: (contextMenu) =>
              h.div.class("nb-sheet").children(
                (reorderable
                  ? list.onMount(
                      SortCells({ preview: keyboard }).pipe(
                        Mount.map((sorted) =>
                          sorted._tag === "Lifted"
                            ? NotebookViewMessage.LiftedCell({ cell: sorted.cell })
                            : sorted._tag === "Dropped"
                              ? NotebookViewMessage.DroppedCell({
                                  cell: sorted.cell,
                                  to: sorted.to,
                                })
                              : NotebookViewMessage.CancelledCellDrag({
                                  cell: sorted.cell,
                                }),
                        ),
                      ),
                    )
                  : list
                ).children(
                  reorderable &&
                    h.div
                      .class("nb-slot")
                      .attrs({ "data-slot": "", "aria-hidden": "true" }),
                  cells.map((cell, index) =>
                    renderCell(cell, index, contextMenu.trigger),
                  ),
                ),
                contextMenu
                  .positioner(h.div.class("md-positioner"))
                  .children(
                    contextMenu
                      .popup(h.div.class("md-popup nb-menu-popup"))
                      .children(
                        context !== undefined &&
                          MenuEntries(h, contextMenu, contextGroups),
                      ),
                  ),
              ),
          }),
          model.notice !== null
            ? NoticeBar(h, {
                text: noticeText(model.notice),
                action: model.notice._tag === "Deleted" ? "Undo" : "Try again",
                accept:
                  model.notice._tag === "Deleted"
                    ? NotebookViewMessage.ClickedUndoDelete()
                    : NotebookViewMessage.ClickedRetryMove(),
                dismiss: "Dismiss",
                close: NotebookViewMessage.DismissedNotice(),
                ready: connected,
              })
            : orphan !== undefined &&
                NoticeBar(h, {
                  text: `${orphan.label} was deleted elsewhere. The code you typed is kept.`,
                  action: "Add it back",
                  accept: NotebookViewMessage.ClickedRestoreDraft({
                    cell: orphan.cell,
                  }),
                  dismiss: "Discard the code",
                  close: NotebookViewMessage.ClickedDiscardDraft({ cell: orphan.cell }),
                  ready: connected,
                }),
          Dialog(h, {
            props: { open: expanded !== undefined },
            onEmit: {
              RequestedOpen: () => undefined,
              RequestedClose: () => NotebookViewMessage.CollapsedCell(),
              Settled: () => undefined,
            },
            view: (dialog) =>
              h.div.children(
                dialog.portal(h.div)?.children(
                  dialog.backdrop(h.div.class("md-dialog-backdrop")),
                  expanded &&
                    dialog.popup(h.div.class("md-dialog nb-expanded")).children(
                      h.header.class("nb-expanded-head").children(
                        dialog.title(h.h2.class("md-heading")).children(expanded.label),
                        Button(h, { variant: "secondary", size: "sm" })
                          .on("click", NotebookViewMessage.CollapsedCell())
                          .children(Icon(h, "close", 14), "Close expanded cell"),
                      ),
                      renderCell(
                        expanded,
                        Math.max(
                          0,
                          cells.findIndex((cell) => cell.id === expanded.id),
                        ),
                      ),
                    ),
                ),
              ),
          }),
          editable &&
            h.div.class("nb-add").children(
              Button(h, { variant: "quiet", size: "sm" })
                .on("click", NotebookViewMessage.ClickedAddCell({ index: null }))
                .disabled(h.isRunning(Notebook.Edit) || !connected)
                .children(
                  Icon(h, "plus", 14),
                  h.props.selected === null ? "Add a cell" : "Add a cell below",
                ),
            ),
        );
      },
    }),
}).pipe(Component.provide(Table.Copy.layer));
