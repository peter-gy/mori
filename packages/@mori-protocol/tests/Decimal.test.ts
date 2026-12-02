import { describe, expect, it } from "vite-plus/test";
import * as Decimal from "../src/Decimal.ts";

describe("decimal text", () => {
  it("reads signs, fractions, and exponents exactly", () => {
    expect(Decimal.parse("-12.50")).toEqual({ coefficient: -1250n, exponent: -2n });
    expect(Decimal.parse(" .5e3 ")).toEqual({ coefficient: 5n, exponent: 2n });
    expect(Decimal.parse("1e400000")).toEqual({ coefficient: 1n, exponent: 400_000n });
  });

  it("refuses text that is not a finite decimal", () => {
    expect(Decimal.parse("Infinity")).toBeUndefined();
    expect(Decimal.parse("1.2.3")).toBeUndefined();
    expect(Decimal.parse("")).toBeUndefined();
  });
});
