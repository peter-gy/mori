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
 * An edited cell is written, run and saved by the app's `Sent.ts`, which goes on when the
 * pane closes and when the page loads again. The sent code stays visible until the stream
 * catches up. Until the run is admitted, the cell is locked and says so. A cell whose source sets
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
import * as Popup from "@mori/design/Popup";
import { Button, Icon } from "@mori/design";
import { SrOnly } from "@mori/design/Kit";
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
import { scratchObservation } from "../database/ScratchResult.ts";
import type { ScratchRequest } from "../database/ScratchResult.ts";
import { BindingEditor } from "../inputs/BindingEditor.ts";
import { InputPrompt } from "../inputs/InputPrompt.ts";
import { cellActions, isCellAction } from "./CellActions.ts";
import { KeepCaret } from "./Caret.ts";
import * as CodeVisibility from "./CodeVisibility.ts";
import type { CellActionValue } from "./CellActions.ts";
import * as CellOrder from "./CellOrder.ts";
import {
  CellContent,
  CellDock,
  CellView,
  MenuEntries,
  contextCell,
  factsOf,
  itemsOf,
  labelOf,
  settledCell,
  settledNotebook,
  transfersOf,
  typingOf,
} from "./CellView.ts";
import {
  CellHandle,
  CellName,
  CellNameInput,
  NotebookViewDef,
  NotebookViewMessage,
  activeRun,
  activeRuns,
  shownCode,
  snapshotOf,
} from "./NotebookViewDef.ts";
import type { LivePreview, Notice } from "./NotebookViewDef.ts";
import * as DraftEdits from "./DraftEdits.ts";
import * as Sent from "./Sent.ts";
import * as Typist from "./Typist.ts";
import * as Drafts from "./Drafts.ts";
import { SortCells } from "./SortCells.ts";
import "./notebook.css";

/**
 * How many leading cells mount their editor and their table at once, about a screen of
 * them. Later cells show their code as plain text and their table as an outline of the
 * same size until they come near the visible part of the pane, so a long notebook
 * mounts only what someone reaches.
 */
const eagerCells = 4;

/** Waits while a notice stays up, then reports which notice it was. */
export const WaitBeforeNoticeExpires = Command.make(
  "WaitBeforeNoticeExpires",
  { args: { notice: Schema.Number } },
  () => Effect.sleep("10 seconds"),
);

/** An empty list that is the same each time, so that a cell with nothing keeps its props. */
const none: ReadonlyArray<never> = [];

const toggled = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(id)) {
    next.add(id);
  }
  return next;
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

/** A cell's revision, with the code the page has of it. */
const revisionOf = (
  { etag, version, name, config }: Snapshot.Cell,
  code: string,
  document: string | null,
): typeof Typist.Revision.Type => ({
  code,
  etag,
  version,
  settings: { name, config },
  document,
});

const NotebookViewUpdate = NotebookViewDef.update(($, message) => {
  const target = View.target($.props);
  const snapshot = snapshotOf($.queries.notebook);
  const permits = (operation: string) => snapshot.operations.includes(operation);
  /** Whether someone may ask for `operation` now, on the notebook as it is on screen. */
  const may = (operation: string) =>
    Notebook.ready($.queries.notebook) !== undefined && permits(operation);
  const drafts = Drafts.of($.reads.drafts, target);
  const work = $.reads.sent;
  const isSending = (cell: string) => Sent.isSending(work, target, cell);
  const keep = (cell: string, draft: Drafts.Draft) =>
    Drafts.DraftsMessage.KeptDraft({ target, cell, draft });
  const drop = (cells: ReadonlyArray<string>) =>
    Drafts.DraftsMessage.DroppedDrafts({ target, cells });
  const typing = (cell: string) => Typist.of($.reads.typist, target, cell);
  /** Whether a try of the cell's code is out, whose answer decides what its draft is. */
  const isTrying = (cell: string) => (typing(cell)?.lane.out.length ?? 0) > 0;
  const handOver = (cell: string) => Typist.TypistMessage.HandedOver({ target, cell });
  /** Hands the code someone typed to the host, which runs it if it fits. */
  const type = (cell: Snapshot.Cell, draft: Drafts.Draft) =>
    Typist.TypistMessage.Typed({
      target,
      cell: cell.id,
      label: labelOf(cell),
      draft,
      shown: revisionOf(cell, cell.code ?? "", null),
      saves: permits("notebook.save"),
    });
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

  const runCell = (cell: Snapshot.Cell) =>
    Sent.SentMessage.AskedRun({
      target,
      label: labelOf(cell),
      cells: [{ id: cell.id, etag: cell.etag }],
    });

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

  /** Gives a cell a new name or new settings, over the revision the page knows. */
  const replace = (
    cell: Snapshot.Cell,
    {
      name,
      config,
    }: { readonly name?: string; readonly config?: Partial<Snapshot.CellConfig> },
  ) => {
    const was = Sent.known(work, target, cell);
    if (was.code === null || isSending(cell.id)) {
      return [];
    }
    const whole: Sent.Whole = {
      code: was.code,
      name: name ?? was.name,
      config: { ...was.config, ...config },
    };
    const base = { name: was.etag, version: was.version };
    return [
      change([
        {
          kind: "replace_cell",
          base_etag: base.name,
          cell: Sent.toCell(cell.id, whole),
        },
      ]).pipe(
        Command.match({
          onSuccess: (accepted) =>
            NotebookViewMessage.AcceptedReplace({
              cell: cell.id,
              whole,
              base,
              accepted,
            }),
          onFailure: failed,
        }),
      ),
    ];
  };

  const run = (id: string) => {
    const found = Snapshot.cell(snapshot, id);
    const draft = drafts.get(id);

    if (!may("runtime.run") || found === undefined || isSending(id)) {
      return $.model;
    }

    const cell = Sent.known(work, target, found);
    const step = $.model.livePreview === null ? $ : stoppedPreview();
    if (isTrying(id)) {
      return step.send(
        Typist.Typist,
        Typist.TypistMessage.Forced({ target, cell: id }),
      );
    }
    if (draft === undefined) {
      return step.send(Sent.Sent, runCell(cell));
    }

    const sent = step.send(
      Sent.Sent,
      Sent.SentMessage.SentCode({
        target,
        cell: id,
        label: labelOf(found),
        whole: { code: draft.code, name: cell.name, config: cell.config },
        base: { name: DraftEdits.baseOf(draft, cell), version: cell.version },
        save: permits("notebook.save"),
      }),
    );
    return typing(id) === undefined ? sent : sent.send(Typist.Typist, handOver(id));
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
      ? CellOrder.lift(CellOrder.host(snapshot), $.model.pending, cell, via)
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
          change([
            {
              kind: "delete_cell",
              id,
              base_etag: Sent.known(work, target, found).etag,
            },
          ]).pipe(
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
      Sent.submissionOf(work, target, cell)?.typed === true ||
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
      : step.run(...replace(found, { config: { hideCode: change.hideCode } }));
  };

  const disable = (id: string, disabled: boolean) => {
    const found = Snapshot.cell(snapshot, id);

    return found === undefined || found.code === null || !may("notebook.edit")
      ? $.model
      : $.run(...replace(found, { config: { disabled } }));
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
    FocusedCode: ({ cell }) => $.evolve({ focused: cell }),
    // Focus that moves to another cell's code arrives there first or after.
    BlurredCode: ({ cell }) => {
      const step = $.model.focused === cell ? $.evolve({ focused: null }) : $;
      return typing(cell) === undefined
        ? step
        : step.send(Typist.Typist, Typist.TypistMessage.Left({ target, cell }));
    },
    SelectedProducer: ({ cell }) => $.emit(View.Events.Selected({ cell })),
    UpdatedDraft: ({ cell, code }) => {
      const found = Snapshot.cell(snapshot, cell);
      const draft = drafts.get(cell);

      const was = draft?.was ?? (found === undefined ? null : restoreOf(found));
      if (found === undefined || was === null || isSending(cell)) {
        return $.model;
      }
      // Typing over sent code starts from the revision it wrote.
      const known = Sent.known(work, target, found);
      const tries = may("mori.cell.try") && known.reversible === true;
      // A try that is out can still become the cell's code, so the text stays a draft.
      const origin =
        DraftEdits.typed(draft, known, code) ??
        (tries ? { from: known.code, base: known.etag, conflict: false } : undefined);
      const typed = origin && {
        ...origin,
        code,
        was,
        label: labelOf(found),
        after: snapshot.document?.order[found.index - 1] ?? null,
      };
      const kept = $.send(
        Drafts.Drafts,
        typed === undefined ? drop([cell]) : keep(cell, typed),
      );
      const step =
        tries && typed !== undefined
          ? kept.send(Typist.Typist, type(known, typed))
          : kept;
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
      if (
        !may("mori.sql.preview") ||
        !may("notebook.edit") ||
        found === undefined ||
        found.code === null ||
        isSending(cell)
      ) {
        return $.model;
      }
      const livePreview = nextPreview(
        cell,
        shownCode(found, {
          draft: drafts.get(cell),
          submission: Sent.submissionOf(work, target, found),
        }),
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
    PressedDiscardShortcut: ({ cell }) => {
      if (isSending(cell) || !drafts.has(cell)) {
        return $.model;
      }
      // The code goes back over whatever comes of a try that is out.
      return typing(cell) === undefined
        ? $.send(Drafts.Drafts, drop([cell]))
        : $.send(Typist.Typist, Typist.TypistMessage.Discarded({ target, cell }));
    },
    RequestedOpenCellMenu: ({ cell }) =>
      $.model.lifted === null ? $.evolve({ menu: cell, context: null }) : $.model,
    RequestedCloseCellMenu: () => $.evolve({ menu: null }),
    // A long press in code someone edits selects text there.
    RequestedOpenCellContextMenu: ({ cell }) =>
      $.model.lifted === null && $.model.focused !== cell
        ? $.evolve({ context: cell, menu: null })
        : $.model,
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
      if (
        renaming === null ||
        Notebook.ready($.queries.notebook) === undefined ||
        isSending(renaming.cell)
      ) {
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
        : step.run(...replace(found, { name }));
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
    AcceptedReplace: ({ cell, whole, base, accepted }) => {
      const revision = Notebook.revisionOf(accepted, cell);
      const step = $.run(...saving(accepted));
      return revision === undefined
        ? step
        : step.send(
            Sent.Sent,
            Sent.SentMessage.WroteCell({
              target,
              cell,
              whole,
              base,
              revision: { name: revision.etag, version: revision.version },
            }),
          );
    },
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
              return draft !== undefined &&
                !isTrying(cell.id) &&
                DraftEdits.landed(draft, cell)
                ? [cell.id]
                : [];
            })
          : [];

      const changed = step
        .evolve({
          ...observe($.model, results),
          code: (code) => CodeVisibility.prune(code, snapshot, $.props.selected),
          expanded: known,
          menu: known,
          context: known,
          focused: known,
          pending: next.pending,
          lifted:
            lifted !== null &&
            CellOrder.host(snapshot) !== undefined &&
            // A cell on its own has no handle, so nothing would end its lift.
            snapshot.cells.length > 1 &&
            Snapshot.cell(snapshot, lifted.cell) !== undefined
              ? lifted
              : null,
          renaming: (renaming) =>
            renaming !== null && Snapshot.cell(snapshot, renaming.cell) !== undefined
              ? renaming
              : null,
        })
        .run(...next.commands);
      const told =
        landed.length === 0 ? changed : changed.send(Drafts.Drafts, drop(landed));

      const typed = snapshot.cells.flatMap((cell) =>
        typing(cell.id) === undefined || cell.code === null
          ? []
          : [
              {
                id: cell.id,
                shown: revisionOf(cell, cell.code, snapshot.document?.etag ?? null),
              },
            ],
      );

      return snapshot.phase !== "live" || typed.length === 0
        ? told
        : told.send(
            Typist.Typist,
            Typist.TypistMessage.SawCells({
              target,
              document: snapshot.document?.version ?? 0,
              cells: typed,
            }),
          );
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
    selections: new Map<string, ScratchRequest>(),
    livePreview: null,
    previewRevision: 0,
    expanded: null,
    menu: null,
    context: null,
    focused: null,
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
        const connected = Notebook.ready(h.queries.notebook) !== undefined;
        const target = View.target(h.props);
        const drafts = Drafts.of(h.reads.drafts, target);
        const work = h.reads.sent;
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
        // The menus of the cells, which `h.lazy` draws, need it here as well.
        const keep = Popup.keeper(h);
        const notebook = h.div
          .class("nb")
          .attr("data-compact", h.reads.frame.compact ? "" : undefined);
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
            editing:
              drafts.has(cell.id) ||
              Sent.submissionOf(work, target, cell)?.typed === true,
          });
        const { compact } = h.reads.frame;
        const running = activeRuns(snapshot);
        const shared = settledNotebook({
          target,
          operations: snapshot.operations,
          connected,
          canRun: Snapshot.canRun(snapshot),
          scratchSql: snapshot.language === "sql",
          names: Snapshot.names(snapshot),
          catalog,
          downloading: h.isRunning(Notebook.DownloadOutput),
          reorderable,
          docked: compact,
          commits: Snapshot.canCommitBinding(snapshot),
          count,
        });
        const answerable = Snapshot.canReply(snapshot) ? snapshot.prompts : [];
        // A live value shows in the cell that defines it. Above the cells, its control
        // would push the whole document down when a first run declares it.
        const definer = (binding: Snapshot.Binding) =>
          cells.find((cell) => cell.defs.includes(binding.id))?.id;
        const live = Map.groupBy(snapshot.bindings, definer);
        const loose = live.get(undefined) ?? none;
        const inputsOf = ({ output }: Snapshot.Cell) =>
          snapshot.operations.includes("mori.result.solve") &&
          output?.results !== undefined
            ? snapshot.bindings.filter(({ id }) => output.results?.inputs.includes(id))
            : none;
        const busy = Snapshot.active(snapshot);
        const propsOf = (cell: Snapshot.Cell, index: number, expanded: boolean) => {
          const selection = model.selections.get(cell.id);
          const planned = transfers?.get(cell.id);
          return settledCell({
            notebook: shared,
            cell,
            index,
            draft: drafts.get(cell.id),
            submission: Sent.submissionOf(work, target, cell),
            sending: Sent.isSending(work, target, cell.id),
            typing: typingOf(snapshot, Typist.of(h.reads.typist, target, cell.id)),
            selected: h.props.selected === cell.id,
            folded: model.folded.has(cell.id),
            answers:
              cell.inputs.length === 0
                ? none
                : answerable.flatMap((prompt) =>
                    prompt.cell === cell.id ? [prompt.input.id] : [],
                  ),
            active:
              selection?.kind === "accepted"
                ? activeRun(snapshot, cell.id, selection)?.id
                : running.get(cell.id),
            menu: !expanded && model.menu === cell.id,
            link: Object.hasOwn(snapshot.links, cell.id)
              ? snapshot.links[cell.id]
              : undefined,
            transfers: planned === undefined ? none : transfersOf(planned),
            waitsFor: Snapshot.cell(snapshot, cell.waitsFor)?.label ?? null,
            bindings: live.get(cell.id) ?? none,
            inputs: inputsOf(cell),
            // Only a live value waits for a run, so no other cell draws for one.
            busy: busy && (live.has(cell.id) || inputsOf(cell).length > 0),
            near: expanded || index < eagerCells || model.near.has(cell.id),
            selection,
            observation:
              selection === undefined
                ? undefined
                : scratchObservation(snapshot, selection),
            livePreview: model.livePreview?.cell === cell.id ? model.livePreview : null,
            expanded,
            renaming:
              !expanded && model.renaming?.cell === cell.id
                ? model.renaming.value
                : undefined,
            code: overrides.get(cell.id),
          });
        };
        const withCode = snapshot.cells.filter((cell) => cell.code !== null);
        const anyHidden = withCode.some((cell) => !codeShown(cell));
        const context = Snapshot.cell(snapshot, model.context);
        const contextGroups =
          context === undefined
            ? []
            : cellActions(
                factsOf(
                  propsOf(
                    context,
                    cells.findIndex((cell) => cell.id === context.id),
                    false,
                  ),
                ),
              );

        // The cells are built here rather than in the context menu's view below, which
        // runs after this view has returned, when `h.lazy` has forgotten what it did not
        // see used.
        const drawn = cells.map((cell, index) => {
          const props = propsOf(cell, index, false);
          return { props, content: h.lazy(CellContent, cell.id, props) };
        });

        const expandedCell = (cell: Snapshot.Cell) => {
          const props = propsOf(
            cell,
            Math.max(
              0,
              cells.findIndex((candidate) => candidate.id === cell.id),
            ),
            true,
          );
          return CellView(
            h,
            props,
            {
              glow: undefined,
              active: false,
              lifted: false,
              insertable: false,
              context: null,
              still: true,
            },
            CellContent(h, cell.id, props),
            undefined,
          );
        };

        const inHand = model.menu ?? model.focused ?? h.props.selected;
        const docked = compact
          ? drawn.find(({ props }) => props.cell.id === inHand)
          : undefined;

        const list = h.div.class("nb-cells");
        const sheet = h.div.class("nb-sheet");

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
          scratch.length > 0 &&
            h.section
              .key("scratch-prompts")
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
                      writable: Snapshot.canReply(snapshot),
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
              (compact ? sheet.onMount(KeepCaret()) : sheet).children(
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
                  drawn.map(({ props, content }) =>
                    CellView(
                      h,
                      props,
                      {
                        glow: glowOf(model.glowing, props.cell),
                        active:
                          model.menu === props.cell.id ||
                          model.context === props.cell.id,
                        lifted: keyboard?.cell === props.cell.id,
                        insertable: insertable && model.lifted === null,
                        context: model.context,
                        still: model.lifted !== null,
                      },
                      content,
                      contextMenu.trigger,
                    ),
                  ),
                ),
                contextMenu
                  .positioner(h.div.class("md-positioner"))
                  .children(
                    contextMenu
                      .popup(h.div.class("md-popup nb-menu-popup"))
                      .children(
                        ...keep("context", contextMenu, () =>
                          MenuEntries(h, contextMenu, contextGroups),
                        ),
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
                  dialog.popup(h.div.class("md-dialog nb-expanded")).children(
                    ...keep("expanded", dialog, () =>
                      expanded === undefined
                        ? []
                        : [
                            h.header.class("nb-expanded-head").children(
                              dialog
                                .title(h.h2.class("md-heading"))
                                .children(expanded.label),
                              Button(h, { variant: "secondary", size: "sm" })
                                .on("click", NotebookViewMessage.CollapsedCell())
                                .children(Icon(h, "close", 14), "Close expanded cell"),
                            ),
                            expandedCell(expanded),
                          ],
                    ),
                  ),
                ),
              ),
          }),
          loose.length > 0 &&
            h.section
              .key("live-bindings")
              .class("input-group")
              .attr("aria-label", "Live bindings")
              .children(
                h.h2.children("Live bindings"),
                loose.map((binding) =>
                  BindingEditor(h, {
                    key: JSON.stringify([binding.runtime_id, binding.id]),
                    props: {
                      target,
                      binding,
                      writable: canCommit,
                      ready: connected,
                      busy,
                    },
                  }),
                ),
              ),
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
          docked !== undefined && model.lifted === null && CellDock(h, docked.props),
        );
      },
    }),
}).pipe(Component.provide(Table.Copy.layer));
