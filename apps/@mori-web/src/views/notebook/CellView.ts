/**
 * One notebook cell: its output, its code, and the chrome around them.
 *
 * The chrome stays quiet until a pointer or focus reaches the cell. In a compact
 * window, {@link CellDock} holds the toolbar's actions for the one cell in hand. A caption above
 * the cell names it and carries its state. A toolbar at the caption's end shows or
 * hides the code, runs the cell and opens its actions. A cell whose code was hidden
 * on purpose keeps a slim strip that shows it again. In the gutter, a handle moves the cell, by dragging or
 * from the keyboard, and a line under the cell adds one after it. The same actions
 * open from a right click or a long press on the cell, except over its code, which
 * keeps the browser's own menu.
 *
 * @module
 */
import { Equal, Struct } from "effect";
import { View as UiView } from "effect/ui";
import { Component } from "effect/ui";
import { Menu } from "effect/ui/kit";
import type { ContextMenuParts } from "effect/ui/kit";
import * as Popup from "@mori/design/Popup";
import { Button, Icon, Kbd, Logo, TipButton } from "@mori/design";
import type { IconName } from "@mori/design";
import { cellEngineLabel, cellLogo } from "../../engines.ts";
import { CodeTokens, codeHeight, editorSize, languageOf } from "@mori/design/Code";
import * as Marker from "@mori/protocol/Marker";
import type * as Sql from "@mori/protocol/Sql";
import * as Syntax from "@mori/protocol/Syntax";
import type * as Composite from "@mori/view/Composite";
import type * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { LinkedSource } from "../../components/LinkedSource.ts";
import { delayOf } from "../../components/Afterglow.ts";
import {
  CellOutputView,
  ResultParts,
  ConsoleEntryView,
  WaitingOutputView,
} from "@mori/render/Media";
import { Reveal } from "../../components/Reveal.ts";
import { duration, explain, skippedText, statusText } from "@mori/render/Result";
import { BindingEditor } from "../inputs/BindingEditor.ts";
import { InputPrompt } from "../inputs/InputPrompt.ts";
import { SourceParameter } from "../inputs/SourceParameter.ts";
import { ScratchResult } from "../database/ScratchResult.ts";
import type { ScratchRequest, scratchObservation } from "../database/ScratchResult.ts";
import { cellActions, shortcut } from "./CellActions.ts";
import type { CellActionGroup, CellFacts } from "./CellActions.ts";
import * as CodeVisibility from "./CodeVisibility.ts";
import {
  CellHandle,
  CellName,
  CellNameInput,
  NotebookViewDef,
  NotebookViewMessage,
  shownCode,
} from "./NotebookViewDef.ts";
import * as DraftEdits from "./DraftEdits.ts";
import type { Draft } from "./Drafts.ts";
import type { LivePreview } from "./NotebookViewDef.ts";
import type { Submission } from "./Sent.ts";
import { SqlEditor } from "./SqlEditor.ts";
import type * as Typist from "./Typist.ts";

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
    const marked = code !== null && Marker.line(code) !== null;
    const marker = marked ? `%%${engine}` : cellEngineLabel(engine);

    return h.span
      .class("nb-engine md-mono")
      .attrs({ title: cellEngineLabel(engine), "data-engine": engine })
      .children(logo !== undefined && Logo(h, logo, 13), marker);
  },
);

/** A cell's action menu, opened from its toolbar. */
const CellMenu = NotebookViewDef.fragment(
  (h, cell: Snapshot.Cell, open: boolean, groups: ReadonlyArray<CellActionGroup>) => {
    const keep = Popup.keeper(h);

    return Menu(h, {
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
                .children(
                  ...keep(`menu-${cell.id}`, menu, () => MenuEntries(h, menu, groups)),
                ),
            ),
        ),
    });
  },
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

/** Lets a person move results. It loads once a cell shows some that can be moved. */
const ResultMover = Component.lazy("ResultMover", () =>
  import("../results/ResultMover.ts").then((module) => module.ResultMover),
);

/** What every cell of a notebook draws from alike. */
export interface NotebookProps {
  readonly target: Notebook.Target;
  /** The operations the notebook permits, whether or not the page follows it now. */
  readonly operations: ReadonlyArray<string>;
  /** Whether the page shows the notebook as it is now. */
  readonly connected: boolean;
  /** Whether a control of a cell may run it, once the runtime has started. */
  readonly canRun: boolean;
  /** Whether each cell names its engine, which its caption then shows. */
  readonly composite: boolean;
  /** Whether scratch code is in SQL, so a selection of a cell's SQL can run. */
  readonly scratchSql: boolean;
  /** The names SQL can bind. */
  readonly names: ReadonlyArray<string>;
  /** Whether the runtime takes new values of live bindings. */
  readonly commits: boolean;
  readonly catalog: Sql.Catalog | undefined;
  /** Whether an output's full text is on its way. */
  readonly downloading: boolean;
  /** Whether cells can move. */
  readonly reorderable: boolean;
  /** Whether the notebook's dock acts for the cells, which then have no toolbar. */
  readonly docked: boolean;
  readonly count: number;
}

/**
 * Everything a cell's content draws from.
 *
 * The content draws again only when one of these changes, so each is plain data that
 * equals itself from one render to the next, and nothing is read from the view on the
 * side.
 */
export interface CellProps {
  readonly notebook: NotebookProps;
  readonly cell: Snapshot.Cell;
  /** The cell's place in the order on screen. */
  readonly index: number;
  readonly draft: Draft | undefined;
  readonly submission: Submission | undefined;
  /** Whether a change of the cell is on its way, so its code waits. */
  readonly sending: boolean;
  /** What becomes of the code while it is typed, for a cell that runs it. */
  readonly typing: Typed | undefined;
  readonly selected: boolean;
  readonly folded: boolean;
  /** The cell's prompts the host takes an answer to now. */
  readonly answers: ReadonlyArray<string>;
  /** The run of the cell that is still going, if any. */
  readonly active: string | undefined;
  /** Whether the cell's action menu is open. */
  readonly menu: boolean;
  readonly link: Snapshot.Snapshot["links"][string] | undefined;
  readonly transfers: ReadonlyArray<Transfer>;
  /** The live values the cell defines, which a client can change. */
  readonly bindings: ReadonlyArray<Snapshot.Binding>;
  /** The live values that lead to a result the cell shows, which can be moved. */
  readonly inputs: ReadonlyArray<Snapshot.Binding>;
  /** The requests whose run is not over, by key, which a live value on its way waits for. */
  readonly awaited: ReadonlyArray<string>;
  /** The label of the manual cell this one waits for. */
  readonly waitsFor: string | null;
  /** Whether the cell came near enough to mount its editor and its table. */
  readonly near: boolean;
  readonly selection: ScratchRequest | undefined;
  readonly observation: ReturnType<typeof scratchObservation>;
  readonly livePreview: LivePreview | null;
  /** Set for the copy drawn in the expanded editor. */
  readonly expanded: boolean;
  /** The name typed so far while the cell is renamed. */
  readonly renaming: string | undefined;
  /** Code shown or hidden in this view, or undefined to follow the cell. */
  readonly code: boolean | undefined;
}

/** Code that runs while it is typed. */
interface Typed {
  /** Why the code does not run, once typing rests. */
  readonly mistake: {
    readonly message: string;
    /** The offsets of the mistake in the code, or null when it lies elsewhere. */
    readonly at: { readonly start: number; readonly end: number } | null;
  } | null;
  /** Whether the code still runs though typing rests. */
  readonly running: boolean;
}

/** What {@link CellProps} takes of someone's typing in a cell. */
export const typingOf = (
  snapshot: Snapshot.Snapshot,
  entry: ReturnType<typeof Typist.of>,
): Typed | undefined => {
  if (entry === undefined) {
    return undefined;
  }
  const { cell, mistake, lane, resting } = entry;
  const running = resting && lane.out.length > 0;

  if (mistake === null) {
    return { mistake: null, running };
  }
  const { code, error } = mistake;
  const other = error.cell === cell ? undefined : Snapshot.cell(snapshot, error.cell);

  return {
    running,
    mistake: {
      message:
        other === undefined
          ? error.message
          : `${labelOf(other)} could not run with this. ${error.message}`,
      at:
        other !== undefined || error.range === null || code !== lane.text.code
          ? null
          : (Syntax.span(code, error.range) ?? null),
    },
  };
};

/** What a cell's actions depend on. */
export function factsOf({
  notebook,
  cell,
  index,
  sending,
  folded,
  active,
  expanded,
}: CellProps): CellFacts {
  const { operations, connected, reorderable, count } = notebook;

  return {
    // Until the snapshot is current, only what this view does on its own is offered.
    operations: connected ? operations : [],
    code: cell.code !== null,
    disabled: cell.config.disabled,
    output: hasOutput(cell),
    folded,
    sql: Snapshot.sqlFrame(cell) !== undefined,
    expanded,
    cancellable:
      connected && operations.includes("runtime.cancel") && active !== undefined,
    sending,
    position: reorderable && !expanded ? { index, count } : undefined,
  };
}

/** Whether the cell shows anything it produced. */
const hasOutput = (cell: Snapshot.Cell) =>
  cell.output !== null ||
  cell.error !== null ||
  cell.console.length > 0 ||
  cell.inputs.length > 0;

/**
 * The messages to list under a cell, each once.
 *
 * A cell that its analysis keeps from running fails with the message of its first
 * diagnostic, so the list leaves out what the output shows, unless it is `folded`.
 */
const findingsOf = (cell: Snapshot.Cell, folded: boolean) => {
  const shown = new Set(folded || cell.error === null ? [] : [cell.error.message]);

  return cell.diagnostics.filter(
    ({ message }) => !shown.has(message) && shown.add(message),
  );
};

/** Names a cell reads from a cell of another engine. */
interface Transfer {
  readonly cell: string;
  readonly label: string;
  readonly engine: string | null;
  readonly names: ReadonlyArray<string>;
}

/** The transfers {@link CellProps} takes, without the producers' records. */
export const transfersOf = (
  planned: ReadonlyArray<Composite.PlannedTransfer>,
): ReadonlyArray<Transfer> =>
  planned.map(({ producer, names }) => ({
    cell: producer.id,
    label: producer.label,
    engine: producer.engine,
    names,
  }));

/** The last values given for a key, as long as equal ones are given again. */
const settling = <K extends object, P extends object>(keyOf: (props: P) => K) => {
  const last = new WeakMap<K, P>();
  return (props: P): P => {
    const key = keyOf(props);
    const before = last.get(key);
    if (before !== undefined && sameFields(before, props)) {
      return before;
    }
    last.set(key, props);
    return props;
  };
};

const sameFields = <P extends object>(before: P, after: P) =>
  Struct.keys(after).every(
    (key) => before[key] === after[key] || Equal.equals(before[key], after[key]),
  );

/**
 * `props`, or the equal ones the cell last drew from, by which `h.lazy` knows that
 * nothing changed.
 */
export const settledCell = settling((props: CellProps) => props.cell);

/** `props`, or the equal ones the notebook's cells last drew from. */
export const settledNotebook = settling((props: NotebookProps) => props.operations);

/** Whether the cell's code shows, and whether it was hidden on purpose. */
const codeOf = ({ cell, code, draft, submission, selected, expanded }: CellProps) => {
  const held = draft !== undefined || submission?.typed === true;
  const shown = CodeVisibility.codeShown(cell, {
    override: code,
    selected,
    editing: held || expanded,
  });

  return {
    held,
    shown,
    // Code hidden on purpose keeps the toolbar's eye in view, so the cell always shows
    // how to bring its code back. Prose folds its code and leaves the eye to hover.
    hidden: !shown && cell.code !== null && (code === false || cell.config.hideCode),
  };
};

/**
 * What a cell shows: its caption, toolbar, output and code.
 *
 * A notebook draws it through `h.lazy`, so it reads nothing but `props`. The first
 * argument names the cell to `h.lazy`.
 */
export const CellContent = NotebookViewDef.fragment(
  (h, _id: string, props: CellProps) => {
    const {
      cell,
      draft,
      submission,
      sending,
      typing,
      selected,
      active,
      selection,
      livePreview,
      expanded,
    } = props;
    const { target, operations, connected } = props.notebook;
    const facts = factsOf(props);
    const editable = operations.includes("notebook.edit") && cell.code !== null;
    const runnable = operations.includes("runtime.run");
    const label = labelOf(cell);
    const code = shownCode(cell, { draft, submission });
    const language = languageOf(cell.language);
    const frame = Snapshot.sqlFrame(cell);
    const sql = frame !== undefined;
    const cancel = facts.cancellable ? active : undefined;
    const conflict = draft !== undefined && DraftEdits.conflicts(draft, cell);
    const mistake = typing?.mistake ?? null;
    const dirty = draft !== undefined;
    const broken =
      cell.diagnostics.find(
        ({ severity, range }) => severity === "error" && range !== null,
      )?.range ?? null;
    /** The offsets of what is wrong in the code that shows. */
    const wrong =
      mistake !== null
        ? mistake.at
        : broken === null || code !== cell.code
          ? null
          : (Syntax.span(code, broken) ?? null);
    // Code that runs while it is typed is broken most of the time, which is no news.
    const runsTyped = typing !== undefined && !conflict;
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
    const findings = findingsOf(cell, props.folded);
    const { held, shown: showsCode } = codeOf(props);
    const groups = cellActions(facts);
    const nameShortcut = (key: Parameters<typeof shortcut>[0]) => {
      const action = shortcut(key);
      return action === undefined || expanded
        ? undefined
        : NotebookViewMessage.PressedCellShortcut({
            cell: cell.id,
            action,
            on: "name",
          });
    };

    const name =
      props.renaming === undefined
        ? h.button
            .class("nb-label md-mono")
            .ref(CellName.at(cell.id))
            .attrs({
              type: "button",
              "aria-pressed": selected ? "true" : "false",
              "aria-keyshortcuts":
                facts.position !== undefined ? "Alt+ArrowUp Alt+ArrowDown" : undefined,
              title: selected ? "Clear the selection" : "Select this cell",
            })
            .on("click", NotebookViewMessage.ClickedCell({ cell: cell.id }))
            .on("keydown", nameShortcut, { preventDefault: true })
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
              autocorrect: "off",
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
      props.notebook.composite &&
        cell.engine !== null &&
        EngineBadge(h, cell.engine, cell.code),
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
          .children(`waits for ${props.waitsFor ?? cell.waitsFor}`),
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
      typing?.running === true &&
        h.span
          .class("nb-flag")
          .attr("title", "Your next change stops it")
          .children("running…"),
      dirty &&
        !conflict &&
        !sending &&
        !runsTyped &&
        h.span.class("nb-flag").children("edited here"),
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

    const toolbar =
      !props.notebook.docked &&
      h.div.class("nb-toolbar").children(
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
                    NotebookViewMessage.ClickedCode({
                      cell: cell.id,
                      show: !showsCode,
                    }),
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
    const native = () =>
      h.div
        .on("contextmenu", () => undefined)
        .on("focusin", NotebookViewMessage.FocusedCode({ cell: cell.id }))
        .on("focusout", ({ within }) =>
          within ? undefined : NotebookViewMessage.BlurredCode({ cell: cell.id }),
        );

    return h.div
      .class("nb-parts")
      .attr("data-near", props.near ? undefined : cell.id)
      .children(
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
              props.transfers.map(
                ({ cell: producer, label: name, engine: kind, names }) => {
                  const engine = kind === null ? "" : cellEngineLabel(kind);

                  return h.li.key(producer).children(
                    h.button
                      .class("nb-transfer")
                      .attrs({
                        type: "button",
                        title: `Select ${name}`,
                        "aria-label": `Reads ${names.join(", ") || name} from ${engine}`,
                      })
                      .on(
                        "click",
                        NotebookViewMessage.SelectedProducer({ cell: producer }),
                      )
                      .children(
                        Icon(h, "arrow-right", 12),
                        h.span.children("Reads"),
                        h.span.class("md-mono").children(names.join(", ") || name),
                        h.span.children(`from ${engine}`),
                      ),
                  );
                },
              ),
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
              (props.near ? null : WaitingOutputView(h, cell, operations)) ??
                (cell.output?.results !== undefined && props.inputs.length > 0
                  ? ResultMover(h, {
                      fallback: () => ResultParts(h, cell.output?.results?.parts ?? []),
                      key: "results",
                      props: {
                        target,
                        cell: cell.id,
                        etag: cell.etag,
                        results: cell.output.results,
                        bindings: props.inputs,
                        ready: connected && props.notebook.commits,
                        awaited: props.awaited,
                      },
                    })
                  : null) ??
                CellOutputView(h, target, cell, operations, ({ cell, accepted }) =>
                  NotebookViewMessage.SucceededCreate({ cell, accepted }),
                ),
              cell.output?.preview !== undefined &&
                Button(h, { variant: "secondary", size: "sm" })
                  .disabled(props.notebook.downloading)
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
                              target,
                              input,
                              writable: props.answers.includes(input.id),
                              ready: connected,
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
                    target,
                    cell,
                    parameter,
                    // A source parameter waits while the code editor holds the cell.
                    writable: operations.includes("notebook.edit") && !dirty,
                    ready: connected,
                    run: props.notebook.canRun,
                    save: operations.includes("notebook.save"),
                  },
                }),
              ),
            ),
        props.bindings.length > 0 &&
          h.div
            .key("bindings")
            .class("nb-bindings")
            .children(
              props.bindings.map((binding) =>
                BindingEditor(h, {
                  key: JSON.stringify([expanded, binding.runtime_id, binding.id]),
                  props: {
                    target,
                    binding,
                    writable: props.notebook.commits,
                    ready: connected,
                    awaited: props.awaited,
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
            .style(codeHeight(code))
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
                  language,
                  sql: frame,
                  catalog: props.notebook.catalog,
                  bindings: props.notebook.names,
                  editable: editable && !sending,
                  runnable: runnable && connected && !sending && active === undefined,
                  // Scratch code is in the notebook's language.
                  selectable:
                    props.notebook.scratchSql && operations.includes("runtime.execute"),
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
            .style(codeHeight(code))
            .attr("data-draft", dirty && !runsTyped ? "" : undefined)
            .children(
              h.div.class("md-code-stack").children(
                wrong !== null &&
                  h.pre
                    .key("mistake")
                    .class("md-code-tokens nb-mistake-at")
                    .attr("aria-hidden", "true")
                    .children(
                      code.slice(0, wrong.start),
                      h.mark.children(code.slice(wrong.start, wrong.end)),
                    ),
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
                    autocorrect: "off",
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
                          ? NotebookViewMessage.PressedDiscardShortcut({
                              cell: cell.id,
                            })
                          : undefined,
                    { preventDefault: true },
                  ),
              ),
            ),
        showsCode &&
          conflict &&
          !sending &&
          h.p
            .key("conflict")
            .class("nb-mistake")
            .attr("role", "status")
            .children(
              "Someone else changed this code.",
              h.button
                .attr("type", "button")
                .on("click", NotebookViewMessage.PressedRun({ cell: cell.id }))
                .children("Use mine"),
              h.button
                .attr("type", "button")
                .on(
                  "click",
                  NotebookViewMessage.PressedDiscardShortcut({ cell: cell.id }),
                )
                .children("Use theirs"),
            ),
        showsCode &&
          dirty &&
          typing === undefined &&
          cell.reversible === true &&
          !conflict &&
          !sending &&
          h.p
            .key("unrun")
            .class("nb-mistake")
            .attr("role", "status")
            .children("This code has not run. The result is from the version before."),
        showsCode &&
          mistake !== null &&
          !conflict &&
          h.p
            .key("mistake")
            .class("nb-mistake")
            .attrs({ role: "status", title: mistake.message })
            .children(mistake.message),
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
                    target,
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
              target,
              request: selection,
              observation: props.observation,
              connected,
              operations,
              label: "Selected SQL result",
              after: cell.id,
            },
            onEmit: {
              Dismissed: () =>
                NotebookViewMessage.DismissedSelection({ cell: cell.id }),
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
        findings.length > 0 &&
          h.ul
            .key("diagnostics")
            .class("nb-diagnostics")
            .children(
              findings.map((diagnostic, index) =>
                h.li
                  .key(String(index))
                  .attr("title", diagnostic.source + " / " + diagnostic.kind)
                  .children(diagnostic.message),
              ),
            ),
      );
  },
);

/** A cell's content, drawn now or by an earlier render that `h.lazy` kept. */
type CellContent =
  | ReturnType<typeof CellContent>
  | UiView.Node<
      NotebookViewMessage,
      UiView.Requirements<ReturnType<typeof CellContent>>
    >;

/**
 * The actions of the cell in hand, in one row at the foot of a compact window.
 *
 * It rests on the on-screen keyboard while someone types, so Run stays under the thumb.
 * A press leaves focus where it is, since a field that lost it would close the keyboard
 * and move the button away from the finger.
 */
export const CellDock = NotebookViewDef.fragment((h, props: CellProps) => {
  const { cell, active, draft } = props;
  const { connected, operations } = props.notebook;
  const label = labelOf(cell);
  const facts = factsOf(props);
  const groups = cellActions(facts);
  const { shown } = codeOf(props);
  const cancel = facts.cancellable ? active : undefined;
  const conflict = draft !== undefined && DraftEdits.conflicts(draft, cell);
  const tool = (name: string, icon: IconName) =>
    h.button
      .class("md-icon-button")
      .attrs({ type: "button", "aria-label": name, title: name })
      .children(Icon(h, icon, 18));

  return h.div
    .key("dock")
    .class("nb-dock")
    .attrs({ role: "toolbar", "aria-label": `Actions for ${label}`, "data-dock": "" })
    .on("mousedown", () => undefined, { preventDefault: "always" })
    .children(
      h.span.class("nb-dock-name md-mono").children(label),
      cell.code !== null &&
        tool(shown ? "Hide code" : "Show code", shown ? "eye-off" : "eye").on(
          "click",
          NotebookViewMessage.ClickedCode({ cell: cell.id, show: !shown }),
        ),
      facts.operations.includes("notebook.edit") &&
        tool("Add a cell below", "plus").on(
          "click",
          NotebookViewMessage.ClickedAddCell({ index: props.index + 1 }),
        ),
      groups.length > 0 && CellMenu(h, cell, props.menu, groups),
      cancel !== undefined
        ? Button(h, { variant: "secondary", size: "md" })
            .on("click", NotebookViewMessage.CancelledRun({ run: cancel }))
            .children(Icon(h, "stop", 14), "Stop")
        : operations.includes("runtime.run") &&
            Button(h, { variant: "primary", size: "md" })
              .attr(
                "aria-label",
                conflict
                  ? "Replace theirs and run"
                  : draft === undefined
                    ? "Run cell"
                    : "Save and run",
              )
              .disabled(props.sending || !connected)
              .on("click", NotebookViewMessage.PressedRun({ cell: cell.id }))
              .children(Icon(h, "play", 14), conflict ? "Replace" : "Run"),
    );
});

/** What the frame around a cell's content draws from. */
export interface CellFrame {
  /** The key of the glow the cell shows, or undefined for none. */
  readonly glow: string | undefined;
  /** Whether the cell's action menu or its context menu is open. */
  readonly active: boolean;
  /** Set while the keyboard holds the cell up to move it. */
  readonly lifted: boolean;
  /** Whether the user may add cells around this one. */
  readonly insertable: boolean;
  /** The cell whose context menu is open, and whether none may open, as in a move. */
  readonly context: string | null;
  readonly still: boolean;
}

/** A cell with its frame, as one node that the runtime knows again. */
type FramedCell = UiView.Node<
  NotebookViewMessage,
  UiView.Requirements<ReturnType<typeof CellFrameView>>
>;

/**
 * The frame last drawn around a content node, which belongs to one view alone.
 *
 * It keeps the finished node. The runtime makes a new one out of an element builder each
 * time a view returns it, and would compare every cell with itself.
 */
const framed = new WeakMap<
  object,
  { readonly frame: CellFrame; readonly drawn: FramedCell }
>();

/**
 * A cell around its content: its state bar, its handle and its add lines.
 *
 * `trigger` opens the context menu. It is new with every render, and what it draws
 * depends on `frame` alone, so a cell whose content and frame stayed the same is the
 * same node as before, which the runtime skips. In the expanded editor there is none.
 */
export const CellView = (
  h: Parameters<typeof CellFrameView>[0],
  props: CellProps,
  frame: CellFrame,
  content: CellContent,
  trigger: ContextMenuParts["trigger"] | undefined,
): FramedCell => {
  const before = framed.get(content);
  if (before !== undefined && sameFields(before.frame, frame)) {
    return before.drawn;
  }
  const drawn = UiView.toNode(CellFrameView(h, props, frame, content, trigger));
  framed.set(content, { frame, drawn });
  return drawn;
};

const CellFrameView = NotebookViewDef.fragment(
  (
    h,
    props: CellProps,
    frame: CellFrame,
    content: CellContent,
    trigger: ContextMenuParts["trigger"] | undefined,
  ) => {
    const { cell, selected, expanded, index } = props;
    const label = labelOf(cell);
    const code = codeOf(props);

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
        "data-collapsed":
          !code.shown && !hasOutput(cell) && cell.code !== null ? "" : undefined,
        "data-engine": (props.notebook.composite && cell.engine) || undefined,
        "data-manual": cell.manual ? "" : undefined,
        "data-waits": cell.waitsFor ?? undefined,
        "data-selected": selected ? "" : undefined,
        "data-dirty": props.draft === undefined ? undefined : "",
        "data-menu": frame.active ? "" : undefined,
        "data-disabled": cell.config.disabled ? "" : undefined,
        "data-code-toggled": props.code === true ? "" : undefined,
        "data-code-hidden": code.hidden ? "" : undefined,
        "aria-label": `Cell ${index + 1}: ${label}`,
      });

    const handle =
      props.notebook.reorderable &&
      !expanded &&
      h.button
        .class("nb-handle")
        .ref(CellHandle.at(cell.id))
        .attrs({
          type: "button",
          "data-cell-handle": "",
          "aria-label": `Move ${label}`,
          "aria-pressed": frame.lifted ? "true" : "false",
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
          (key) => {
            if (frame.lifted) {
              return liftedKeys.has(key.key)
                ? NotebookViewMessage.PressedHandleKey({ cell: cell.id, key: key.key })
                : undefined;
            }
            const action = shortcut(key);
            return action === undefined
              ? undefined
              : NotebookViewMessage.PressedCellShortcut({
                  cell: cell.id,
                  action,
                  on: "handle",
                });
          },
          { preventDefault: true },
        )
        .children(Icon(h, "grip", 14));

    const insert = (at: number, edge: "top" | "bottom", text: string) =>
      h.button
        .class("nb-insert")
        .attrs({ type: "button", "data-edge": edge, "aria-label": text, title: text })
        .on("click", NotebookViewMessage.ClickedAddCell({ index: at }))
        .children(h.span.class("nb-insert-plus").children(Icon(h, "plus", 12)));

    const body = h.div.class("nb-body");

    return (
      selected && !expanded ? article.onMount(Reveal({ id: cell.id })) : article
    ).children(
      h.span
        .class("nb-state")
        .attrs({ "aria-hidden": "true", title: cell.detail ?? stateText(cell) }),
      frame.glow !== undefined &&
        h.span
          .key(`glow-${frame.glow}`)
          .class("nb-glow")
          .style({ animationDelay: delayOf(cell.layer) }),
      handle !== false && frame.lifted
        ? handle.on("blur", NotebookViewMessage.BlurredHandle({ cell: cell.id }))
        : handle,
      (trigger === undefined
        ? body
        : trigger(body.attrs({ id: `${contextPrefix}${cell.id}`, tabindex: "-1" }))
      ).children(content),
      frame.insertable && index === 0 && insert(0, "top", `Add a cell above ${label}`),
      frame.insertable && insert(index + 1, "bottom", `Add a cell below ${label}`),
    );
  },
);
