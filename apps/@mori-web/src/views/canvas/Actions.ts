/**
 * What the Canvas view's menus offer, in the groups they show: the actions of a card, a
 * frame, or the canvas itself.
 *
 * A right click, a long press and the Menu key open the menu of what is under them. The
 * compact controls open the canvas's own.
 *
 * @module
 */
import type { IconName } from "@mori/design";
import * as Canvas from "@mori/protocol/Canvas";

/** One action, as a menu draws it. */
export interface Action {
  readonly value: string;
  readonly label: string;
  readonly icon: IconName;
  /** Whether the action is the canvas's choice now, for one of several. */
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

/** Related actions, which a menu separates from the next group. */
export interface Group {
  readonly name: string;
  readonly actions: ReadonlyArray<Action>;
}

/** An arrangement as the controls offer it. */
export interface Choice {
  readonly id: Canvas.Arrangement;
  readonly label: string;
  readonly hint: string;
  readonly icon: IconName;
}

export const arrangements: ReadonlyArray<Choice> = [
  {
    id: "down",
    label: "Down",
    hint: "Dependency layers from top to bottom",
    icon: "layers-down",
  },
  {
    id: "across",
    label: "Across",
    hint: "Dependency layers from left to right",
    icon: "layers-across",
  },
  {
    id: "engines",
    label: "Engines",
    hint: "A lane for each engine, layers aligned",
    icon: "lanes",
  },
  { id: "document", label: "Document", hint: "Cells in reading order", icon: "grid" },
  {
    id: "free",
    label: "Free",
    hint: "Drag nodes anywhere. Shift-drag to select several",
    icon: "move",
  },
];

/** What the actions depend on. */
export interface Facts {
  readonly arrangement: Canvas.Arrangement;
  /** Whether the notebook has cells of several engines. */
  readonly composite: boolean;
  /** Whether the canvas takes no change now. */
  readonly held: boolean;
  /** The cells picked for a frame. */
  readonly picked: ReadonlyArray<string>;
}

/** The value of the menu item that picks `arrangement`. */
const arrangeAs = (arrangement: Canvas.Arrangement) => `arrange:${arrangement}`;

/** The arrangement a picked menu item names, or undefined for another action. */
export const arrangementOf = (value: string) =>
  arrangements.find((option) => arrangeAs(option.id) === value)?.id;

/** The actions of the canvas itself. */
export const canvasActions = (facts: Facts): ReadonlyArray<Group> => [
  {
    name: "Arrangement",
    actions: arrangements.map((option) => ({
      value: arrangeAs(option.id),
      label: option.label,
      icon: option.icon,
      checked: option.id === facts.arrangement,
      disabled: facts.held || (option.id === "engines" && !facts.composite),
    })),
  },
  {
    name: "Zoom",
    actions: [
      { value: "fit", label: "Show every card", icon: "fit" },
      { value: "actual", label: "Zoom to 100%", icon: "expand" },
    ],
  },
  {
    name: "Frames",
    actions: [
      {
        value: "frame",
        label:
          facts.picked.length === 0
            ? "Frame picked cards"
            : `Frame ${facts.picked.length} picked`,
        icon: "frame",
        disabled: facts.held || facts.picked.length === 0,
      },
      { value: "spec", label: "Edit frames as JSON", icon: "code" },
    ],
  },
];

/** The actions of the node `node`: a cell's card, or a frame. */
export const nodeActions = (node: string, facts: Facts): ReadonlyArray<Group> =>
  node.startsWith(Canvas.nodeOf(""))
    ? [
        {
          name: "Frame",
          actions: [{ value: "show", label: "Zoom to frame", icon: "focus" }],
        },
        {
          name: "Remove",
          actions: [
            {
              value: "remove",
              label: "Remove frame",
              icon: "trash",
              danger: true,
              disabled: facts.held,
            },
          ],
        },
      ]
    : [
        {
          name: "Card",
          actions: [
            { value: "open", label: "Open in Notebook", icon: "notebook" },
            { value: "show", label: "Zoom to card", icon: "focus" },
            facts.picked.includes(node)
              ? { value: "unpick", label: "Unpick", icon: "close" }
              : { value: "pick", label: "Pick for a frame", icon: "plus" },
          ],
        },
      ];
