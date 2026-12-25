import { assert, describe, it } from "@effect/vitest";
import { reaching } from "../src/Approach.ts";

/** Elements of these heights, one below the other with a gap of 10. */
const stack = (heights: ReadonlyArray<number>) => {
  let top = 0;
  return heights.map((height) => {
    const stretch = { top, bottom: top + height };
    top += height + 10;
    return stretch;
  });
};

describe("reaching", () => {
  it("finds exactly what a look at every element finds", () => {
    const heights = Array.from({ length: 60 }, (_, index) => (index * 37) % 90);
    const elements = stack(heights);
    for (let top = -300; top < 4000; top += 13) {
      const visible = { top, bottom: top + 200 };
      const { from, to } = reaching(
        elements.length,
        (index) => elements[index],
        visible,
      );
      const expected = elements.flatMap((element, index) =>
        element.bottom > visible.top && element.top < visible.bottom ? [index] : [],
      );
      assert.deepStrictEqual(
        Array.from({ length: to - from }, (_, index) => from + index),
        expected,
      );
    }
  });

  it("asks for a few of a thousand", () => {
    const elements = stack(Array.from({ length: 1000 }, () => 50));
    let asked = 0;
    reaching(
      elements.length,
      (index) => {
        asked++;
        return elements[index];
      },
      { top: 30_000, bottom: 32_000 },
    );
    assert.isBelow(asked, 25);
  });
});
