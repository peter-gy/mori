/** The bands a tall image is cut into. */
import { expect, it } from "vite-plus/test";
import * as Png from "../src/Png.ts";

it("shows every row of a tall image in some band, at every scale", () => {
  const wrong: Array<unknown> = [];

  for (let percent = 100; percent <= 200; percent++) {
    const scale = percent / 100;

    for (const height of [100, 784, 1568, 1569, 4001, 12_345]) {
      const total = Math.round(height * scale);
      let end = 0;
      let offset: number | null = 0;

      for (let count = 0; offset !== null && count < 40; count++) {
        const band = Png.cut(total, scale, offset);
        const isSound: boolean =
          band.top <= end &&
          band.top + band.height > end &&
          band.height <= Png.longEdge &&
          band.clipped === (band.next !== null);

        if (!isSound) {
          wrong.push({ scale, height, offset, end, band });
        }
        end = band.top + band.height;
        offset = band.next;
      }
      if (end !== total) {
        wrong.push({ scale, height, end, total });
      }
    }
  }
  expect(wrong.slice(0, 1)).toEqual([]);
});
