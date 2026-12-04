/**
 * The component a render draws: one cell's output, a frame of tiles, or the canvas,
 * at a fixed width on the page's surface.
 *
 * The server renders it with `HtmlServer.renderToHtml`, and the render page hydrates
 * the same component with the props the server embedded, so the browser shows exactly
 * what the server laid out, with the frames and measurements only a browser makes.
 *
 * @module
 */
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Layer, Schema } from "effect";
import * as Media from "./Media.ts";

/** What a render shows. */
export const Shown = Schema.Union([
  Schema.TaggedStruct("Cell", { cell: Snapshot.Cell }),
]);
export type Shown = typeof Shown.Type;

/** The props of {@link Root}. */
export const Props = Schema.Struct({
  target: Notebook.Target,
  operations: Schema.Array(Schema.String),
  form: Schema.Literals(["live", "static"]),
  /** The width the content lays out at, in CSS pixels. */
  width: Schema.Number,
  shown: Shown,
});
export type Props = typeof Props.Type;

/** How many console entries a cell without output shows, as the canvas does. */
const consoleEntries = 8;

/** What a cell shows: its error, its output, its console, or why it shows nothing. */
export const CellView = <M>(
  h: Html.H<M>,
  target: Notebook.Target,
  operations: ReadonlyArray<string>,
  cell: Snapshot.Cell,
  form: Media.Form,
) =>
  cell.error !== null
    ? h.pre
        .class("render-error")
        .children(
          cell.error.name === null
            ? cell.error.message
            : `${cell.error.name}: ${cell.error.message}`,
        )
    : cell.output !== null
      ? Media.CellOutputView(h, target, cell, operations, undefined, null, form)
      : cell.console.length > 0
        ? h.div
            .class("render-console")
            .children(
              cell.console
                .slice(-consoleEntries)
                .map((entry) => Media.ConsoleEntryView(h, entry, form)),
            )
        : h.p
            .class("render-empty")
            .children(
              cell.status === "running" || cell.status === "queued"
                ? "Waiting for output…"
                : cell.status === "unexecuted"
                  ? "Not run yet"
                  : "No output",
            );

/** One cell, frame or canvas, laid out at the render's width. */
export const Root = Html.component({
  name: "MoriRender",
  props: Props,
  model: Schema.Struct({}),
  message: Schema.Never,
})
  .make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) =>
      h.div
        .class("render-root")
        .attrs({ "data-render": h.props.shown._tag.toLowerCase() })
        .style({ width: `${h.props.width}px` })
        .children(
          CellView(
            h,
            h.props.target,
            h.props.operations,
            h.props.shown.cell,
            h.props.form,
          ),
        ),
  })
  .pipe(Component.provide(Layer.mergeAll(Notebook.Live.layer, Notebook.Edit.layer)));
