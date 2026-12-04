/**
 * Whether a cell shows its code in the Notebook view, and what showing or hiding it
 * changes.
 *
 * A cell's code shows by default unless its `hide_code` setting is on or its output
 * displays prose, HTML or an image. Selecting the cell reveals it, and a draft or the
 * expanded editor always shows it. The toolbar's eye, the menu, `H` on the cell's
 * name, handle, eye or strip, and the notebook's Show all code and Hide all code
 * override that per cell in this view. On a host that permits `notebook.edit`,
 * showing or hiding one cell's code also writes its `hide_code`, so other clients and
 * the saved file follow.
 *
 * @module
 */
import { pick } from "@mori/render/Media";
import type * as Snapshot from "@mori/view/Snapshot";

/** Overrides set in this view, by cell id: `true` shows the code, `false` hides it. */
export type Overrides = ReadonlyMap<string, boolean>;

/** Whether the cell's output displays prose, HTML or an image, which reads first. */
const displaysOutput = (cell: Snapshot.Cell) =>
  cell.output !== null &&
  cell.error === null &&
  cell.console.length === 0 &&
  cell.inputs.length === 0 &&
  /^(text\/html|text\/markdown|image\/|application\/vnd\.vega)/.test(
    pick(cell.output).mimetype,
  );

/** Whether the code shows by default, from the cell's setting and its output. */
const shownByDefault = (cell: Snapshot.Cell, hideCode = cell.config.hideCode) =>
  !hideCode && !displaysOutput(cell);

/** How the view holds the cell when it draws it. */
export interface Viewing {
  readonly override: boolean | undefined;
  readonly selected: boolean;
  /** Set while a draft or the expanded editor holds the cell's code. */
  readonly editing: boolean;
}

/** Whether the cell's code shows. A cell whose host withholds its source has none. */
export const codeShown = (cell: Snapshot.Cell, viewing: Viewing) =>
  cell.code !== null &&
  (viewing.editing || (viewing.override ?? (viewing.selected || shownByDefault(cell))));

/**
 * What showing or hiding the cell's code changes: the `hide_code` to write when the
 * host permits edits and the setting is what keeps the code from showing as asked,
 * and the override that shows the result at once, before the host's answer arrives.
 * Prose keeps its code folded without a setting, so hiding it writes nothing.
 */
export const setCode = (cell: Snapshot.Cell, show: boolean, editable: boolean) => ({
  hideCode:
    editable && shownByDefault(cell) !== show && cell.config.hideCode === show
      ? !show
      : undefined,
  override: show,
});

/**
 * Whether an override still changes what the cell shows. Once the host's setting
 * agrees with it, the override goes, so a later change from another client shows.
 */
const matters = (cell: Snapshot.Cell, override: boolean, selected: boolean) =>
  (selected || shownByDefault(cell)) !== override;

/** The overrides that still matter, the same map when none went. */
export function prune(
  overrides: Overrides,
  snapshot: Snapshot.Snapshot,
  selected: string | null,
): Overrides {
  const kept = [...overrides].filter(([id, override]) => {
    const cell = snapshot.cells.find((candidate) => candidate.id === id);
    return cell !== undefined && matters(cell, override, id === selected);
  });

  return kept.length === overrides.size ? overrides : new Map(kept);
}
