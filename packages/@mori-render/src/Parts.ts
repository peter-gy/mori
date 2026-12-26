/**
 * Draws the numbers and charts of an output that the host describes as data.
 *
 * The page draws them itself rather than in a frame, so they update in place, a person can
 * take hold of them, and no HTML of a cell can pass for one.
 *
 * @module
 */
import { Component } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";
import { Schema } from "effect";
import type { Scope } from "effect";
import * as Chart from "@mori/design/Chart";
import type * as Plot from "@mori/design/Plot";
import * as Results from "@mori/protocol/Results";

type Content<M> = View.Content<M, Scope.Scope>;
type Part<Kind extends Results.Part["kind"]> = Extract<Results.Part, { kind: Kind }>;

/** Draws parts in another way, such as with handles to move them, or not when null. */
export interface Around<M> {
  readonly number?: (part: Part<"number">, at: number) => Content<M> | null;
  readonly chart?: (part: Part<"chart">, at: number) => Content<M> | null;
}

/** A shape with the colors of the page's theme. */
const ShapeView = <M>(h: Html.H<M>, { tag, attributes, text }: Plot.Shape) => {
  const { fill, stroke, ...others } = attributes;
  const element = tag === "text" ? h.svgText : h[tag];

  return element
    .attrs(
      Object.fromEntries(
        Object.entries(others).map(([name, value]) => [name, String(value)]),
      ),
    )
    .style({
      ...(fill !== undefined && { fill: Chart.adaptive(String(fill)) }),
      ...(stroke !== undefined && { stroke: Chart.adaptive(String(stroke)) }),
    })
    .children(text ?? null);
};

/**
 * A chart as part of the page, which scales with its box.
 *
 * As an image it would keep the light theme's colors in WebKit, and follow the system
 * rather than the page in Chromium.
 */
export const ChartDrawing = <M>(
  h: Html.H<M>,
  { title, series }: Results.Chart,
  drawn: Plot.Drawn,
) =>
  h.svg
    .class("media chart-drawing")
    .attrs({
      viewBox: `0 0 ${drawn.width} ${drawn.height}`,
      width: String(drawn.width),
      height: String(drawn.height),
      role: "img",
      "aria-roledescription": drawn.kind,
      "aria-label": title ?? series.map(({ name }) => name).join(", "),
    })
    .children(drawn.shapes.map((shape) => ShapeView(h, shape)));

/** Draws a chart. Its drawing loads by itself, since most notebooks show none. */
const LazyChart = Component.lazy("ChartPart", () =>
  import("@mori/design/Plot").then(({ chart }) =>
    Html.component({
      name: "ChartPart",
      props: Schema.Struct({ part: Results.Chart }),
      model: Schema.Null,
      message: Schema.Never,
    }).make({
      init: () => null,
      update: ($) => $.model,
      view: (h) => ChartDrawing(h, h.props.part, chart(h.props.part)),
    }),
  ),
);

/** The parts of an output in order. `media` draws the ones that are neither. */
export const PartsView = <M>(
  h: Html.H<M>,
  parts: ReadonlyArray<Results.Part>,
  media: (part: Part<"media">) => Content<M>,
  around: Around<M> = {},
) =>
  h.div.class("parts").children(
    parts.map((part, at) => {
      switch (part.kind) {
        case "number":
          return h.dl
            .key(String(at))
            .class("part-number")
            .children(
              h.dt.children(part.label),
              h.dd.children(around.number?.(part, at) ?? part.text),
            );
        case "chart":
          return h.div
            .key(String(at))
            .class("part")
            .children(
              around.chart?.(part, at) ??
                LazyChart(h, {
                  props: { part },
                  fallback: () => h.div.class("part-chart"),
                }),
            );
        default:
          return h.div.key(String(at)).class("part").children(media(part));
      }
    }),
  );
