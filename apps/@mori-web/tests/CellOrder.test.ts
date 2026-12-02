import { assert, it } from "@effect/vitest";
import { place } from "../src/views/notebook/CellOrder.ts";

function permutations(ids: ReadonlyArray<string>): Array<Array<string>> {
  if (ids.length === 0) {
    return [[]];
  }
  return ids.flatMap((id) =>
    permutations(ids.filter((other) => other !== id)).map((tail) => [id, ...tail]),
  );
}

it("places a cell alongside its target and preserves the order of every other cell", () => {
  for (const order of permutations(["a", "b", "c", "d", "__proto__"])) {
    for (const cell of order) {
      for (const anchor of order) {
        for (const after of [false, true]) {
          const move = { cell, base: "observed-order", order };
          const change = place(move, anchor, after);
          const result = change?.order ?? order;

          assert.deepStrictEqual(
            result.filter((id) => id !== cell),
            order.filter((id) => id !== cell),
          );
          assert.strictEqual(result.filter((id) => id === cell).length, 1);
          if (cell === anchor) {
            assert.isUndefined(change);
          } else {
            assert.strictEqual(
              result.indexOf(cell) - result.indexOf(anchor),
              after ? 1 : -1,
            );
          }
          assert.isUndefined(place({ ...move, order: result }, anchor, after));
        }
      }
    }
  }
});
