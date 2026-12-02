/**
 * The notebook as a document: what each cell produced, with its code to read, edit
 * and run in place.
 *
 * A cell's output reads first. Cells with hidden source and cells displaying prose,
 * tables, charts or images reveal their available code on selection or edit. A cell
 * showing a bare value ordinarily keeps its definition beside it. The code is
 * highlighted in its language as it is typed. A thin gutter beside each cell carries
 * its state, and the cell's actions, run and a menu, appear beside it on hover and
 * focus.
 *
 * A draft remembers the cell's etag from the keystroke that started it, and its edit
 * names that etag, so a change another client made while it was typed fails with
 * `412` instead of being overwritten. The draft is kept, rebased on the etag the host
 * reported, and marked, so running it again replaces theirs on purpose.
 *
 * An edited cell submits its run with the cell etag the edit returned. The host
 * admits the run before the view requests a save, which can change cell revisions.
 * The draft stays visible until the stream catches up. While the edit or run request
 * is pending, the view keeps the Run control disabled. A cell whose source sets
 * parameters, as its host declares in `mori.syntax`, has controls that edit each
 * literal and can run the accepted revision. A cell with SQL opens in the SQL editor,
 * which completes, comments, and runs the SQL inside the span the host declared.
 *
 * A cell waiting at Python's `input()` shows its prompt where the console reached it,
 * with a field to answer when the notebook permits `input.reply`.
 *
 * A cell whose first line names its engine, as a composite notebook's `%%sql` and
 * `%%js` cells do, shows that engine's logo beside its name.
 *
 * @module
 */
import { LinkedSource } from "../../components/LinkedSource.ts";
import { Command, Component, Mount, UiSchema } from "@effect/ui";
import { Dialog, Menu, ToastProvider } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import {
  Button,
  Icon,
  Kbd,
  Logo,
  TipButton,
  cellEngineLabel,
  cellLogo,
} from "@mori/design";
import type { IconName } from "@mori/design";
import { CodeTokens, editorSize, languageOf } from "@mori/design/Code";
import type { Language } from "@mori/design/Code";
import type * as Sql from "@mori/protocol/Sql";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  AfterglowFields,
  ChangedNotebook,
  delayOf,
  glows,
  initial,
  observe,
  resultsOf,
} from "../../components/Afterglow.ts";
import { TrackNear } from "../../components/Approach.ts";
import { CellOutputView, ConsoleEntryView } from "../../components/Media.ts";
import { failure, notice } from "../../components/Notice.ts";
import { SaveDecisionProvider, decide } from "../../components/SaveDecision.ts";
import { Reveal } from "../../components/Reveal.ts";
import { duration, explain, statusText } from "../../components/Result.ts";
import * as CellOrder from "./CellOrder.ts";
import { BindingEditor } from "../inputs/BindingEditor.ts";
import { InputPrompt } from "../inputs/InputPrompt.ts";
import { SourceParameter } from "../inputs/SourceParameter.ts";
import {
  ScratchRequest,
  ScratchResult,
  scratchObservation,
} from "../database/ScratchResult.ts";
import { SqlEditor } from "./SqlEditor.ts";
import "./notebook.css";
import "./sql-editor.css";

const cellDragType = "application/x-mori-cell";

const Draft = Schema.Struct({
  code: Schema.String,
  /** The cell's etag when the draft began, which its edit names as the precondition. */
  base: Schema.String,
  /** Set until the edit or its run request settles. */
  sending: Schema.Boolean,
  /** The accepted cell etag, used until the stream catches up. */
  accepted: Schema.NullOr(Schema.String),
  /** Set when another client's change made the draft's edit fail. */
  conflict: Schema.Boolean,
});
type Draft = typeof Draft.Type;

/** Drafts by cell id. A `Map`, so an id such as `constructor` is just a key. */
type Drafts = ReadonlyMap<string, Draft>;

const LivePreview = Schema.Struct({
  cell: Schema.String,
  code: Schema.String,
  revision: Schema.Number,
  output: Schema.NullOr(Snapshot.Media),
  error: Schema.NullOr(Schema.String),
});
type LivePreview = typeof LivePreview.Type;

const NotebookViewMessage = UiSchema.TaggedEnum({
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
  StartedCellDrag: { cell: Schema.String },
  EndedCellDrag: {},
  HoveredPlacement: {
    anchor: Schema.String,
    side: Schema.Literals(["before", "after"]),
  },
  LeftPlacement: { anchor: Schema.String },
  DroppedCell: { cell: Schema.String, anchor: Schema.String, after: Schema.Boolean },
  MovedByKey: { cell: Schema.String, down: Schema.Boolean },
  FailedMove: { error: Notebook.OperationFailed },
  ClickedAddCell: {},
  ApproachedCells: { cells: Schema.Array(Schema.String) },
  SucceededEdit: { cell: Schema.String, accepted: Notebook.Accepted },
  AcceptedStructure: {
    accepted: Notebook.Accepted,
    announcement: Schema.optional(Schema.String),
  },
  SucceededCreate: { cell: Schema.String, accepted: Notebook.Accepted },
  ChangedNotebook,
  FinishedEditRun: {
    cell: Schema.String,
    accepted: Notebook.Accepted,
    error: Schema.NullOr(Notebook.OperationFailed),
  },
  SucceededSave: { etag: Schema.String },
  ClickedDownloadOutput: { id: Schema.String, revision: Schema.String },
  FailedEdit: { cell: Schema.String, error: Notebook.OperationFailed },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
  FailedOperation: { error: Notebook.OperationFailed },
});

/**
 * How many leading cells always mount their editor. Later cells show their code as
 * plain text until they come near the visible part of the pane, so a long notebook
 * mounts editors and highlighting only for the cells someone reaches.
 */
const eagerCells = 24;

const NotebookViewDef = Html.component({
  name: "NotebookView",
  props: View.Props,
  restore: (model) => ({ ...model, livePreview: null }),
  model: Schema.Struct({
    drafts: Schema.ReadonlyMap(Schema.String, Draft),
    selections: Schema.ReadonlyMap(Schema.String, ScratchRequest),
    livePreview: Schema.NullOr(LivePreview),
    previewRevision: Schema.Number,
    expanded: Schema.NullOr(Schema.String),
    /** The cell whose action menu is open. */
    menu: Schema.NullOr(Schema.String),
    /** Cells past the first {@link eagerCells} that came near enough to edit. */
    near: Schema.ReadonlySet(Schema.String),
    drag: Schema.NullOr(CellOrder.Move),
    moveAnnouncement: Schema.String,
    placement: Schema.NullOr(
      Schema.Struct({
        anchor: Schema.String,
        side: Schema.Literals(["before", "after"]),
      }),
    ),
    ...AfterglowFields,
  }),
  message: NotebookViewMessage,
  events: View.Events,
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

const snapshotOf = (
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, Notebook.Disconnected>,
) => (AsyncResult.isSuccess(result) ? result.value : Snapshot.empty);

/** Whether the stream has caught up with or passed an accepted draft. */
const superseded = (cell: Snapshot.Cell, draft: Draft) =>
  draft.accepted !== null && (cell.etag === draft.accepted || cell.etag !== draft.base);

/** The code the editor shows: the draft while it is still ahead of the stream. */
const shownCode = (cell: Snapshot.Cell, draft: Draft | undefined) =>
  draft === undefined || superseded(cell, draft) ? (cell.code ?? "") : draft.code;

/** A source parameter waits while the code editor holds a draft of its cell. */
const hasDraft = (cell: Snapshot.Cell, draft: Draft | undefined) =>
  draft !== undefined && !superseded(cell, draft);

const withDraft = (drafts: Drafts, cell: string, draft: Draft): Drafts =>
  new Map(drafts).set(cell, draft);

const withoutDraft = (drafts: Drafts, cell: string): Drafts => {
  const next = new Map(drafts);
  next.delete(cell);

  return next;
};

/** The drafts the stream has caught up with, and those of deleted cells, removed. */
const settled = (drafts: Drafts, snapshot: Snapshot.Snapshot): Drafts => {
  if (snapshot.phase !== "live" || drafts.size === 0) {
    return drafts;
  }
  const cells = new Map(snapshot.cells.map((cell) => [cell.id, cell]));

  return new Map(
    [...drafts].filter(([id, draft]) => {
      const cell = cells.get(id);

      return cell !== undefined && (draft.sending || !superseded(cell, draft));
    }),
  );
};

const NotebookViewUpdate = NotebookViewDef.update(($, message) => {
  const target = View.target($.props);
  const snapshot = snapshotOf($.queries.notebook);
  const permits = (operation: string) => snapshot.operations.includes(operation);
  const failed = (error: Notebook.OperationFailed) =>
    NotebookViewMessage.FailedOperation({ error });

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

  const run = (id: string) => {
    const cell = Snapshot.cell(snapshot, id);
    const draft = $.model.drafts.get(id);

    if (!permits("runtime.run") || cell === undefined || draft?.sending === true) {
      return $.model;
    }

    const step = $.model.livePreview === null ? $ : stoppedPreview();
    if (draft === undefined || draft.accepted !== null) {
      return step.run(
        runCell(
          id,
          draft !== undefined && draft.accepted !== null && !superseded(cell, draft)
            ? draft.accepted
            : cell.etag,
        ),
      );
    }

    return step
      .evolve({
        drafts: (drafts) => withDraft(drafts, id, { ...draft, sending: true }),
      })
      .run(
        Notebook.Edit.make({
          target,
          changes: [Notebook.replace(cell, draft.code, draft.base)],
        }).pipe(
          Command.match({
            onSuccess: (accepted) =>
              NotebookViewMessage.SucceededEdit({ cell: id, accepted }),
            onFailure: (error) => NotebookViewMessage.FailedEdit({ cell: id, error }),
          }),
        ),
      );
  };

  const move = (
    gesture: CellOrder.Move | undefined,
    anchor: string | undefined,
    after: boolean,
  ) => {
    const step = $.evolve({ drag: null, placement: null });
    if (!permits("notebook.edit") || gesture === undefined || anchor === undefined) {
      return step;
    }
    const change = CellOrder.place(gesture, anchor, after);
    return change === undefined
      ? step
      : step.run(
          Notebook.Edit.make({ target, changes: [change] }).pipe(
            Command.match({
              onSuccess: (accepted) =>
                NotebookViewMessage.AcceptedStructure({
                  accepted,
                  announcement: `Moved ${Snapshot.cell(snapshot, gesture.cell)?.label ?? gesture.cell} to position ${change.order.indexOf(gesture.cell) + 1} of ${change.order.length}.`,
                }),
              onFailure: (error) => NotebookViewMessage.FailedMove({ error }),
            }),
          ),
        );
  };
  const moveOne = (cell: string, down: boolean) => {
    const gesture = CellOrder.capture(snapshot, cell);
    return move(
      gesture,
      gesture?.order[gesture.order.indexOf(cell) + (down ? 1 : -1)],
      down,
    );
  };

  const remove = (id: string) => {
    const found = Snapshot.cell(snapshot, id);

    return found === undefined
      ? $.model
      : $.run(
          Notebook.Edit.make({ target, changes: [Notebook.remove(found)] }).pipe(
            Command.match({
              onSuccess: (accepted) =>
                NotebookViewMessage.AcceptedStructure({ accepted }),
              onFailure: failed,
            }),
          ),
        );
  };

  // Selecting a cell shows its code, and selecting it again clears the selection.
  const toggle = (cell: string) =>
    $.emit(View.Events.Selected({ cell: cell === $.props.selected ? null : cell }));

  return NotebookViewMessage.match(message, {
    ClickedCell: ({ cell }) => toggle(cell),
    SelectedProducer: ({ cell }) => $.emit(View.Events.Selected({ cell })),
    UpdatedDraft: ({ cell, code }) => {
      const found = Snapshot.cell(snapshot, cell);
      const draft = $.model.drafts.get(cell);

      if (found === undefined || draft?.sending === true) {
        return $.model;
      }
      // The first keystroke records the etag the draft starts from, and later ones
      // keep it. Typing over an accepted draft starts from the revision it wrote.
      const base =
        draft === undefined
          ? found.etag
          : draft.accepted === null
            ? draft.base
            : superseded(found, draft)
              ? found.etag
              : draft.accepted;
      const conflict = draft !== undefined && draft.accepted === null && draft.conflict;

      const step = $.evolve({
        drafts: (drafts) =>
          code === (found.code ?? "") && base === found.etag && !conflict
            ? withoutDraft(drafts, cell)
            : withDraft(drafts, cell, {
                code,
                base,
                sending: false,
                accepted: null,
                conflict,
              }),
      });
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
      const draft = $.model.drafts.get(cell);
      if (
        !Notebook.ready($.queries.notebook) ||
        !permits("mori.sql.preview") ||
        !permits("notebook.edit") ||
        found === undefined ||
        found.code === null ||
        draft?.sending === true
      ) {
        return $.model;
      }
      const livePreview = nextPreview(cell, shownCode(found, draft));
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
        !Notebook.ready($.queries.notebook) ||
        !permits("runtime.execute") ||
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
    CancelledRun: ({ run }) =>
      permits("runtime.cancel")
        ? $.run(
            Notebook.Cancel.make({ target, run }).pipe(
              Command.match({
                onSuccess: () => Component.noop,
                onFailure: failed,
              }),
            ),
          )
        : $.model,
    CollapsedCell: () => $.evolve({ expanded: null }),
    PressedRun: ({ cell }) => run(cell),
    PressedDiscardShortcut: ({ cell }) =>
      $.model.drafts.get(cell)?.sending === true
        ? $.model
        : $.evolve({ drafts: (drafts) => withoutDraft(drafts, cell) }),
    RequestedOpenCellMenu: ({ cell }) => $.evolve({ menu: cell }),
    RequestedCloseCellMenu: () => $.evolve({ menu: null }),
    StartedCellDrag: ({ cell }) =>
      $.evolve({ drag: CellOrder.capture(snapshot, cell) ?? null, placement: null }),
    EndedCellDrag: () => $.evolve({ drag: null, placement: null }),
    HoveredPlacement: ({ anchor, side }) =>
      $.model.drag === null ||
      $.model.drag.cell === anchor ||
      ($.model.placement?.anchor === anchor && $.model.placement.side === side)
        ? $.model
        : $.evolve({ placement: { anchor, side } }),
    LeftPlacement: ({ anchor }) =>
      $.model.placement?.anchor === anchor ? $.evolve({ placement: null }) : $.model,
    DroppedCell: ({ cell, anchor, after }) =>
      move($.model.drag?.cell === cell ? $.model.drag : undefined, anchor, after),
    MovedByKey: ({ cell, down }) => moveOne(cell, down),
    FailedMove: ({ error }) =>
      $.send(
        ToastProvider,
        notice(
          error.status === 412
            ? {
                id: "cell-order-conflict",
                title: "Cell order changed",
                description:
                  "Another edit changed the order. Move the cell again in the current order.",
                type: "error",
              }
            : failure(error),
        ),
      ),
    // The menu asks to close as it reports the pick, so the pick only acts.
    PickedCellMenuAction: ({ cell, action }) => {
      switch (action) {
        case "up":
        case "down":
          return moveOne(cell, action === "down");
        case "code":
          return toggle(cell);
        case "run":
          return run(cell);
        case "expand":
          return $.evolve({ expanded: cell, menu: null });
        case "delete":
          return remove(cell);
        default:
          return $.model;
      }
    },
    ClickedAddCell: () => {
      const created = Notebook.create(snapshot, "", $.props.selected);

      return $.run(
        Notebook.Edit.make({ target, changes: created.changes }).pipe(
          Command.match({
            onSuccess: (accepted) =>
              NotebookViewMessage.SucceededCreate({ cell: created.id, accepted }),
            onFailure: failed,
          }),
        ),
      );
    },
    SucceededEdit: ({ cell, accepted }) => {
      const etag = Notebook.acceptedEtag(accepted, cell);
      const step = $.evolve({
        drafts: (drafts) => {
          const draft = drafts.get(cell);

          return draft === undefined || etag === undefined
            ? withoutDraft(drafts, cell)
            : withDraft(drafts, cell, {
                ...draft,
                accepted: etag,
                conflict: false,
              });
        },
      });

      return etag === undefined
        ? step.run(...saving(accepted))
        : step.run(runCell(cell, etag, accepted));
    },
    FinishedEditRun: ({ cell, accepted, error }) => {
      const next = $.evolve({
        drafts: (drafts) => {
          const draft = drafts.get(cell);
          return draft === undefined
            ? drafts
            : settled(withDraft(drafts, cell, { ...draft, sending: false }), snapshot);
        },
      });
      const step =
        error === null ? next : next.send(ToastProvider, notice(failure(error)));
      // Runtime startup can reload a saved document. The host captures the source
      // at run admission, before a save can rewrite it.
      return error?.status === 412 ? step : step.run(...saving(accepted));
    },
    AcceptedStructure: ({ accepted, announcement }) =>
      $.evolve({ moveAnnouncement: announcement ?? "" }).run(...saving(accepted)),
    SucceededCreate: ({ cell, accepted }) =>
      $.emit(View.Events.Selected({ cell })).run(...saving(accepted)),
    ChangedNotebook: ({ results }) => {
      const preview = $.model.livePreview;
      const stop =
        preview !== null &&
        (!Notebook.ready($.queries.notebook) ||
          !permits("mori.sql.preview") ||
          !permits("notebook.edit") ||
          (Snapshot.cell(snapshot, preview.cell)?.code ?? null) === null);
      const step = stop ? stoppedPreview() : $;
      return step.evolve({
        ...observe($.model, results),
        drafts: (drafts) => settled(drafts, snapshot),
        expanded: (id) => (Snapshot.cell(snapshot, id) === undefined ? null : id),
      });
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
    FailedEdit: ({ cell, error }) =>
      $.evolve({
        drafts: (drafts) => {
          const draft = drafts.get(cell);

          if (draft === undefined) {
            return drafts;
          }

          // Rebased on the cell as the host has it now, the draft replaces that
          // revision when it runs again, and says so until then.
          return withDraft(
            drafts,
            cell,
            error.status === 412
              ? {
                  ...draft,
                  sending: false,
                  base:
                    error.current ?? Snapshot.cell(snapshot, cell)?.etag ?? draft.base,
                  conflict: true,
                }
              : { ...draft, sending: false },
          );
        },
      }).send(ToastProvider, notice(failure(error))),
    FailedSave: ({ etag, error }) =>
      $.send(SaveDecisionProvider, decide(target, etag, error)),
    FailedOperation: ({ error }) => $.send(ToastProvider, notice(failure(error))),
  });
});

const EngineBadge = NotebookViewDef.fragment(
  (h, engine: string, code: string | null) => {
    const logo = cellLogo(engine);
    const marker = code?.startsWith("%%") ? `%%${engine}` : cellEngineLabel(engine);

    return h.span
      .class("nb-engine md-mono")
      .attrs({ title: cellEngineLabel(engine), "data-engine": engine })
      .children(logo !== undefined && Logo(h, logo, 13), marker);
  },
);

interface CellAction {
  readonly value: "code" | "run" | "delete" | "up" | "down" | "expand";
  readonly label: string;
  readonly icon: IconName;
  readonly disabled: boolean;
}

/** A cell's action menu, opened from the gutter. */
const CellMenu = NotebookViewDef.fragment(
  (h, cell: Snapshot.Cell, open: boolean, actions: ReadonlyArray<CellAction>) =>
    Menu(h, {
      key: `menu-${cell.id}`,
      props: {
        open,
        items: actions.map(({ value, label, disabled }) => ({
          value,
          label,
          disabled,
        })),
        side: "bottom",
        align: "start",
        sideOffset: 4,
      },
      onEmit: {
        RequestedOpen: () =>
          NotebookViewMessage.RequestedOpenCellMenu({ cell: cell.id }),
        RequestedClose: () => NotebookViewMessage.RequestedCloseCellMenu(),
        Picked: ({ value }) =>
          NotebookViewMessage.PickedCellMenuAction({ cell: cell.id, action: value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      view: (menu) =>
        h.div.class("nb-menu").children(
          menu
            .trigger({
              element: h.button
                .class("md-icon-button nb-tool")
                .attrs({ "aria-label": `Actions for ${cell.label}`, title: "Actions" }),
            })
            .children(Icon(h, "more", 16)),
          menu.positioner(h.div.class("md-positioner")).children(
            menu.popup(h.div.class("md-popup nb-menu-popup")).children(
              open &&
                actions.map((action) =>
                  menu
                    .item({
                      element: h.div
                        .class("md-option")
                        .attr(
                          "data-tone",
                          action.value === "delete" ? "danger" : undefined,
                        ),
                      value: action.value,
                    })
                    .children(
                      Icon(h, action.icon, 15),
                      h.span.class("md-option-text").children(action.label),
                    ),
                ),
            ),
          ),
        ),
    }),
);

/** A cell's state in a word or two, with an outdated cell's reason. */
const stateText = (cell: Snapshot.Cell) =>
  cell.status === "outdated" && cell.reason !== null
    ? `outdated · ${cell.detail !== null && explain(cell.detail).via.length > 0 ? "upstream" : cell.reason}`
    : statusText(cell);

const CellView = NotebookViewDef.fragment(
  (
    h,
    cell: Snapshot.Cell,
    draft: Draft | undefined,
    editable: boolean,
    runnable: boolean,
    inputActions: {
      readonly answer: ReadonlySet<string>;
      readonly edit: boolean;
      readonly run: boolean;
      readonly save: boolean;
    },
    glowing: boolean,
    menu: boolean,
    language: Language,
    link: Snapshot.Snapshot["links"][string] | undefined,
    handoffs: ReadonlyArray<Composite.Handoff>,
    near: boolean,
    snapshot: Snapshot.Snapshot,
    catalog: Sql.Catalog | undefined,
    selection: ScratchRequest | undefined,
    livePreview: LivePreview | null,
    expanded: boolean,
    order:
      | { readonly count: number; readonly placement: "before" | "after" | undefined }
      | undefined,
  ) => {
    const operations = snapshot.operations;
    const selected = h.props.selected === cell.id;
    const code = shownCode(cell, draft);
    const frame = Snapshot.sqlFrame(cell);
    const sql = frame !== undefined;
    const active = snapshot.runs.find(
      (run) =>
        run.status !== "completed" &&
        ((selection?.kind === "accepted" && run.id === selection.run) ||
          run.cells.includes(cell.id) ||
          snapshot.executions.some(
            (execution) => execution.run === run.id && execution.cell === cell.id,
          )),
    );
    const connected = snapshot.phase === "live" && snapshot.connection === "connected";
    const cancel =
      connected && operations.includes("runtime.cancel") ? active?.id : undefined;
    const dirty = draft !== undefined && draft.accepted === null;
    const conflict = dirty && draft.conflict;
    const sending = draft?.sending === true;
    const took =
      cell.startedAt !== null && cell.completedAt !== null
        ? duration(cell.completedAt - cell.startedAt)
        : null;
    // Console entries and inputs share one sequence, so a prompt shows where the
    // execution reached it.
    const io = [
      ...cell.console.map((entry) => ({ seq: entry.seq, entry, input: null })),
      ...cell.inputs.map((input) => ({ seq: input.seq, entry: null, input })),
    ].sort((a, b) => a.seq - b.seq);
    const output = cell.output !== null || io.length > 0 || cell.error !== null;
    const collapsed =
      cell.config.hideCode ||
      (cell.output !== null &&
        cell.error === null &&
        io.length === 0 &&
        /^(text\/html|text\/markdown|image\/)/.test(cell.output.mimetype));
    const showsCode =
      cell.code !== null && (!collapsed || selected || draft !== undefined || expanded);
    const actions: ReadonlyArray<CellAction> = [
      ...(sql && cell.code !== null && !expanded
        ? [
            {
              value: "expand" as const,
              label: "Expand cell",
              icon: "split" as const,
              disabled: false,
            },
          ]
        : []),
      ...(collapsed && cell.code !== null
        ? [
            {
              value: "code" as const,
              label: showsCode && selected ? "Hide code" : "Show code",
              icon: "code" as const,
              disabled: false,
            },
          ]
        : []),
      ...(runnable
        ? [
            {
              value: "run" as const,
              label: "Run cell",
              icon: "play" as const,
              disabled: sending,
            },
          ]
        : []),
      ...(order === undefined
        ? []
        : [
            {
              value: "up" as const,
              label: "Move up",
              icon: "arrow-up" as const,
              disabled: cell.index === 0,
            },
            {
              value: "down" as const,
              label: "Move down",
              icon: "arrow-down" as const,
              disabled: cell.index === order.count - 1,
            },
          ]),
      ...(editable
        ? [
            {
              value: "delete" as const,
              label: "Delete cell",
              icon: "trash" as const,
              disabled: false,
            },
          ]
        : []),
    ];
    let article = h.article
      .key(cell.id)
      .class("nb-cell")
      .attrs({
        "data-status": cell.status,
        "data-collapsed": !showsCode && !output && cell.code !== null ? "" : undefined,
        "data-placement": order?.placement,
        "data-engine": cell.engine ?? undefined,
        "data-selected": selected ? "" : undefined,
        "data-dirty": dirty ? "" : undefined,
        "data-menu": menu ? "" : undefined,
        "aria-label": `Cell ${cell.index + 1}: ${cell.label}`,
      });

    let label = h.button
      .class("nb-label md-mono")
      .attrs({
        type: "button",
        "aria-pressed": selected ? "true" : "false",
        title: selected ? "Clear the selection" : "Select this cell",
      })
      .on("click", NotebookViewMessage.ClickedCell({ cell: cell.id }));
    if (order !== undefined) {
      label = label
        .attrs({
          title:
            "Drag to reorder. Use Alt and the up or down arrow keys to move one position.",
          "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
        })
        .draggable({ [cellDragType]: cell.id }, { effectAllowed: "move" })
        .on("dragstart", NotebookViewMessage.StartedCellDrag({ cell: cell.id }))
        .on("dragend", NotebookViewMessage.EndedCellDrag())
        .on(
          "keydown",
          ({ alt, key }) =>
            alt && (key === "ArrowUp" || key === "ArrowDown")
              ? NotebookViewMessage.MovedByKey({
                  cell: cell.id,
                  down: key === "ArrowDown",
                })
              : undefined,
          { preventDefault: true },
        );
      article = article
        .dropTarget({ accepts: [cellDragType], dropEffect: "move" })
        .on("dragover", ({ y, height }) =>
          NotebookViewMessage.HoveredPlacement({
            anchor: cell.id,
            side: y >= height / 2 ? "after" : "before",
          }),
        )
        .on("dragleave", NotebookViewMessage.LeftPlacement({ anchor: cell.id }))
        .on("drop", ({ data, y, height }) =>
          NotebookViewMessage.DroppedCell({
            cell: data[cellDragType] ?? "",
            anchor: cell.id,
            after: y >= height / 2,
          }),
        );
    }
    return (
      selected && !expanded ? article.onMount(Reveal({ id: cell.id })) : article
    ).children(
      h.span
        .class("nb-state")
        .attrs({ "aria-hidden": "true", title: cell.detail ?? stateText(cell) }),
      glowing &&
        cell.execution !== null &&
        h.span
          .key(`glow-${cell.execution}`)
          .class("nb-glow")
          .style({ animationDelay: delayOf(cell.layer) }),
      h.header.class("nb-caption").children(
        cell.engine !== null && EngineBadge(h, cell.engine, cell.code),
        label.children(order !== undefined && Icon(h, "grip", 12), cell.label),
        cell.status !== "current" &&
          h.span
            .class("nb-status")
            .attrs({ "data-tone": cell.status, title: cell.detail ?? undefined })
            .children(stateText(cell)),
        dirty && !conflict && h.span.class("nb-flag").children("edited here"),
        conflict &&
          h.span
            .class("nb-flag")
            .attr("data-tone", "outdated")
            .children("changed elsewhere"),
        took !== null &&
          cell.status === "current" &&
          h.span.class("nb-time md-data").children(took),
        showsCode &&
          runnable &&
          editable &&
          h.span
            .class("nb-keys")
            .attr(
              "title",
              sql
                ? "Ctrl or Command+Enter runs selected SQL. Shift+Enter runs the cell."
                : undefined,
            )
            .children(Kbd(h).children("⇧↵"), "runs"),
      ),
      h.div.class("nb-tools").children(
        cancel !== undefined && sql
          ? TipButton(h, {
              key: `cancel-${cell.id}`,
              props: { label: "Cancel run", icon: "stop" },
              onEmit: {
                Pressed: () => NotebookViewMessage.CancelledRun({ run: cancel }),
              },
            })
          : runnable &&
              TipButton(h, {
                key: `run-${cell.id}`,
                props: {
                  label: conflict
                    ? "Replace theirs and run"
                    : dirty
                      ? "Save and run"
                      : "Run cell",
                  icon: "play",
                  disabled: sending,
                },
                onEmit: {
                  Pressed: () => NotebookViewMessage.PressedRun({ cell: cell.id }),
                },
              }),
        !expanded && actions.length > 0 && CellMenu(h, cell, menu, actions),
      ),
      link && LinkedSource(h, link),
      handoffs.length > 0 &&
        h.ul
          .class("nb-handoffs")
          .attr("aria-label", "Cross-engine dependencies")
          .children(
            handoffs.map(({ producer, names }) => {
              const engine =
                producer.engine === null ? "" : cellEngineLabel(producer.engine);

              return h.li.key(producer.id).children(
                h.button
                  .class("nb-handoff")
                  .attrs({
                    type: "button",
                    title: `Select ${producer.label}`,
                    "aria-label": `Reads ${names.join(", ") || producer.label} from ${engine}`,
                  })
                  .on(
                    "click",
                    NotebookViewMessage.SelectedProducer({ cell: producer.id }),
                  )
                  .children(
                    Icon(h, "arrow-right", 12),
                    h.span.children("Reads"),
                    h.span
                      .class("md-mono")
                      .children(names.join(", ") || producer.label),
                    h.span.children(`from ${engine}`),
                  ),
              );
            }),
          ),
      output &&
        h.div.class("nb-output").children(
          cell.error !== null &&
            h.div
              .class("nb-error")
              .attr("role", "status")
              .children(
                h.strong.children(cell.error.name ?? "Error"),
                h.pre.children(cell.error.message),
              ),
          CellOutputView(
            h,
            View.target(h.props),
            cell,
            operations,
            ({ cell, accepted }) =>
              NotebookViewMessage.SucceededCreate({ cell, accepted }),
          ),
          cell.output?.preview !== undefined &&
            Button(h, { variant: "secondary", size: "sm" })
              .disabled(h.isRunning(Notebook.DownloadOutput))
              .on(
                "click",
                NotebookViewMessage.ClickedDownloadOutput({
                  id: cell.output.preview.id,
                  revision: cell.output.preview.revision,
                }),
              )
              .children("Download full text"),
          io.length > 0 &&
            h.div.class("console").children(
              io.map(({ entry, input }) =>
                input === null
                  ? entry === null
                    ? null
                    : ConsoleEntryView(h, entry)
                  : InputPrompt(h, {
                      key: JSON.stringify([expanded, input.id]),
                      props: {
                        target: View.target(h.props),
                        input,
                        writable: inputActions.answer.has(input.id),
                      },
                    }),
              ),
            ),
        ),
      cell.code !== null &&
        cell.parameters.length > 0 &&
        h.div.class("nb-params").children(
          cell.parameters.map((parameter) =>
            SourceParameter(h, {
              key: JSON.stringify([expanded, cell.id, parameter.name]),
              props: {
                target: View.target(h.props),
                cell,
                parameter,
                writable: inputActions.edit && !hasDraft(cell, draft),
                run: inputActions.run && !cell.config.disabled,
                save: inputActions.save,
              },
            }),
          ),
        ),
      showsCode &&
        !near &&
        draft === undefined &&
        !selected &&
        !expanded &&
        h.div
          .class("md-code nb-code")
          .attr("data-near", cell.id)
          .children(
            h.div
              .class("md-code-stack")
              .children(
                h.pre
                  .class("md-code-tokens")
                  .children(code, code.endsWith("\n") ? " " : ""),
              ),
          ),
      showsCode &&
        sql &&
        (near || draft !== undefined || selected || expanded) &&
        SqlEditor(h, {
          key: cell.id,
          props: {
            id: expanded ? `expanded-${cell.id}` : cell.id,
            label: cell.label,
            code,
            language,
            sql: frame,
            catalog,
            bindings: snapshot.variables.map((variable) => variable.name),
            editable: editable && !sending,
            runnable: runnable && !sending && active === undefined,
            // Scratch code is in the notebook's language.
            selectable:
              snapshot.language === "sql" && operations.includes("runtime.execute"),
            livePreview:
              connected &&
              editable &&
              !sending &&
              operations.includes("mori.sql.preview")
                ? livePreview !== null
                : undefined,
            cancellable: cancel !== undefined,
            expanded,
          },
          onEmit: {
            Edited: ({ code }) =>
              NotebookViewMessage.UpdatedDraft({ cell: cell.id, code }),
            Ran: ({ selection }) =>
              NotebookViewMessage.RanSql({ cell: cell.id, selection }),
            Cancelled: () =>
              cancel === undefined
                ? undefined
                : NotebookViewMessage.CancelledRun({ run: cancel }),
            Escaped: () => NotebookViewMessage.CollapsedCell(),
            ToggledLivePreview: () =>
              NotebookViewMessage.ToggledLivePreview({ cell: cell.id }),
          },
        }),
      showsCode &&
        !sql &&
        (near || draft !== undefined || selected) &&
        h.div
          .class("md-code nb-code")
          .attr("data-draft", dirty ? "" : undefined)
          .children(
            h.div.class("md-code-stack").children(
              CodeTokens(h, {
                key: `${cell.id}:${language}`,
                props: { code, language },
              }),
              h.textarea
                .class("md-code-input")
                .attrs({
                  ...editorSize(code),
                  wrap: "off",
                  spellcheck: "false",
                  autocomplete: "off",
                  autocapitalize: "off",
                  "aria-label": `Code of ${cell.label}`,
                  readonly: editable && !sending ? undefined : "",
                })
                .value(code)
                .on("input", ({ value }) =>
                  NotebookViewMessage.UpdatedDraft({ cell: cell.id, code: value }),
                )
                .on(
                  "keydown",
                  ({ ctrl, key, meta, shift }) =>
                    key === "Enter" && (ctrl || meta || shift)
                      ? NotebookViewMessage.PressedRunShortcut({ cell: cell.id })
                      : key === "Escape" && dirty
                        ? NotebookViewMessage.PressedDiscardShortcut({ cell: cell.id })
                        : undefined,
                  { preventDefault: true },
                ),
            ),
          ),
      livePreview !== null &&
        livePreview.code === code &&
        h.section
          .class("sql-scratch")
          .attr("aria-label", "Live SQL preview")
          .children(
            h.header.children(h.strong.children("Live SQL preview")),
            livePreview.output === null
              ? h.p
                  .attr("role", "status")
                  .children(
                    livePreview.error ??
                      (code.trim() === ""
                        ? "Enter a query to preview."
                        : "Previewing draft…"),
                  )
              : CellOutputView(
                  h,
                  View.target(h.props),
                  {
                    id: cell.id,
                    output: livePreview.output,
                    label: "Live SQL preview",
                  },
                  [],
                ),
          ),
      selection !== undefined &&
        ScratchResult(h, {
          key:
            selection.kind === "accepted"
              ? selection.run
              : cell.id + "-" + selection.kind,
          props: {
            target: View.target(h.props),
            request: selection,
            observation: scratchObservation(snapshot, selection),
            connected,
            operations,
            label: "Selected SQL result",
            after: cell.id,
          },
          onEmit: {
            Dismissed: () => NotebookViewMessage.DismissedSelection({ cell: cell.id }),
            AddedQuery: ({ cell, accepted }) =>
              NotebookViewMessage.SucceededCreate({ cell, accepted }),
          },
        }),
      cell.code === null &&
        !output &&
        h.p
          .class("nb-withheld md-caption")
          .children("The host withholds this cell's source."),
      selected &&
        cell.status === "outdated" &&
        cell.detail !== null &&
        h.p.class("nb-reason").children(Icon(h, "freshness", 13), cell.detail),
      cell.diagnostics.length > 0 &&
        h.ul.class("nb-diagnostics").children(
          cell.diagnostics.map((diagnostic, index) =>
            h.li
              .key(String(index))
              .attr("title", diagnostic.source + " / " + diagnostic.kind)
              .children(diagnostic.message),
          ),
        ),
    );
  },
);

export const NotebookView = NotebookViewDef.make({
  init: () => ({
    drafts: new Map<string, Draft>(),
    selections: new Map<string, ScratchRequest>(),
    livePreview: null,
    previewRevision: 0,
    expanded: null,
    menu: null,
    near: new Set<string>(),
    drag: null,
    placement: null,
    moveAnnouncement: "",
    ...initial,
  }),
  update: NotebookViewUpdate,
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the notebook…"),
      onFailure: () =>
        h.p.class("view-empty").children("The notebook's stream stopped."),
      onSuccess: ({ value: snapshot }) => {
        const editable = snapshot.operations.includes("notebook.edit");
        const runnable = snapshot.operations.includes("runtime.run");
        const connected = Notebook.ready(h.queries.notebook) !== undefined;
        const target = View.target(h.props);
        const inputActions = {
          edit: connected && editable,
          run: connected && Snapshot.canRun(snapshot),
          answer: new Set(
            connected && Snapshot.canReply(snapshot)
              ? snapshot.prompts.map(({ input }) => input.id)
              : [],
          ),
          save: connected && snapshot.operations.includes("notebook.save"),
        };
        const scratch = snapshot.prompts.filter(({ cell }) => cell === null);
        const canCommit = connected && Snapshot.canCommitBinding(snapshot);
        const handoffs = snapshot.composite ? Composite.handoffs(snapshot) : undefined;

        const reorderable =
          editable &&
          snapshot.phase === "live" &&
          snapshot.cells.length > 1 &&
          snapshot.document?.order.length === snapshot.cells.length;
        const notebook = h.div.class("nb");
        const catalog = AsyncResult.isSuccess(h.queries.catalog)
          ? h.queries.catalog.value
          : undefined;
        const expanded = Snapshot.cell(snapshot, model.expanded);
        const renderCell = (cell: Snapshot.Cell, fullscreen = false) => {
          const draft = model.drafts.get(cell.id);
          return CellView(
            h,
            cell,
            draft,
            editable && cell.code !== null,
            runnable,
            inputActions,
            !fullscreen && glows(model.glowing, cell),
            !fullscreen && model.menu === cell.id,
            languageOf(cell.language),
            Object.hasOwn(snapshot.links, cell.id)
              ? snapshot.links[cell.id]
              : undefined,
            handoffs?.get(cell.id) ?? [],
            fullscreen || cell.index < eagerCells || model.near.has(cell.id),
            snapshot,
            catalog,
            model.selections.get(cell.id),
            model.livePreview?.cell === cell.id ? model.livePreview : null,
            fullscreen,
            reorderable && !fullscreen
              ? {
                  count: snapshot.cells.length,
                  placement:
                    model.placement?.anchor === cell.id
                      ? model.placement.side
                      : undefined,
                }
              : undefined,
          );
        };

        return (
          snapshot.cells.length > eagerCells
            ? notebook.onMount(
                TrackNear().pipe(
                  Mount.map((cells) => NotebookViewMessage.ApproachedCells({ cells })),
                ),
              )
            : notebook
        ).children(
          h.span
            .class("nb-announcement")
            .attr("role", "status")
            .children(model.moveAnnouncement),
          snapshot.cells.length === 0 &&
            snapshot.phase === "live" &&
            h.p.class("view-empty").children("This notebook has no cells yet."),
          snapshot.bindings.length > 0 &&
            h.section
              .class("input-group")
              .attr("aria-label", "Live inputs")
              .children(
                h.h2.children("Live bindings"),
                snapshot.bindings.map((binding) =>
                  BindingEditor(h, {
                    key: JSON.stringify([binding.runtime_id, binding.id]),
                    props: { target, binding, writable: canCommit },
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
                    },
                  }),
                ),
              ),
          snapshot.cells.map((cell) => renderCell(cell)),
          Dialog(h, {
            props: { open: expanded !== undefined },
            onEmit: {
              RequestedOpen: () => undefined,
              RequestedClose: () => NotebookViewMessage.CollapsedCell(),
              Settled: () => undefined,
            },
            view: (dialog) =>
              h.div.children(
                dialog.portal(h.dialog.class("md-dialog-portal"))?.children(
                  dialog.backdrop(h.div.class("md-dialog-backdrop")),
                  expanded &&
                    dialog.popup(h.div.class("md-dialog nb-expanded")).children(
                      h.header.class("nb-expanded-head").children(
                        dialog.title(h.h2.class("md-heading")).children(expanded.label),
                        Button(h, { variant: "secondary", size: "sm" })
                          .on("click", NotebookViewMessage.CollapsedCell())
                          .children(Icon(h, "close", 14), "Close expanded cell"),
                      ),
                      renderCell(expanded, true),
                    ),
                ),
              ),
          }),
          editable &&
            h.div.class("nb-add").children(
              Button(h, { variant: "quiet", size: "sm" })
                .on("click", NotebookViewMessage.ClickedAddCell())
                .disabled(h.isRunning(Notebook.Edit))
                .children(
                  Icon(h, "plus", 14),
                  h.props.selected === null ? "Add a cell" : "Add a cell below",
                ),
            ),
        );
      },
    }),
});
