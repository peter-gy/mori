/**
 * The cards the canvas draws a notebook's results on: a cell's output with its error,
 * console or empty state, a tile that labels one output, and a frame that composes
 * tiles into rows, columns and grids.
 *
 * The web's Canvas view places these cards on its stage, and a render draws a frame
 * on its own, so a frame looks the same in both.
 *
 * @module
 */
import type { Html } from "effect/ui/html";
import { Dot, Icon } from "@mori/design";
import * as Canvas from "@mori/protocol/Canvas";
import type * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import * as Media from "./Media.ts";
import * as Vega from "./Vega.ts";
import { cancelledText, duration, skippedText, statusText } from "./Result.ts";

/** What a cell's card shows, which sets how wide the card is. */
export type Kind =
  | "table"
  | "frame"
  | "image"
  | "prose"
  | "text"
  | "error"
  | "console"
  | "empty";

/** What `cell` displays. */
export function kindOf(cell: Snapshot.Cell, operations: ReadonlyArray<string>): Kind {
  if (cell.error !== null) {
    return "error";
  }
  if (cell.output === null) {
    return cell.console.length > 0 ? "console" : "empty";
  }
  if (Table.source(cell.output, operations) !== null) {
    return "table";
  }
  const output = Media.pick(cell.output);
  if (Vega.matches(output)) {
    return "image";
  }
  if (Media.isHtml(output)) {
    return "frame";
  }
  if (output.mimetype.startsWith("image/")) {
    return "image";
  }
  if (output.mimetype === "text/markdown") {
    return "prose";
  }
  return "text";
}

/** How wide a card of each kind is, so a table shows its columns and a value stays compact. */
export const widths: Record<Kind, number> = {
  table: 600,
  frame: 520,
  image: 540,
  prose: 460,
  text: 400,
  error: 420,
  console: 420,
  empty: 260,
};

/** The cell a layout names, by id, by name, or by the label the views show. */
export const resolve = (cells: ReadonlyArray<Snapshot.Cell>, name: string) =>
  cells.find((cell) => cell.id === name) ??
  cells.find((cell) => cell.name === name) ??
  cells.find((cell) => cell.label === name);

/** A card's quiet note on a result: how long it took, or its state. */
export const metaOf = (cell: Snapshot.Cell) => {
  if (
    cell.status === "current" &&
    cell.startedAt !== null &&
    cell.completedAt !== null
  ) {
    return duration(cell.completedAt - cell.startedAt);
  }
  return cell.status === "outdated" ? "outdated" : statusText(cell);
};

/** What the cards of a notebook draw with. */
export interface Context {
  readonly target: Notebook.Target;
  readonly operations: ReadonlyArray<string>;
  /** The selected cell, whose output takes the pointer, or null. */
  readonly selected: string | null;
  readonly form: Media.Form;
  /** The time zone times show in. Defaults to the page's. */
  readonly zone?: string | undefined;
}

/** How many console entries a cell without output shows. */
const consoleEntries = 8;

/** What a cell shows: its error, its output, its console, or why it shows nothing yet. */
export const OutputView = <M>(h: Html.H<M>, context: Context, cell: Snapshot.Cell) =>
  h.div
    .class("canvas-node-output")
    .children(
      cell.error !== null
        ? h.pre
            .class("canvas-node-error")
            .children(
              cell.error.name === null
                ? cell.error.message
                : `${cell.error.name}: ${cell.error.message}`,
            )
        : cell.output !== null
          ? Media.CellOutputView(
              h,
              context.target,
              cell,
              context.operations,
              undefined,
              cell.id,
              context.form,
              context.zone,
            )
          : cell.console.length > 0
            ? h.div
                .class("canvas-node-console")
                .children(
                  cell.console
                    .slice(-consoleEntries)
                    .map((entry) => Media.ConsoleEntryView(h, entry, context.form)),
                )
            : cell.status === "skipped"
              ? h.p
                  .class("canvas-node-empty")
                  .attr("data-status", "skipped")
                  .children(skippedText(cell))
              : h.p
                  .class("canvas-node-empty")
                  .children(
                    cell.status === "running" || cell.status === "queued"
                      ? "Waiting for output…"
                      : cell.status === "unexecuted"
                        ? "Not run yet"
                        : cell.status === "cancelled"
                          ? cancelledText(cell)
                          : "No output",
                  ),
    );

/** One cell's output in a frame, under a quiet label. */
export const TileView = <M>(
  h: Html.H<M>,
  context: Context,
  cells: ReadonlyArray<Snapshot.Cell>,
  name: string,
  width: number | undefined,
) => {
  const cell = resolve(cells, name);
  if (cell === undefined) {
    return h.div
      .class("canvas-tile")
      .attr("data-missing", "")
      .style({ width: `${width ?? 260}px` })
      .children(h.p.class("canvas-tile-missing").children(`No cell named “${name}”`));
  }
  const selected = context.selected === cell.id;
  const kind = kindOf(cell, context.operations);
  return h.div
    .class("canvas-tile")
    .attrs({
      "data-cell": cell.id,
      "data-status": cell.status,
      "data-kind": kind,
      "data-live": selected ? "" : undefined,
      "aria-current": selected ? "true" : undefined,
      role: "group",
      "aria-label": `${cell.label}, ${cell.status === "outdated" ? "outdated" : statusText(cell)}`,
    })
    .style({ width: `${width ?? widths[kind]}px` })
    .children(
      h.div
        .class("canvas-tile-head")
        .children(
          Dot(h, cell.status),
          h.span.class("canvas-tile-label").children(cell.label),
          h.span.class("canvas-tile-meta").children(metaOf(cell)),
        ),
      OutputView(h, context, cell),
    );
};

/** A frame: its title above, and its tiles laid out as its spec nests them. */
export const FrameView = <M>(
  h: Html.H<M>,
  context: Context,
  cells: ReadonlyArray<Snapshot.Cell>,
  frame: Canvas.Frame,
  remove?: M,
) => {
  const count = new Set(Canvas.cells(frame.layout)).size;
  const compose = (layout: Canvas.Layout): ReturnType<typeof TileView<M>> => {
    if (typeof layout === "string") {
      return TileView(h, context, cells, layout, undefined);
    }
    if ("cell" in layout) {
      return TileView(h, context, cells, layout.cell, layout.width);
    }
    if ("row" in layout) {
      return h.div.class("canvas-frame-row").children(layout.row.map(compose));
    }
    if ("column" in layout) {
      return h.div.class("canvas-frame-column").children(layout.column.map(compose));
    }
    return h.div
      .class("canvas-frame-grid")
      .style({ gridTemplateColumns: `repeat(${layout.columns ?? 3}, auto)` })
      .children(layout.grid.map(compose));
  };
  return h.section
    .key(Canvas.nodeOf(frame.id))
    .class("canvas-frame")
    .attrs({
      "data-node": Canvas.nodeOf(frame.id),
      "aria-label": `Frame: ${frame.title}`,
      tabindex: "-1",
    })
    .children(
      h.header.class("canvas-frame-head").children(
        h.span.class("canvas-frame-title").children(frame.title),
        h.span
          .class("canvas-frame-count")
          .children(`${count} ${count === 1 ? "cell" : "cells"}`),
        remove !== undefined &&
          h.button
            .class("canvas-frame-remove")
            .attrs({
              type: "button",
              "aria-label": `Remove frame ${frame.title}`,
              title: "Remove this frame",
            })
            .on("click", remove)
            .children(Icon(h, "close", 13)),
      ),
      h.div.class("canvas-frame-body").children(compose(frame.layout)),
    );
};
