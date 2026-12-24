/** JSON as people read it. */
import { expect, it } from "vite-plus/test";
import * as Json from "../src/Json.ts";

it("lays JSON out as JavaScript does when no number rounds", () => {
  const leaves = [null, true, 1.5, "a", '"{[,:]}\\', "é\n", [], {}, ""];
  const values = leaves.flatMap((a) => [
    a,
    [a],
    { k: a },
    ...leaves.flatMap((b) => [[a, b], { x: a, "y z": [b] }]),
  ]);

  for (const value of values) {
    const shown = JSON.stringify(value, null, 2);

    expect(Json.pretty(JSON.stringify(value))).toBe(shown);
    expect(Json.pretty(shown)).toBe(shown);
  }
  expect(() => Json.pretty("{")).toThrow(SyntaxError);
});

it("keeps the digits of a number and the order of keys", () => {
  expect(
    Json.pretty(String.raw`{"b":12345678901234567890,"1":1.10,"x":"\u00e9"}`),
  ).toBe('{\n  "b": 12345678901234567890,\n  "1": 1.10,\n  "x": "é"\n}');
});
