/** A result's text holds a number, and any other number can take its form. */
import * as Vitest from "@effect/vitest";
import * as Quantity from "../src/Quantity.ts";

Vitest.it.each([
  ["$1,004,515", 1_004_515, 1, 1_000_000, "$1,000,000"],
  ["$996", 996, 1, 1_000_000, "$1,000,000"],
  ["1004515", 1_004_515, 1, 1_000_000, "1000000"],
  ["12.5%", 12.5, 0.1, 7, "7.0%"],
  ["-3.25 °C", -3.25, 0.01, 4.5, "4.50 °C"],
  ["-$5,000", -5000, 1, 12, "$12"],
  ["$5,000", 5000, 1, -1200, "-$1,200"],
  ["€ -5", -5, 1, -7, "€ -7"],
  ["1.2M users", 1_200_000, 100_000, 3_500_000, "3.5M users"],
  ["$250k", 250_000, 1000, 1_000_000, "$1,000k"],
  ["1.5e-07", 1.5e-7, 1e-8, 2.5e-7, "2.5e-7"],
  ["0", 0, 1, -0.2, "0"],
  ["about 30 years", 30, 1, 12, "about 12 years"],
  ["300.0 K", 300, 0.1, 350, "350.0 K"],
  ["3.00 T", 3, 0.01, 5, "5.00 T"],
  ["(20.0)", -20, 0.1, 3, "3.0"],
  ["(1,204)", -1204, 1, -999_999, "(999,999)"],
  ["Area (20.0)", 20, 0.1, 3, "Area (3.0)"],
  ["1 004 515 kr", 1_004_515, 1, 10_000, "10 000 kr"],
])("reads %s", (text, value, unit, other, written) => {
  const read = Quantity.read(text);

  Vitest.expect(read?.value).toBeCloseTo(value, 9);
  Vitest.expect(read?.unit).toBeCloseTo(unit, 9);
  Vitest.expect(read && Quantity.write(read, other)).toBe(written);
});

Vitest.it.each(["never", "", "2026-12-26", "3 of 10", "v2", "12:30", "1/2", "1.2.3"])(
  "finds no single number in %j",
  (text) => {
    Vitest.expect(Quantity.read(text)).toBeUndefined();
  },
);

Vitest.it.each([
  ["1,000,000", 1_000_000],
  ["$1m", 1_000_000],
  ["1.5 M", 1_500_000],
  ["250k", 250_000],
  ["2b", 2e9],
  [" 12 % ", 12],
  ["-4", -4],
  [".5", 0.5],
  ["1e6", 1_000_000],
  ["much", undefined],
])("takes %j for a number", (text, value) => {
  Vitest.expect(Quantity.typed(text)).toBe(value);
});

Vitest.it.each([
  // What is typed bare is in the unit on screen.
  ["350", "300.0 K", 350],
  ["350 K", "300.0 K", 350],
  ["350K", "300.0 K", 350],
  ["1k", "300.0 K", 1000],
  ["5", "3.00 T", 5],
  ["2.5", "$1.2M", 2_500_000],
  ["2.5m", "$1.2M", 2_500_000],
  ["900k", "$1.2M", 900_000],
  ["$900,000k", "$1.2M", 900_000_000],
  ["1m", "$1,004,515", 1_000_000],
  ["300", "$250k", 300_000],
  ["7", "12.5%", 7],
  ["7 %", "12.5%", 7],
  ["5 m", "3 m", 5],
  ["-20", "(12.0)", -20],
  ["(20)", "(12.0)", -20],
  ["1e6", "$5", 1_000_000],
])("takes %j over %j for %d", (text, shown, value) => {
  Vitest.expect(Quantity.typed(text, Quantity.read(shown))).toBe(value);
});
