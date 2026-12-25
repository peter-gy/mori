/**
 * The clearing, mori's mark: the view straight up from a forest floor.
 *
 * Trees lean in from every side, and their tips stop at one circle. The moon is the
 * space they leave open, so nothing draws it.
 *
 * @module
 */

/** The side of the square the mark is drawn in. */
export const box = 64;

/** How the trees stand for one range of sizes. */
interface Cut {
  readonly trees: number;
  /** The radius of the circle the tips stop at. */
  readonly opening: number;
  /** How wide a trunk is where it leaves the picture. */
  readonly trunk: number;
  /** How far out the trunks start, repeated around the circle. */
  readonly reach: ReadonlyArray<number>;
}

const large: Cut = {
  trees: 30,
  opening: 13.2,
  trunk: 3.5,
  reach: [31, 26, 29, 24.5, 30, 27],
};

const medium: Cut = { trees: 18, opening: 13, trunk: 5.4, reach: [31, 26.5, 29] };

const small: Cut = { trees: 11, opening: 13, trunk: 8.6, reach: [31] };

/** The drawing that stays clear at `pixels`. Smaller ones have fewer, wider trees. */
const cutAt = (pixels: number): Cut =>
  pixels > 60 ? large : pixels > 28 ? medium : small;

/** The mark as one SVG path in a square of {@link box} units, drawn for `pixels`. */
export const outline = (pixels: number): string => {
  const { trees, opening, trunk, reach } = cutAt(pixels);

  return Array.from({ length: trees }, (_, tree) => {
    const angle = (2 * Math.PI * tree) / trees - Math.PI / 2;
    const start = reach[tree % reach.length] ?? box / 2;
    const point = (radius: number, aside: number) =>
      [
        box / 2 + radius * Math.cos(angle) - aside * Math.sin(angle),
        box / 2 + radius * Math.sin(angle) + aside * Math.cos(angle),
      ]
        .map((value) => Number(value.toFixed(2)))
        .join(" ");

    return `M${point(opening, 0)}L${point(start, trunk / 2)}L${point(start, -trunk / 2)}z`;
  }).join("");
};
