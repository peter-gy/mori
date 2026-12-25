/** Which columns of a wide table are drawn. */
import { assert, describe, it } from "@effect/vitest";
import * as Viewport from "../src/relation/viewport.ts";

const widths = Array.from({ length: 100 }, () => 8);
/** The columns in view of a grid 400 pixels wide, whose columns are 100 pixels each. */
const at = (left: number) => Viewport.columnsIn(widths, 10, left, left + 400);

describe("columnsIn", () => {
  it("covers what is in view, with some ready on either side", () => {
    for (let left = 0; left <= 9600; left += 37) {
      const { from, to } = at(left);
      const first = Math.floor(left / 100);
      const last = Math.min(100, Math.ceil((left + 400) / 100));
      assert.isAtMost(from, Math.max(0, first - 1));
      assert.isAtLeast(to, Math.min(100, last + 2));
      assert.isAtMost(to - from, 20);
    }
  });

  it("stays the same while a scroll moves by less than a few columns", () => {
    const ranges = new Set(
      Array.from({ length: 1000 }, (_, pixel) => JSON.stringify(at(2000 + pixel))),
    );
    assert.isAtMost(ranges.size, 7);
  });

  it("reaches the last column at the end, whatever a pixel is worth", () => {
    assert.strictEqual(at(9600).to, 100);
    assert.deepStrictEqual(Viewport.columnsIn([8], 10, 5000, 5400), { from: 0, to: 1 });
  });
});
