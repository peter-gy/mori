/**
 * The notebook as a document: what each cell produced, with its code to read, edit
 * and run in place.
 *
 * A cell's output reads first. Prose, tables, charts and images show their code below
 * them only while the cell is selected or edited. Every other cell shows its code,
 * since a definition or a bare value needs it to say what it is. The code is
 * highlighted in its language as it is typed. A thin gutter beside each cell carries
 * its state, and the cell's actions, run and a menu, appear beside it on hover and
 * focus.
 *
 * A draft remembers the cell's etag from the keystroke that started it, and its edit
 * names that etag, so a change another client made while it was typed fails with
 * `412` instead of being overwritten. The draft is kept, rebased on the etag the host
 * reported, and marked, so running it again replaces theirs on purpose.
 *
 * An accepted edit runs exactly the revision it wrote, by the etag the host gave it,
 * and saves exactly that document on hosts that offer `notebook.save`. The draft
 * stays on screen until the stream reports a newer etag, so a run never flickers back
 * to old code, and a second press while the edit is in flight does nothing. Parameter
 * cells, which only bind numeric literals, get nudge controls that edit the literal,
 * pause, and run it.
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
import { Menu, ToastProvider } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import {
  Button,
  Icon,
  Kbd,
  Logo,
  Tag,
  TipButton,
  cellEngineLabel,
  cellLogo,
} from "@mori/design";
import type { IconName } from "@mori/design";
import { CodeTokens, editorSize, languageOf } from "@mori/design/Code";
import type { Language } from "@mori/design/Code";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Effect, Schema } from "effect";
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
import { ConsoleEntryView, MediaView } from "../../components/Media.ts";
import { failure, notice } from "../../components/Notice.ts";
import { SaveDecisionProvider, decide } from "../../components/SaveDecision.ts";
import { Reveal } from "../../components/Reveal.ts";
import { duration, explain, statusText } from "../../components/Result.ts";
import { InputPrompt } from "./InputPrompt.ts";
import "./notebook.css";

const Draft = Schema.Struct({
  code: Schema.String,
  /** The cell's etag when the draft began, which its edit names as the precondition. */
  base: Schema.String,
  /** Set while its edit is in flight, and for a nudge until its run is sent. */
  sending: Schema.Boolean,
  /** The etag the host gave the accepted edit, kept until the stream moves past `base`. */
  accepted: Schema.NullOr(Schema.String),
  /** Set when another client's change made the draft's edit fail. */
  conflict: Schema.Boolean,
});
type Draft = typeof Draft.Type;

/** Drafts by cell id. A `Map`, so an id such as `constructor` is just a key. */
type Drafts = ReadonlyMap<string, Draft>;

export const NotebookViewMessage = UiSchema.TaggedEnum({
  ClickedCell: { cell: Schema.String },
  SelectedProducer: { cell: Schema.String },
  UpdatedDraft: { cell: Schema.String, code: Schema.String },
  PressedRunShortcut: { cell: Schema.String },
  PressedDiscardShortcut: { cell: Schema.String },
  PressedRun: { cell: Schema.String },
  RequestedOpenCellMenu: { cell: Schema.String },
  RequestedCloseCellMenu: {},
  PickedCellMenuAction: { cell: Schema.String, action: Schema.String },
  ClickedAddCell: {},
  ApproachedCells: { cells: Schema.Array(Schema.String) },
  ClickedNudge: {
    cell: Schema.String,
    name: Schema.String,
    direction: Schema.Literals([1, -1]),
  },
  SucceededEdit: { cell: Schema.String, accepted: Notebook.Accepted },
  SucceededEditNudge: { cell: Schema.String, accepted: Notebook.Accepted },
  SucceededDelete: { accepted: Notebook.Accepted },
  SucceededCreate: { cell: Schema.String, accepted: Notebook.Accepted },
  CompletedWaitBeforeRun: { cell: Schema.String, etag: Schema.String },
  ChangedNotebook,
  SucceededRun: { run: Schema.String },
  SucceededSave: { etag: Schema.String },
  ClickedDownloadOutput: { id: Schema.String, revision: Schema.String },
  FailedEdit: { cell: Schema.String, error: Notebook.OperationFailed },
  FailedEditNudge: { cell: Schema.String, error: Notebook.OperationFailed },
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
  model: Schema.Struct({
    drafts: Schema.ReadonlyMap(Schema.String, Draft),
    /** The cell whose action menu is open. */
    menu: Schema.NullOr(Schema.String),
    /** Cells past the first {@link eagerCells} that came near enough to edit. */
    near: Schema.ReadonlySet(Schema.String),
    ...AfterglowFields,
  }),
  message: NotebookViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
      onChange: (result) =>
        NotebookViewMessage.ChangedNotebook({ results: resultsOf(result) }),
    },
  },
});

/**
 * Waits a moment between a nudge's edit and its run, so the dependents' outdated
 * state shows before the run replaces it.
 */
export const WaitBeforeRun = Command.make(
  "WaitBeforeRun",
  { args: { cell: Schema.String, etag: Schema.String } },
  ({ cell, etag }) =>
    Effect.as(
      Effect.sleep("650 millis"),
      NotebookViewMessage.CompletedWaitBeforeRun({ cell, etag }),
    ),
);

const snapshotOf = (
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, Notebook.Disconnected>,
) => (AsyncResult.isSuccess(result) ? result.value : Snapshot.empty);

/** Whether the stream has moved past an accepted draft, so its copy of the cell shows. */
const superseded = (cell: Snapshot.Cell, draft: Draft) =>
  draft.accepted !== null && cell.etag !== draft.base;

/** The code the editor shows: the draft while it is still ahead of the stream. */
const shownCode = (cell: Snapshot.Cell, draft: Draft | undefined) =>
  draft === undefined || superseded(cell, draft) ? (cell.code ?? "") : draft.code;

/** Whether a nudge must wait: the cell's edit is in flight or not on the stream yet. */
const nudgeBlocked = (cell: Snapshot.Cell, draft: Draft | undefined) =>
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

  const runCell = (id: string, etag: string) =>
    Notebook.Run.make({ target, cells: [{ id, etag }] }).pipe(
      Command.match({
        onSuccess: (run) => NotebookViewMessage.SucceededRun({ run }),
        onFailure: failed,
      }),
    );

  // Every accepted edit is saved on a host that offers it, as that exact document.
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

    if (cell === undefined || draft?.sending === true) {
      return $.model;
    }

    if (draft === undefined || draft.accepted !== null) {
      return $.run(
        runCell(
          id,
          draft !== undefined && draft.accepted !== null && !superseded(cell, draft)
            ? draft.accepted
            : cell.etag,
        ),
      );
    }

    return $.evolve({
      drafts: (drafts) => withDraft(drafts, id, { ...draft, sending: true }),
    }).run(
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

  const remove = (id: string) => {
    const found = Snapshot.cell(snapshot, id);

    return found === undefined
      ? $.model
      : $.run(
          Notebook.Edit.make({ target, changes: [Notebook.remove(found)] }).pipe(
            Command.match({
              onSuccess: (accepted) =>
                NotebookViewMessage.SucceededDelete({ accepted }),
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

      return $.evolve({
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
    },
    PressedRunShortcut: ({ cell }) => run(cell),
    PressedRun: ({ cell }) => run(cell),
    PressedDiscardShortcut: ({ cell }) =>
      $.model.drafts.get(cell)?.sending === true
        ? $.model
        : $.evolve({ drafts: (drafts) => withoutDraft(drafts, cell) }),
    RequestedOpenCellMenu: ({ cell }) => $.evolve({ menu: cell }),
    RequestedCloseCellMenu: () => $.evolve({ menu: null }),
    // The menu asks to close as it reports the pick, so the pick only acts.
    PickedCellMenuAction: ({ cell, action }) =>
      action === "code"
        ? toggle(cell)
        : action === "run"
          ? run(cell)
          : action === "delete"
            ? remove(cell)
            : $.model,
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
    ClickedNudge: ({ cell, name, direction }) => {
      const found = Snapshot.cell(snapshot, cell);
      const parameter = found?.parameters.find((candidate) => candidate.name === name);

      if (
        found === undefined ||
        found.code === null ||
        parameter === undefined ||
        nudgeBlocked(found, $.model.drafts.get(cell))
      ) {
        return $.model;
      }
      const code = Snapshot.withParameter(
        found.code,
        name,
        Snapshot.step(parameter, direction),
      );

      return $.evolve({
        drafts: (drafts) =>
          withDraft(drafts, cell, {
            code,
            base: found.etag,
            sending: true,
            accepted: null,
            conflict: false,
          }),
      }).run(
        Notebook.Edit.make({ target, changes: [Notebook.replace(found, code)] }).pipe(
          Command.match({
            onSuccess: (accepted) =>
              NotebookViewMessage.SucceededEditNudge({ cell, accepted }),
            onFailure: (error) => NotebookViewMessage.FailedEditNudge({ cell, error }),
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
                sending: false,
                accepted: etag,
                conflict: false,
              });
        },
      });

      return etag === undefined
        ? step.run(...saving(accepted))
        : step.run(runCell(cell, etag), ...saving(accepted));
    },
    SucceededEditNudge: ({ cell, accepted }) => {
      const etag = Notebook.acceptedEtag(accepted, cell);
      const step = $.evolve({
        drafts: (drafts) => {
          const draft = drafts.get(cell);

          return draft === undefined || etag === undefined
            ? withoutDraft(drafts, cell)
            : withDraft(drafts, cell, { ...draft, accepted: etag });
        },
      });

      return etag === undefined
        ? step.run(...saving(accepted))
        : step.run(WaitBeforeRun.make({ cell, etag }), ...saving(accepted));
    },
    CompletedWaitBeforeRun: ({ cell, etag }) =>
      $.evolve({
        drafts: (drafts) => {
          const draft = drafts.get(cell);

          return draft === undefined
            ? drafts
            : withDraft(drafts, cell, { ...draft, sending: false });
        },
      }).run(runCell(cell, etag)),
    SucceededDelete: ({ accepted }) => $.run(...saving(accepted)),
    SucceededCreate: ({ cell, accepted }) =>
      $.emit(View.Events.Selected({ cell })).run(...saving(accepted)),
    ChangedNotebook: ({ results }) =>
      $.evolve({
        ...observe($.model, results),
        drafts: (drafts) => settled(drafts, snapshot),
      }),
    ApproachedCells: ({ cells }) =>
      $.evolve({ near: (near) => new Set([...near, ...cells]) }),
    SucceededRun: () => $.model,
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
    FailedEditNudge: ({ cell, error }) =>
      $.evolve({ drafts: (drafts) => withoutDraft(drafts, cell) }).send(
        ToastProvider,
        notice(failure(error)),
      ),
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
  readonly value: "code" | "run" | "delete";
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

/** An input the latest execution asked for, answerable while it is pending. */
const InputView = NotebookViewDef.fragment(
  (h, input: Snapshot.Input, answerable: boolean) =>
    input.status === "pending" && answerable
      ? InputPrompt(h, {
          key: input.id,
          props: { target: View.target(h.props), input },
        })
      : h.p
          .key(input.id)
          .class("nb-input")
          .attr("data-status", input.status)
          .children(
            h.span.class("nb-input-prompt md-mono").children(input.prompt),
            input.status === "pending"
              ? Tag(h, "running").children("waiting for an answer")
              : Tag(h).children(input.status),
          ),
);

/** A parameter's literal with buttons that step it down and up. */
const Nudge = NotebookViewDef.fragment(
  (h, cell: Snapshot.Cell, parameter: Snapshot.Parameter, blocked: boolean) =>
    h.div
      .key(parameter.name)
      .class("nb-param")
      .children(
        h.code.class("nb-param-name").children(parameter.name),
        h.span.class("nudge-group").children(
          h.button
            .class("nudge")
            .attrs({ type: "button", "aria-label": `Decrease ${parameter.name}` })
            .disabled(blocked)
            .on(
              "click",
              NotebookViewMessage.ClickedNudge({
                cell: cell.id,
                name: parameter.name,
                direction: -1,
              }),
            )
            .children("−"),
          h.code.class("nudge-value").children(parameter.literal),
          h.button
            .class("nudge")
            .attrs({ type: "button", "aria-label": `Increase ${parameter.name}` })
            .disabled(blocked)
            .on(
              "click",
              NotebookViewMessage.ClickedNudge({
                cell: cell.id,
                name: parameter.name,
                direction: 1,
              }),
            )
            .children("+"),
        ),
      ),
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
    answerable: boolean,
    glowing: boolean,
    menu: boolean,
    language: Language,
    link: Snapshot.Snapshot["links"][string] | undefined,
    handoffs: ReadonlyArray<Composite.Handoff>,
    near: boolean,
  ) => {
    const selected = h.props.selected === cell.id;
    const code = shownCode(cell, draft);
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
    // Prose, tables, charts and images speak for their code, which shows once someone
    // works on the cell. A bare value needs its code beside it to say what it is.
    const presented =
      cell.output !== null &&
      cell.error === null &&
      io.length === 0 &&
      /^(text\/html|text\/markdown|image\/)/.test(cell.output.mimetype);
    const showsCode =
      cell.code !== null && (!presented || selected || draft !== undefined);
    const actions: ReadonlyArray<CellAction> = [
      ...(presented && cell.code !== null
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
    const article = h.article
      .key(cell.id)
      .class("nb-cell")
      .attrs({
        "data-status": cell.status,
        "data-engine": cell.engine ?? undefined,
        "data-selected": selected ? "" : undefined,
        "data-dirty": dirty ? "" : undefined,
        "data-menu": menu ? "" : undefined,
        "aria-label": `Cell ${cell.index + 1}: ${cell.label}`,
      });

    return (selected ? article.onMount(Reveal({ id: cell.id })) : article).children(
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
        h.button
          .class("nb-label md-mono")
          .attrs({
            type: "button",
            "aria-pressed": selected ? "true" : "false",
            title: selected ? "Clear the selection" : "Select this cell",
          })
          .on("click", NotebookViewMessage.ClickedCell({ cell: cell.id }))
          .children(cell.label),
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
          h.span.class("nb-keys").children(Kbd(h).children("⇧↵"), "runs"),
      ),
      h.div.class("nb-tools").children(
        runnable &&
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
        actions.length > 0 && CellMenu(h, cell, menu, actions),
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
          cell.output !== null && MediaView(h, cell.output),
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
            h.div
              .class("console")
              .children(
                io.map(({ entry, input }) =>
                  input === null
                    ? entry === null
                      ? null
                      : ConsoleEntryView(h, entry)
                    : InputView(h, input, answerable),
                ),
              ),
        ),
      cell.parameters.length > 0 &&
        editable &&
        h.div
          .class("nb-params")
          .children(
            cell.parameters.map((parameter) =>
              Nudge(h, cell, parameter, nudgeBlocked(cell, draft)),
            ),
          ),
      showsCode &&
        !near &&
        draft === undefined &&
        !selected &&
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
    menu: null,
    near: new Set<string>(),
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
        const answerable = snapshot.operations.includes("input.reply");
        const handoffs = snapshot.composite ? Composite.handoffs(snapshot) : undefined;

        const notebook = h.div.class("nb");

        return (
          snapshot.cells.length > eagerCells
            ? notebook.onMount(
                TrackNear().pipe(
                  Mount.map((cells) => NotebookViewMessage.ApproachedCells({ cells })),
                ),
              )
            : notebook
        ).children(
          snapshot.cells.length === 0 &&
            snapshot.phase === "live" &&
            h.p.class("view-empty").children("This notebook has no cells yet."),
          snapshot.cells.map((cell) => {
            const draft = model.drafts.get(cell.id);

            return CellView(
              h,
              cell,
              draft,
              editable && cell.code !== null,
              runnable,
              answerable,
              glows(model.glowing, cell),
              model.menu === cell.id,
              languageOf(cell.engine, snapshot.path, shownCode(cell, draft)),
              Object.hasOwn(snapshot.links, cell.id)
                ? snapshot.links[cell.id]
                : undefined,
              handoffs?.get(cell.id) ?? [],
              cell.index < eagerCells || model.near.has(cell.id),
            );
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
