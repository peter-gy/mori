import { assert, describe, it } from "@effect/vitest";
import {
  activation,
  dragDistance,
  holdDelay,
  holdTolerance,
  scrollSpeed,
  shifts,
  slotOf,
} from "../src/views/notebook/SortCells.ts";

const mouse = { pointerType: "mouse", x: 100, y: 100, time: 0 };
const finger = { pointerType: "touch", x: 100, y: 100, time: 0 };

describe("activation", () => {
  it("lets a mouse click a handle, and drags once the pointer travels", () => {
    assert.strictEqual(activation(mouse, 102, 101, 500), "wait");
    assert.strictEqual(activation(mouse, 100, 100 + dragDistance, 10), "lift");
  });

  it("lifts under a resting finger and lets a moving finger scroll", () => {
    assert.strictEqual(activation(finger, 101, 102, holdDelay - 1), "wait");
    assert.strictEqual(activation(finger, 101, 102, holdDelay), "lift");
    assert.strictEqual(activation(finger, 100, 101 + holdTolerance, 40), "abort");
  });
});

// Three cells, 100, 300 and 50 tall, with a 40px gap.
const boxes = [
  { top: 0, height: 100 },
  { top: 140, height: 300 },
  { top: 480, height: 50 },
];

describe("slotOf", () => {
  it("lands past every cell whose middle the lifted cell's middle passed", () => {
    assert.strictEqual(slotOf(boxes, 0, 50), 0);
    assert.strictEqual(slotOf(boxes, 0, 289), 0);
    assert.strictEqual(slotOf(boxes, 0, 291), 1);
    assert.strictEqual(slotOf(boxes, 0, 600), 2);
    assert.strictEqual(slotOf(boxes, 2, -20), 0);
  });
});

describe("shifts", () => {
  it("slides the passed cells by the lifted height and gap, and the cell into their room", () => {
    assert.deepStrictEqual(shifts(boxes, 0, 2, 40), [430, -140, -140]);
    assert.deepStrictEqual(shifts(boxes, 2, 0, 40), [90, 90, -480]);
    assert.deepStrictEqual(shifts(boxes, 1, 1, 40), [0, 0, 0]);
  });
});

describe("scrollSpeed", () => {
  it("scrolls faster the deeper the pointer reaches into an edge", () => {
    assert.strictEqual(scrollSpeed(400, 0, 800), 0);
    assert.isBelow(scrollSpeed(10, 0, 800), scrollSpeed(60, 0, 800));
    assert.isBelow(scrollSpeed(60, 0, 800), 0);
    assert.isAbove(scrollSpeed(790, 0, 800), scrollSpeed(740, 0, 800));
    assert.isAbove(scrollSpeed(740, 0, 800), 0);
  });
});
