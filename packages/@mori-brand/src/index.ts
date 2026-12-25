/**
 * mori's logo as [`effect/ui`](https://github.com/Effect-TS/effect/tree/main/ai-docs/src/90_ui)
 * view functions.
 *
 * Each draws in the current text color, so a logo follows the theme of the text around
 * it, and picks the drawing that stays clear at its size.
 *
 * @module
 */
import type { Html } from "effect/ui/html";
import * as Drawing from "./Drawing.ts";

/** How a logo is drawn. */
export interface Options {
  /** The width of the mark in pixels. The name scales with it. Defaults to 20. */
  readonly size?: number | undefined;
  /**
   * What a screen reader says. Without it the logo is decorative, as inside a link that
   * has a name of its own.
   */
  readonly label?: string | undefined;
}

type Elements<Msg> = Pick<Html.H<Msg>, "svg" | "path">;

const draw = <Msg>(
  h: Elements<Msg>,
  arrangement: Drawing.Arrangement,
  { size = 20, label }: Options,
) => {
  const { viewBox, width, height, shapes } = Drawing.make(arrangement, size);

  return h.svg
    .attrs({
      viewBox,
      width: String(width),
      height: String(height),
      fill: "currentColor",
      role: label === undefined ? undefined : "img",
      "aria-label": label,
      "aria-hidden": label === undefined ? "true" : undefined,
    })
    .children(
      ...shapes.map(({ d, transform, weight }) =>
        h.path.attrs({
          d,
          transform,
          stroke: weight === 0 ? undefined : "currentColor",
          "stroke-width": weight === 0 ? undefined : String(weight),
        }),
      ),
    );
};

/** The clearing alone, for a place where the name is known or stands nearby. */
export const Mark = <Msg>(h: Elements<Msg>, options: Options = {}) =>
  draw(h, "mark", options);

/** The clearing with the name beside it. */
export const Lockup = <Msg>(h: Elements<Msg>, options: Options = {}) =>
  draw(h, "lockup", options);

/** The clearing with the name under it, for a page that opens with the logo. */
export const Stacked = <Msg>(h: Elements<Msg>, options: Options = {}) =>
  draw(h, "stacked", options);
