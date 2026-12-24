/**
 * One notebook cell: its output, its code, and the chrome around them.
 *
 * The chrome stays quiet until a pointer or focus reaches the cell. A caption above
 * the cell names it and carries its state. A toolbar at the caption's end shows or
 * hides the code, runs the cell and opens its actions. A cell whose code was hidden
 * on purpose keeps a slim strip that shows it again. In the gutter, a handle moves the cell, by dragging or
 * from the keyboard, and a line under the cell adds one after it. The same actions
 * open from a right click or a long press on the cell, except over its code, which
 * keeps the browser's own menu.
 *
 * @module
 */
import type { Component } from "effect/ui";
import { Menu } from "effect/ui/kit";
import type { ContextMenuParts } from "effect/ui/kit";
import { Button, Icon, Kbd, Logo, TipButton } from "@mori/design";
import { cellEngineLabel, cellLogo } from "../../engines.ts";
import { CodeTokens, editorSize } from "@mori/design/Code";
import type { Language } from "@mori/design/Code";
import type * as Sql from "@mori/protocol/Sql";
import type * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { LinkedSource } from "../../components/LinkedSource.ts";
import { delayOf } from "../../components/Afterglow.ts";
import { CellOutputView, ConsoleEntryView } from "@mori/render/Media";
import { Reveal } from "../../components/Reveal.ts";
import { duration, explain, skippedText, statusText } from "@mori/render/Result";
import { InputPrompt } from "../inputs/InputPrompt.ts";
import { SourceParameter } from "../inputs/SourceParameter.ts";
import { ScratchResult, scratchObservation } from "../database/ScratchResult.ts";
import type { ScratchRequest } from "../database/ScratchResult.ts";
import { cellActions, shortcut } from "./CellActions.ts";
import type { CellActionGroup, CellFacts } from "./CellActions.ts";
import * as CodeVisibility from "./CodeVisibility.ts";
import {
  CellHandle,
  CellName,
  CellNameInput,
  NotebookViewDef,
  NotebookViewMessage,
  activeRun,
  shownCode,
} from "./NotebookViewDef.ts";
import * as DraftEdits from "./DraftEdits.ts";
import type { Draft } from "./Drafts.ts";
import type { LivePreview } from "./NotebookViewDef.ts";
import type { Submission } from "./Sent.ts";
import { SqlEditor } from "./SqlEditor.ts";

/** The keys a lifted handle answers: they move, drop or cancel the move. */
const liftedKeys = new Set(["ArrowUp", "ArrowDown", "Home", "End", "Escape"]);

/** The prefix of a cell's context trigger id, from which the menu learns the cell. */
const contextPrefix = "nb-context-";

/** The cell a context trigger's id names. */
export const contextCell = (triggerId: string | null) =>
  triggerId?.startsWith(contextPrefix)
    ? triggerId.slice(contextPrefix.length)
    : undefined;

/** A cell's name as the caption, menus and announcements give it. */
export const labelOf = (cell: Snapshot.Cell) => cell.label;

/** What a cell's actions depend on, read from the snapshot and the view's state. */
export function factsOf(
  snapshot: Snapshot.Snapshot,
  cell: Snapshot.Cell,
  view: {
    readonly sending: boolean;
    readonly selection: ScratchRequest | undefined;
    readonly folded: boolean;
    readonly expanded: boolean;
    readonly position: CellFacts["position"];
  },
): CellFacts {
  const connected = snapshot.phase === "live" && snapshot.connection === "connected";
  const run = activeRun(snapshot, cell.id, view.selection);

  return {
    // Until the snapshot is current, only what this view does on its own is offered.
    operations: connected ? snapshot.operations : [],
    code: cell.code !== null,
    disabled: cell.config.disabled,
    output:
      cell.output !== null ||
      cell.error !== null ||
      cell.console.length > 0 ||
      cell.inputs.length > 0,
    folded: view.folded,
    sql: Snapshot.sqlFrame(cell) !== undefined,
    expanded: view.expanded,
    cancellable:
      connected && snapshot.operations.includes("runtime.cancel") && run !== undefined,
    sending: view.sending,
    position: view.position,
  };
}

/** The items a menu lists for `groups`, in the order it draws them. */
export const itemsOf = (groups: ReadonlyArray<CellActionGroup>) =>
  groups.flatMap((group) =>
    group.actions.map(({ value, label, disabled }) => ({ value, label, disabled })),
  );

type MenuParts = Component.Headless.Parts<typeof Menu>;

/** A menu's items in their groups, a separator between each group. */
export const MenuEntries = NotebookViewDef.fragment(
  (
    h,
    parts: Pick<MenuParts | ContextMenuParts, "item" | "separator">,
    groups: ReadonlyArray<CellActionGroup>,
  ) =>
    groups.flatMap((group, index) => [
      index > 0 &&
        parts.separator(h.div.class("md-separator").key(`separator-${group.group}`)),
      ...group.actions.map((action) =>
        parts
          .item({
            element: h.div
              .class("md-option")
              .attr("data-tone", action.danger === true ? "danger" : undefined),
            value: action.value,
          })
          .children(
            Icon(h, action.icon, 15),
            h.span.class("md-option-text").children(action.label),
            action.keys !== undefined &&
              Kbd(h).attr("aria-hidden", "true").children(action.keys),
          ),
      ),
    ]),
);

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

/** A cell's action menu, opened from its toolbar. */
const CellMenu = NotebookViewDef.fragment(
  (h, cell: Snapshot.Cell, open: boolean, groups: ReadonlyArray<CellActionGroup>) =>
    Menu(h, {
      key: `menu-${cell.id}`,
      props: {
        open,
        items: itemsOf(groups),
        side: "bottom",
        align: "end",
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
              element: h.button.class("md-icon-button nb-tool").attrs({
                "aria-label": `Actions for ${labelOf(cell)}`,
                title: "Cell actions",
              }),
            })
            .children(Icon(h, "more", 16)),
          menu
            .positioner(h.div.class("md-positioner"))
            .children(
              menu
                .popup(h.div.class("md-popup nb-menu-popup"))
                .children(open && MenuEntries(h, menu, groups)),
            ),
        ),
    }),
);

/**
 * A cell's state in a word or two: its freshness, then the residency of a result the
 * live runtime does not hold, such as `current · ended`, or else an outdated cell's
 * reason.
 */
const stateText = (cell: Snapshot.Cell) =>
  cell.status === "outdated" &&
  (cell.residency === "ended" || cell.residency === "restored")
    ? `outdated · ${cell.residency}`
    : cell.status === "outdated" && cell.reason !== null
      ? `outdated · ${cell.detail !== null && explain(cell.detail).via.length > 0 ? "upstream" : cell.reason}`
      : statusText(cell);

/** Everything one cell draws from. */
export interface CellProps {
  readonly cell: Snapshot.Cell;
  readonly draft: Draft | undefined;
  readonly submission: Submission | undefined;
  /** Whether a change of the cell is on its way, so its code waits. */
  readonly sending: boolean;
  /** Whether the user may edit the cell's source and settings. */
  readonly editable: boolean;
  readonly runnable: boolean;
  readonly inputActions: {
    readonly answer: ReadonlySet<string>;
    readonly edit: boolean;
    readonly run: boolean;
    readonly save: boolean;
    /** Whether the page shows the notebook as it is now. */
    readonly ready: boolean;
  };
  /** The key of the glow the cell shows, or undefined for none. */
  readonly glow: string | undefined;
  /** Whether the cell's action menu is open. */
  readonly menu: boolean;
  /** Whether the cell's action menu or its context menu is open. */
  readonly active: boolean;
  readonly language: Language;
  readonly link: Snapshot.Snapshot["links"][string] | undefined;
  readonly transfers: ReadonlyArray<Composite.PlannedTransfer>;
  readonly near: boolean;
  readonly snapshot: Snapshot.Snapshot;
  readonly catalog: Sql.Catalog | undefined;
  readonly selection: ScratchRequest | undefined;
  readonly livePreview: LivePreview | null;
  /** Set for the copy drawn in the expanded editor. */
  readonly expanded: boolean;
  /** The cell's place in the order on screen. */
  readonly position: { readonly index: number; readonly count: number };
  /** Whether the cell shows a handle and can move. */
  readonly movable: boolean;
  /** Set while the keyboard holds the cell up to move it. */
  readonly lifted: boolean;
  /** The name typed so far while the cell is renamed. */
  readonly renaming: string | undefined;
  readonly folded: boolean;
  /** Code shown or hidden in this view, or undefined to follow the cell. */
  readonly code: boolean | undefined;
  /** Whether the user may add cells around this one. */
  readonly insertable: boolean;
  /** The context menu's trigger, or undefined in the expanded editor. */
  readonly trigger: ContextMenuParts["trigger"] | undefined;
}

export const CellView = NotebookViewDef.fragment((h, props: CellProps) => {
  const {
    cell,
    draft,
    submission,
    sending,
    editable,
    runnable,
    snapshot,
    selection,
    livePreview,
    expanded,
  } = props;
  const operations = snapshot.operations;
  const label = labelOf(cell);
  const selected = h.props.selected === cell.id;
  const code = shownCode(cell, { draft, submission });
  const frame = Snapshot.sqlFrame(cell);
  const sql = frame !== undefined;
  const active = activeRun(snapshot, cell.id, selection);
  const connected = snapshot.phase === "live" && snapshot.connection === "connected";
  const cancel =
    connected && operations.includes("runtime.cancel") ? active?.id : undefined;
  const dirty = draft !== undefined;
  const conflict = draft !== undefined && DraftEdits.conflicts(draft, cell);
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
  const held = draft !== undefined || submission?.typed === true;
  const showsCode = CodeVisibility.codeShown(cell, {
    override: props.code,
    selected,
    editing: held || expanded,
  });
  // Code hidden on purpose keeps the toolbar's eye in view, so the cell always shows
  // how to bring its code back. Prose folds its code and leaves the eye to hover.
  const codeHidden =
    !showsCode && cell.code !== null && (props.code === false || cell.config.hideCode);
  const groups = cellActions(
    factsOf(snapshot, cell, {
      sending,
      selection,
      folded: props.folded,
      expanded,
      position: props.movable ? props.position : undefined,
    }),
  );
  const shortcutOf =
    (on: "handle" | "name") => (key: Parameters<typeof shortcut>[0]) => {
      const action = shortcut(key);
      return action === undefined || expanded
        ? undefined
        : NotebookViewMessage.PressedCellShortcut({ cell: cell.id, action, on });
    };

  const article = h.article
    .key(cell.id)
    .class("nb-cell")
    .attrs({
      "data-cell": expanded ? undefined : cell.id,
      "data-status": cell.status,
      "data-residency":
        cell.residency === "ended" || cell.residency === "restored"
          ? cell.residency
          : undefined,
      "data-collapsed": !showsCode && !output && cell.code !== null ? "" : undefined,
      "data-engine": cell.engine ?? undefined,
      "data-manual": cell.manual ? "" : undefined,
      "data-waits": cell.waitsFor ?? undefined,
      "data-selected": selected ? "" : undefined,
      "data-dirty": dirty ? "" : undefined,
      "data-menu": props.active ? "" : undefined,
      "data-disabled": cell.config.disabled ? "" : undefined,
      "data-code-toggled": props.code === true ? "" : undefined,
      "data-code-hidden": codeHidden ? "" : undefined,
      "aria-label": `Cell ${props.position.index + 1}: ${label}`,
    });

  const name =
    props.renaming === undefined
      ? h.button
          .class("nb-label md-mono")
          .ref(CellName.at(cell.id))
          .attrs({
            type: "button",
            "aria-pressed": selected ? "true" : "false",
            "aria-keyshortcuts": props.movable
              ? "Alt+ArrowUp Alt+ArrowDown"
              : undefined,
            title: selected ? "Clear the selection" : "Select this cell",
          })
          .on("click", NotebookViewMessage.ClickedCell({ cell: cell.id }))
          .on("keydown", shortcutOf("name"), { preventDefault: true })
          .children(label)
      : h.input
          .key("renaming")
          .class("nb-rename md-mono")
          .ref(CellNameInput.at(cell.id))
          .attrs({
            type: "text",
            "aria-label": `Name of ${label}`,
            spellcheck: "false",
            autocomplete: "off",
            autocapitalize: "off",
            size: String(Math.max(8, props.renaming.length + 1)),
          })
          .value(props.renaming)
          .on("input", ({ value }) => NotebookViewMessage.UpdatedCellName({ value }))
          .on(
            "keydown",
            ({ key }) =>
              key === "Enter"
                ? NotebookViewMessage.SubmittedCellName()
                : key === "Escape"
                  ? NotebookViewMessage.CancelledCellRename()
                  : undefined,
            { preventDefault: true },
          )
          .on("blur", NotebookViewMessage.SubmittedCellName());

  const caption = h.header.class("nb-caption").children(
    cell.engine !== null && EngineBadge(h, cell.engine, cell.code),
    name,
    cell.config.disabled && h.span.class("nb-flag").children("disabled"),
    cell.manual &&
      h.span
        .class("nb-flag")
        .attr(
          "title",
          "Changes something outside the document, such as data on a server, so it runs only when you run it",
        )
        .children("runs when you ask"),
    cell.waitsFor !== null &&
      h.span
        .class("nb-flag")
        .attr(
          "title",
          "Reads a cell that runs only when you run it, so Run stale leaves this cell with its last result until you do",
        )
        .children(
          `waits for ${Snapshot.cell(snapshot, cell.waitsFor)?.label ?? cell.waitsFor}`,
        ),
    (cell.status !== "current" || cell.needsRun) &&
      h.span
        .class("nb-status")
        .attrs({ "data-tone": cell.status, title: cell.detail ?? undefined })
        .children(stateText(cell)),
    cell.ended !== null &&
      h.span
        .class("nb-flag")
        .attr("title", "The host ended this run in a way this version does not know")
        .children(cell.ended),
    submission?._tag === "Sending" &&
      submission.typed &&
      h.span
        .class("nb-flag")
        .attr(
          "title",
          "Your code is on its way to the document, and can change once it is there",
        )
        .children("sending…"),
    dirty && !conflict && !sending && h.span.class("nb-flag").children("edited here"),
    conflict &&
      !sending &&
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
  );

  // H shows or hides the code from the eye too. The menu keeps the key for its own
  // type-ahead.
  const toggleCode = (key: Parameters<typeof shortcut>[0]) =>
    shortcut(key) === "toggle-code" && !expanded
      ? NotebookViewMessage.PressedCellShortcut({
          cell: cell.id,
          action: "toggle-code",
          on: "name",
        })
      : undefined;

  const toolbar = h.div.class("nb-toolbar").children(
    cell.code !== null &&
      !expanded &&
      h.span
        .class("nb-eye")
        .on("keydown", toggleCode, { preventDefault: true })
        .children(
          TipButton(h, {
            key: `code-${cell.id}`,
            props: {
              label: showsCode ? "Hide code" : "Show code",
              icon: showsCode ? "eye-off" : "eye",
              pressed: showsCode,
              keys: "H",
            },
            onEmit: {
              Pressed: () =>
                NotebookViewMessage.ClickedCode({ cell: cell.id, show: !showsCode }),
            },
          }),
        ),
    cancel !== undefined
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
              disabled: sending || !connected,
            },
            onEmit: {
              Pressed: () => NotebookViewMessage.PressedRun({ cell: cell.id }),
            },
          }),
    !expanded && groups.length > 0 && CellMenu(h, cell, props.menu, groups),
  );

  // Code keeps the browser's own menu, for its clipboard and spelling: the innermost
  // handler takes the event, and this one sends nothing.
  const native = () => h.div.on("contextmenu", () => undefined);

  const body = (
    props.trigger === undefined
      ? h.div.class("nb-body")
      : props.trigger(
          h.div
            .class("nb-body")
            .attrs({ id: `${contextPrefix}${cell.id}`, tabindex: "-1" }),
        )
  ).children(
    // Parts come and go while someone types in another one. Without a key, a part that
    // appears could take the place of the editor, whose new element has no focus.
    caption,
    toolbar,
    props.link && LinkedSource(h, props.link),
    props.transfers.length > 0 &&
      h.ul
        .key("transfers")
        .class("nb-transfers")
        .attr("aria-label", "Cross-engine dependencies")
        .children(
          props.transfers.map(({ producer, names }) => {
            const engine =
              producer.engine === null ? "" : cellEngineLabel(producer.engine);

            return h.li.key(producer.id).children(
              h.button
                .class("nb-transfer")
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
                  h.span.class("md-mono").children(names.join(", ") || producer.label),
                  h.span.children(`from ${engine}`),
                ),
            );
          }),
        ),
    output &&
      props.folded &&
      h.button
        .key("folded")
        .class("nb-folded")
        .attrs({ type: "button", "aria-label": `Show the output of ${label}` })
        .on("click", NotebookViewMessage.ClickedShowOutput({ cell: cell.id }))
        .children(Icon(h, "unfold", 13), "Output collapsed"),
    output &&
      !props.folded &&
      h.div
        .key("output")
        .class("nb-output")
        .children(
          cell.error !== null &&
            h.div
              .key("error")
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
            h.div
              .key("console")
              .class("console")
              .children(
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
                          writable: props.inputActions.answer.has(input.id),
                          ready: props.inputActions.ready,
                        },
                      }),
                ),
              ),
        ),
    cell.code !== null &&
      cell.parameters.length > 0 &&
      h.div
        .key("parameters")
        .class("nb-params")
        .children(
          cell.parameters.map((parameter) =>
            SourceParameter(h, {
              key: JSON.stringify([expanded, cell.id, parameter.name]),
              props: {
                target: View.target(h.props),
                cell,
                parameter,
                // A source parameter waits while the code editor holds the cell.
                writable: props.inputActions.edit && !dirty,
                ready: props.inputActions.ready,
                run: props.inputActions.run,
                save: props.inputActions.save,
              },
            }),
          ),
        ),
    showsCode &&
      !props.near &&
      !held &&
      !selected &&
      !expanded &&
      native()
        .key("code")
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
      (props.near || held || selected || expanded) &&
      native()
        .key("code")
        .class("nb-sql")
        .children(
          SqlEditor(h, {
            key: cell.id,
            props: {
              id: expanded ? `expanded-${cell.id}` : cell.id,
              label,
              code,
              language: props.language,
              sql: frame,
              catalog: props.catalog,
              bindings: snapshot.variables.map((variable) => variable.name),
              editable: editable && !sending,
              runnable: runnable && connected && !sending && active === undefined,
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
              Escaped: () =>
                expanded
                  ? NotebookViewMessage.CollapsedCell()
                  : dirty
                    ? NotebookViewMessage.PressedDiscardShortcut({ cell: cell.id })
                    : undefined,
              ToggledLivePreview: () =>
                NotebookViewMessage.ToggledLivePreview({ cell: cell.id }),
            },
          }),
        ),
    showsCode &&
      !sql &&
      (props.near || held || selected) &&
      native()
        .key("code")
        .class("md-code nb-code")
        .attr("data-draft", dirty ? "" : undefined)
        .children(
          h.div.class("md-code-stack").children(
            CodeTokens(h, {
              key: `${cell.id}:${props.language}`,
              props: { code, language: props.language },
            }),
            h.textarea
              .class("md-code-input")
              .attrs({
                ...editorSize(code),
                wrap: "off",
                spellcheck: "false",
                autocomplete: "off",
                autocapitalize: "off",
                "aria-label": `Code of ${label}`,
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
        .key("preview")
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
                { id: cell.id, output: livePreview.output, label: "Live SQL preview" },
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
        .key("withheld")
        .class("nb-withheld md-caption")
        .children("The host withholds this cell's source."),
    selected &&
      cell.status === "outdated" &&
      cell.detail !== null &&
      h.p
        .key("reason")
        .class("nb-reason")
        .children(Icon(h, "freshness", 13), cell.detail),
    cell.status === "skipped" &&
      h.p
        .key("skipped")
        .class("nb-reason")
        .children(Icon(h, "freshness", 13), skippedText(cell)),
    cell.diagnostics.length > 0 &&
      h.ul
        .key("diagnostics")
        .class("nb-diagnostics")
        .children(
          cell.diagnostics.map((diagnostic, index) =>
            h.li
              .key(String(index))
              .attr("title", diagnostic.source + " / " + diagnostic.kind)
              .children(diagnostic.message),
          ),
        ),
  );

  const handle =
    props.movable &&
    h.button
      .class("nb-handle")
      .ref(CellHandle.at(cell.id))
      .attrs({
        type: "button",
        "data-cell-handle": "",
        "aria-label": `Move ${label}`,
        "aria-pressed": props.lifted ? "true" : "false",
        "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
        title: "Drag to move. Press Space to move with the arrow keys.",
      })
      .on("click", ({ pointerType }) =>
        pointerType === ""
          ? NotebookViewMessage.ClickedHandle({ cell: cell.id })
          : undefined,
      )
      .on(
        "keydown",
        (key) =>
          props.lifted
            ? liftedKeys.has(key.key)
              ? NotebookViewMessage.PressedHandleKey({ cell: cell.id, key: key.key })
              : undefined
            : shortcutOf("handle")(key),
        { preventDefault: true },
      )
      .children(Icon(h, "grip", 14));

  const insert = (index: number, edge: "top" | "bottom", text: string) =>
    h.button
      .class("nb-insert")
      .attrs({ type: "button", "data-edge": edge, "aria-label": text, title: text })
      .on("click", NotebookViewMessage.ClickedAddCell({ index }))
      .children(h.span.class("nb-insert-plus").children(Icon(h, "plus", 12)));

  return (
    selected && !expanded ? article.onMount(Reveal({ id: cell.id })) : article
  ).children(
    h.span
      .class("nb-state")
      .attrs({ "aria-hidden": "true", title: cell.detail ?? stateText(cell) }),
    props.glow !== undefined &&
      h.span
        .key(`glow-${props.glow}`)
        .class("nb-glow")
        .style({ animationDelay: delayOf(cell.layer) }),
    handle !== false && props.lifted
      ? handle.on("blur", NotebookViewMessage.BlurredHandle({ cell: cell.id }))
      : handle,
    body,
    props.insertable &&
      props.position.index === 0 &&
      insert(0, "top", `Add a cell above ${label}`),
    props.insertable &&
      insert(props.position.index + 1, "bottom", `Add a cell below ${label}`),
  );
});
