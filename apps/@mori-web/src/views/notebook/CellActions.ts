/**
 * The actions a notebook cell offers, in the groups its menu and context menu show:
 * running it, editing it, its place and layout, and deleting it.
 *
 * Each action appears only when the host permits it: running needs `runtime.run`, and
 * every change to the document needs `notebook.edit`. Showing or hiding code works on
 * every cell with source, in this view when the host refuses edits. The keys listed
 * work while focus is on the cell's handle or name, Shift+Enter also works in its
 * code, and H also works on the toolbar's eye and the Show code strip.
 *
 * @module
 */
import type { IconName } from "@mori/design";

const values = [
  "run",
  "cancel",
  "add-above",
  "add-below",
  "rename",
  "copy",
  "hide-code",
  "show-code",
  "toggle-code",
  "disable",
  "enable",
  "up",
  "down",
  "fold",
  "unfold",
  "expand",
  "delete",
] as const;

/** The value a menu reports when an action is picked. */
export type CellActionValue = (typeof values)[number];

/** Whether a menu's pick names an action. */
export const isCellAction = (value: string): value is CellActionValue =>
  (values as ReadonlyArray<string>).includes(value);

/** One action, as a menu item draws it. */
interface CellAction {
  readonly value: CellActionValue;
  readonly label: string;
  readonly icon: IconName;
  /** The keys that do it, as the menu prints them. */
  readonly keys?: string;
  readonly disabled: boolean;
  readonly danger?: boolean;
}

/** A run of related actions, which a menu separates from the next. */
export interface CellActionGroup {
  readonly group: "run" | "edit" | "layout" | "danger";
  readonly actions: ReadonlyArray<CellAction>;
}

/** What the actions depend on: the cell, where it sits, and what the host permits. */
export interface CellFacts {
  readonly operations: ReadonlyArray<string>;
  /** Whether the host sends the cell's source. Settings are edited with it. */
  readonly code: boolean;
  /** Whether the cell's code shows in this view. */
  readonly codeShown: boolean;
  readonly disabled: boolean;
  readonly output: boolean;
  readonly folded: boolean;
  readonly sql: boolean;
  /** Whether the cell is open in the expanded editor. */
  readonly expanded: boolean;
  /** Set while a run of the cell can be cancelled. */
  readonly cancellable: boolean;
  /** Set while an edit or run of the cell is on its way. */
  readonly sending: boolean;
  /** The cell's place in the order on screen, or undefined when it can't move. */
  readonly position: { readonly index: number; readonly count: number } | undefined;
}

const action = (
  value: CellActionValue,
  label: string,
  icon: IconName,
  options: Partial<Pick<CellAction, "keys" | "disabled" | "danger">> = {},
): CellAction => ({ value, label, icon, disabled: false, ...options });

/** The groups of actions a cell offers, leaving out empty groups. */
export function cellActions(facts: CellFacts): ReadonlyArray<CellActionGroup> {
  const editable = facts.operations.includes("notebook.edit");
  const configurable = editable && facts.code;
  const runs = facts.operations.includes("runtime.run");
  const position = facts.position;
  const groups: ReadonlyArray<CellActionGroup> = [
    {
      group: "run",
      actions: [
        ...(facts.cancellable
          ? [action("cancel", "Cancel run", "stop")]
          : runs
            ? [
                action("run", "Run cell", "play", {
                  keys: "⇧↵",
                  disabled: facts.sending,
                }),
              ]
            : []),
        ...(facts.sql && facts.code && !facts.expanded
          ? [action("expand", "Expand cell", "split")]
          : []),
      ],
    },
    {
      group: "edit",
      actions: [
        ...(editable
          ? [
              action("add-above", "Add cell above", "plus"),
              action("add-below", "Add cell below", "plus"),
            ]
          : []),
        ...(configurable ? [action("rename", "Rename", "pencil")] : []),
        ...(facts.code
          ? [
              action("copy", "Copy code", "copy"),
              facts.codeShown
                ? action("hide-code", "Hide code", "eye-off", { keys: "H" })
                : action("show-code", "Show code", "eye", { keys: "H" }),
            ]
          : []),
        ...(configurable
          ? [
              facts.disabled
                ? action("enable", "Enable cell", "power")
                : action("disable", "Disable cell", "power"),
            ]
          : []),
      ],
    },
    {
      group: "layout",
      actions: [
        ...(position === undefined
          ? []
          : [
              action("up", "Move up", "arrow-up", {
                keys: "⌥↑",
                disabled: position.index === 0,
              }),
              action("down", "Move down", "arrow-down", {
                keys: "⌥↓",
                disabled: position.index === position.count - 1,
              }),
            ]),
        ...(facts.output
          ? [
              facts.folded
                ? action("unfold", "Show output", "unfold")
                : action("fold", "Collapse output", "fold"),
            ]
          : []),
      ],
    },
    {
      group: "danger",
      actions: editable
        ? [action("delete", "Delete cell", "trash", { keys: "⌥⌫", danger: true })]
        : [],
    },
  ];

  return groups.filter((group) => group.actions.length > 0);
}

/**
 * The action a key on the cell's handle or name stands for: Shift+Enter runs, H shows
 * or hides the code, Alt+Up and Alt+Down move, and Alt+Backspace deletes.
 */
export function shortcut(key: {
  readonly key: string;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
}): CellActionValue | undefined {
  if (key.ctrl || key.meta) {
    return undefined;
  }
  if (key.shift && !key.alt) {
    return key.key === "Enter" ? "run" : key.key === "H" ? "toggle-code" : undefined;
  }
  if (!key.alt && (key.key === "h" || key.key === "H")) {
    return "toggle-code";
  }
  if (!key.alt || key.shift) {
    return undefined;
  }

  return key.key === "ArrowUp"
    ? "up"
    : key.key === "ArrowDown"
      ? "down"
      : key.key === "Backspace"
        ? "delete"
        : undefined;
}
