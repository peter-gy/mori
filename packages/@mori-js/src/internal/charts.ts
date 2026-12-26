/**
 * The `chart` helpers of JavaScript cells, which draw with `@mori/design/Plot`.
 *
 * Every cell can call `chart.bar(rows, { x, y })`, `chart.line(rows, { x, y })`, and
 * `chart.scatter(rows, { x, y })`.
 *
 * @module
 */
import * as Plot from "@mori/design/Plot";
import * as Render from "./render.ts";

const helper =
  (draw: typeof Plot.bar) =>
  (rows: unknown, options: unknown): Render.Html => {
    const drawing = draw(rows, options);

    // The SVG beside the HTML lets a client draw the chart as an image.
    return Render.html(drawing, { "image/svg+xml": drawing });
  };

export const bar = helper(Plot.bar);
export const line = helper(Plot.line);
export const scatter = helper(Plot.scatter);
