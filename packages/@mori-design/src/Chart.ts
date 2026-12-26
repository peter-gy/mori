/**
 * mori's chart theme: the colors every chart and drawing mori makes is drawn in, for
 * light and dark.
 *
 * A chart writes each color as its light value in an SVG presentation attribute, such
 * as `fill="#0f2a23"`, and carries {@link style}, one `<style>` element whose rules
 * match those values by attribute and give them their dark values under
 * `@media (prefers-color-scheme: dark)`. The same SVG then follows the reader's theme
 * wherever it shows: as an `<img>`, inline in a sandboxed output frame, or as a file
 * opened on its own, because each of those evaluates the media query against the
 * page or system that shows it. A renderer without CSS media queries, such as resvg,
 * draws the light values, and `@mori/render` resolves the query for the theme it
 * draws before it rasterizes.
 *
 * JavaScript's `chart` helpers, the Lua prelude's `draw`, and Vega and Vega-Lite
 * charts read their colors here, and the output frame carries {@link stylesheet}, so
 * an SVG another engine writes in these colors, such as a Python cell's, follows the
 * theme too. A color outside the theme stays as its author wrote it in both themes.
 *
 * Each value is checked for contrast against {@link Tokens.paper}: text tokens reach
 * 4.5:1, series reach 3:1, `axis` sits below the series, and `grid` below `axis`, so
 * gridlines stay quieter than the data. The series keep their order in both themes
 * and pass the color-vision checks of mori's data visualization method for adjacent
 * series, and for every pair of the first three.
 *
 * @example
 * ```ts
 * import * as Chart from "@mori/design/Chart";
 *
 * const bar = `<rect width="40" height="20" fill="${Chart.light.series[0]}"/>`;
 * const svg = `<svg xmlns="http://www.w3.org/2000/svg">${Chart.style}${bar}</svg>`;
 * ```
 *
 * @module
 */

import { darkPalette, lightPalette } from "./tokens.ts";

/** The colors of one theme. */
export interface Tokens {
  /** Titles, strong labels, and a drawing's default mark. */
  readonly ink: string;
  /** Labels and notes. */
  readonly text: string;
  /** Tick labels, legends, and captions. */
  readonly muted: string;
  /** Baselines, a zero line, and tick marks. */
  readonly axis: string;
  /** Gridlines. */
  readonly grid: string;
  /** A quiet panel or band behind marks. */
  readonly wash: string;
  /** The surface a chart sits on: a halo behind a label, or text on an `ink` fill. */
  readonly paper: string;
  /** Categorical colors, assigned in order, one per series. */
  readonly series: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
}

/**
 * The theme on a light surface.
 *
 * Documents carry these values in drawings of their own, and {@link stylesheet} finds them
 * there, so they stay as they are when the interface around a chart changes color.
 */
export const light: Tokens = {
  ink: "#0f2a23",
  text: "#38433e",
  muted: "#68736d",
  axis: "#b4beb7",
  grid: "#e6ebe6",
  wash: "#f2f6f0",
  paper: lightPalette.surface,
  // Seafoam, indigo, orange, violet, amber, ocean, magenta, and olive.
  series: [
    "#009172",
    "#5366ce",
    "#d16022",
    "#8c54b2",
    "#b7810f",
    "#0e84b7",
    "#bf4a7f",
    "#60892c",
  ],
};

/** The theme on a dark surface, `--surface` in `style.css`. */
export const dark: Tokens = {
  ink: darkPalette.ink,
  text: darkPalette.inkBody,
  muted: darkPalette.inkMuted,
  axis: "#4d504d",
  grid: darkPalette.hairline,
  wash: "#222422",
  paper: darkPalette.surface,
  series: [
    "#2eb090",
    "#7d92e8",
    "#e27641",
    "#b180d4",
    "#ca932e",
    "#4aa3d2",
    "#da709d",
    "#7da84c",
  ],
};

/** Each light value beside the dark value that replaces it. */
const pairs = (): ReadonlyArray<readonly [string, string]> => {
  const roles = ["ink", "text", "muted", "axis", "grid", "wash", "paper"] as const;
  return [
    ...roles.map((role) => [light[role], dark[role]] as const),
    ...light.series.map(
      (color, index) => [color, dark.series[index] ?? color] as const,
    ),
  ];
};

const inDark = new Map(pairs());

/**
 * A light value as a color that also has its dark one, for a drawing that is part of a
 * page. It follows the page's `color-scheme`, also where that differs from the system's.
 */
export const adaptive = (color: string): string => {
  const other = inDark.get(color);

  return other === undefined ? color : `light-dark(${color}, ${other})`;
};

/**
 * The rules that turn the light values into the dark ones when the reader's theme is
 * dark, matching `fill` and `stroke` attributes by value. Values are lowercase
 * `#rrggbb`, and an attribute written another way, such as `#0F2A23`, keeps its color.
 */
export const stylesheet = `@media (prefers-color-scheme: dark){${pairs()
  .map(([from, to]) => `[fill="${from}"]{fill:${to}}[stroke="${from}"]{stroke:${to}}`)
  .join("")}}`;

/** {@link stylesheet} as the `<style>` element an SVG document carries. */
export const style = `<style>${stylesheet}</style>`;
