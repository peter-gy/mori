/** JSON and numbers as people read them. */
import { expect, it } from "vite-plus/test";
import { formatNumber, renderTable } from "../src/Html.ts";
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
  const html = renderTable([
    { id: 0, seen: 0.00001 },
    { id: 12, seen: 1234.56 },
  ]);

  expect(html).toContain(">0.00001<");
  expect(html).toContain(">1,234.6<");
});

it("never reads a number as 0 that is not", () => {
  for (let exponent = -320; exponent < 5; exponent++) {
    for (const digit of [1, 4.9, 9.99, -5]) {
      const value = Number(`${digit}e${exponent}`);
      const shown = Number(formatNumber(value).replaceAll(",", ""));

      expect(Math.sign(shown)).toBe(Math.sign(value));
      if (Math.abs(value) > 1e-300) {
        expect(Math.abs(shown / value - 1)).toBeLessThan(0.01);
      }
    }
  }
});
