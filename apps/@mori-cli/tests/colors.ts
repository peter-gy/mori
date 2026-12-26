/** The design's colors as a page and a picture report them. */
import { darkPalette, lightPalette } from "@mori/design/Tokens";

export { darkPalette, lightPalette };

/** The red, green and blue of `#rrggbb`. */
export const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** `#rrggbb` as `getComputedStyle` writes it. */
export const rgb = (hex: string) => `rgb(${channels(hex).join(", ")})`;
