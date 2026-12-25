/**
 * The logo's arrangements, which the components and the files draw alike.
 *
 * @module
 */
import * as Clearing from "./Clearing.ts";
import * as Lettering from "./Lettering.ts";

/**
 * How the logo is arranged. `mark` is the clearing alone, `lockup` sets the name beside
 * it, and `stacked` sets the name under it.
 */
export type Arrangement = "mark" | "lockup" | "stacked";

/** One shape of a drawing, filled in the logo's color. */
interface Shape {
  readonly d: string;
  readonly transform?: string;
  /** How much the shape is thickened, in its own units. */
  readonly weight: number;
}

/** A logo ready to be drawn as an SVG element. */
export interface Drawing {
  readonly viewBox: string;
  readonly width: number;
  readonly height: number;
  readonly shapes: ReadonlyArray<Shape>;
}

const round = (value: number) => Number(value.toFixed(2));

/**
 * How much to thicken the letters at an x-height in pixels.
 *
 * Italiana's hairlines are a sixtieth of the x-height, which is less than a pixel can
 * show in a toolbar.
 */
const weightAt = (pixels: number) => (pixels < 15 ? 4.5 : pixels < 26 ? 2 : 0);

/** The name, `tall` units high without its dot, with its first stem and baseline at a point. */
const name = (tall: number, x: number, baseline: number, scale: number): Shape => ({
  d: Lettering.outline,
  transform: `translate(${round(x)} ${round(baseline)}) scale(${round(tall / Lettering.xHeight)})`,
  weight: weightAt(tall * scale),
});

/** The logo in an arrangement, with a mark `size` pixels wide. */
export const make = (arrangement: Arrangement, size: number): Drawing => {
  const { box } = Clearing;
  const scale = size / box;
  const mark: Shape = { d: Clearing.outline(size), weight: 0 };
  const framed = (
    width: number,
    top: number,
    height: number,
    shapes: ReadonlyArray<Shape>,
  ): Drawing => ({
    viewBox: `0 ${top} ${round(width)} ${round(height)}`,
    width: round(width * scale),
    height: round(height * scale),
    shapes,
  });

  if (arrangement === "mark") {
    return framed(box, 0, box, [mark]);
  }
  if (arrangement === "lockup") {
    // The mark's center sits at half the height of the letters. The frame leaves the
    // same room under the mark as the dot of the i takes over it.
    const tall = 40;
    const left = box + 22;
    const over = 3;

    return framed(
      left + (Lettering.width * tall) / Lettering.xHeight + 1,
      -over,
      box + 2 * over,
      [mark, name(tall, left, box / 2 + tall / 2, scale)],
    );
  }
  // The name is as wide as the mark, which makes one column of the two.
  const tall = (box * Lettering.xHeight) / Lettering.width;
  const baseline = box + 16 + (tall * Lettering.height) / Lettering.xHeight;

  return framed(box, 0, baseline + 1, [mark, name(tall, 0, baseline, scale)]);
};
