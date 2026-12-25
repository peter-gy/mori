/**
 * The logo as SVG files, for pages that cannot run the components, such as a README, a
 * browser tab, or a slide.
 *
 * `bun run assets` writes them to `assets/`.
 *
 * @module
 */
import * as Clearing from "./Clearing.ts";
import * as Drawing from "./Drawing.ts";

/** The brand's colors. */
export const palette = {
  /** The logo on a light ground. */
  nightPine: "#0f2a23",
  /** The logo on a dark ground. */
  moonlight: "#e3e9db",
  /** The ground of the app icon. */
  forestFloor: "#0b1f1a",
} as const;

const svg = (drawing: Drawing.Drawing, color: string) => {
  const shapes = drawing.shapes.map(({ d, transform, weight }) => {
    const placed = transform === undefined ? "" : ` transform="${transform}"`;
    const thickened = weight === 0 ? "" : ` stroke="${color}" stroke-width="${weight}"`;

    return `<path${placed}${thickened} d="${d}"/>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${drawing.viewBox}" width="${drawing.width}" height="${drawing.height}" fill="${color}" role="img" aria-label="mori">${shapes.join("")}</svg>\n`;
};

const icon = () => {
  const side = 512;
  const mark = 344;
  const inset = (side - mark) / 2;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${side}" height="${side}" role="img" aria-label="mori"><rect width="${side}" height="${side}" rx="115" fill="${palette.forestFloor}"/><path transform="translate(${inset} ${inset}) scale(${mark / Clearing.box})" fill="${palette.moonlight}" d="${Clearing.outline(mark)}"/></svg>\n`;
};

/** A tab shows the icon at 16 to 32 pixels, on a ground that follows the system's theme. */
const favicon = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Clearing.box} ${Clearing.box}"><style>path{fill:${palette.nightPine}}@media(prefers-color-scheme:dark){path{fill:${palette.moonlight}}}</style><path d="${Clearing.outline(16)}"/></svg>\n`;

/** Every file by name. `-dark` files are for a dark ground. */
export const files = {
  "mark.svg": svg(Drawing.make("mark", 128), palette.nightPine),
  "mark-dark.svg": svg(Drawing.make("mark", 128), palette.moonlight),
  "lockup.svg": svg(Drawing.make("lockup", 96), palette.nightPine),
  "lockup-dark.svg": svg(Drawing.make("lockup", 96), palette.moonlight),
  "stacked.svg": svg(Drawing.make("stacked", 160), palette.nightPine),
  "stacked-dark.svg": svg(Drawing.make("stacked", 160), palette.moonlight),
  "app-icon.svg": icon(),
  "favicon.svg": favicon(),
} as const;
