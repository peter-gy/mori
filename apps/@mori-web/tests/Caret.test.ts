import { assert, describe, it } from "@effect/vitest";
import { lineOf, shift } from "../src/views/notebook/Caret.ts";

const pane = { top: 100, bottom: 500 };

describe("the caret's line", () => {
  it("counts the lines before the caret", () => {
    assert.strictEqual(lineOf("a\nb\nc", 0), 0);
    assert.strictEqual(lineOf("a\nb\nc", 2), 1);
    assert.strictEqual(lineOf("a\nb\nc", 5), 2);
  });

  it("stays where it is while it is in view", () => {
    assert.strictEqual(shift({ top: 200, bottom: 224 }, pane), 0);
  });

  it("rises above what covers the pane's foot, and comes down from under its top", () => {
    const below = shift({ top: 600, bottom: 624 }, pane);
    assert.isBelow(624 - below, pane.bottom);
    const above = shift({ top: 40, bottom: 64 }, pane);
    assert.isAbove(40 - above, pane.top);
  });

  it("keeps its top in view where there is less room than a line", () => {
    const line = { top: 300, bottom: 324 };
    const by = shift(line, { top: 100, bottom: 110 });
    assert.isAtLeast(line.top - by, 100);
  });
});
