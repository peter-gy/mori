import { describe, expect, it } from "@effect/vitest";
import { Result } from "effect";
import * as Reader from "../src/Reader.ts";
import * as Values from "../src/internal/values.ts";

const declare = (value: unknown) => Values.declare("rows", value, 3, Reader.isName);

/** The type of an import, with the fields of the structs it is made of. */
const typeOf = (value: unknown) => {
  const { code } = Result.getOrThrow(declare(value));

  // Only the import itself can be read by other cells.
  expect(Reader.read(code).defs).toEqual(["rows"]);

  return [
    /mori_load\[(.+)\]\(3, "rows"\)/.exec(code)?.[1],
    ...[...code.matchAll(/^(?:struct (\w+)| {4}var (.+))/gm)].map(
      ([, struct, field]) => struct ?? field,
    ),
  ];
};

describe("the type of an import that names none", () => {
  it("holds every value of the import", () => {
    expect(typeOf(42)).toEqual(["Float64"]);
    expect(typeOf([true, null])).toEqual(["List[Optional[Bool]]"]);
    expect(typeOf([[], ["a"]])).toEqual(["List[List[String]]"]);
    expect(typeOf([])).toEqual(["List[Float64]"]);
    expect(typeOf(null)).toEqual(["Optional[Float64]"]);
    expect(typeOf({})).toEqual(["Dict[String, Float64]"]);
    expect(typeOf([{ a: 1, b: null }, { a: 2 }])).toEqual([
      "List[_rows_row]",
      "_rows_row",
      "a: Float64",
      "b: Optional[Float64]",
    ]);
    expect(typeOf([{ at: { x: 1 } }, { at: { x: null, y: "b" } }])).toEqual([
      "List[_rows_row]",
      "_rows_at_row",
      "x: Optional[Float64]",
      "y: Optional[String]",
      "_rows_row",
      "at: _rows_at_row",
    ]);
  });

  it("has a field for each key, whatever its name", () => {
    expect(
      typeOf({ "unit price": 1, unit_price: 2, var: 3, copy: 4, "2x": 5, "": 6 }),
    ).toEqual([
      "_rows_row",
      "_rows_row",
      "unit_price: Float64",
      "unit_price2: Float64",
      "var_: Float64",
      "copy_: Float64",
      "x2x: Float64",
      "x: Float64",
    ]);
  });

  it("is refused when the value does not decide it", () => {
    for (const [value, reason] of [
      [[1, "two"], "mixes values of different kinds"],
      [[{ a: 1 }, { a: [1] }], "a: It mixes values"],
    ] as const) {
      const refused = declare(value);

      expect(Result.isFailure(refused) && refused.failure).toContain(reason);
    }
  });
});

it("encodes a value that outgrows its buffer at any byte", () => {
  for (let length = 1000; length < 1030; length++) {
    const bytes = Values.encode(["x".repeat(length), 1.5, "é", null]);

    // A list of four, a text, a number, a text of two bytes, and null.
    expect(bytes.byteLength).toBe(5 + (5 + length) + 9 + (5 + 2) + 1);
    expect(bytes.at(-1)).toBe("0".charCodeAt(0));
  }
});
