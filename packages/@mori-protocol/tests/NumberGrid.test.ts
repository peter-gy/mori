import { describe, expect, it } from "vite-plus/test";
import * as Grid from "../src/NumberGrid.ts";

describe("decimal control steps", () => {
  it("stops on the last reachable decimal before an off-grid bound", () => {
    expect(Grid.advance(0.2, 0.1, 1, -0.1, 0.35)).toBe(0.3);
    expect(Grid.advance(0.3, 0.1, 1, -0.1, 0.35)).toBe(0.3);
    expect(Grid.advance(0.3, 0.1, -20, -0.1, 0.35)).toBe(-0.1);
  });

  it("preserves significant digits when a control starts in scientific notation", () => {
    expect(Grid.advance(1.25e-15, 0.1, -1)).toBe(Number("-0.09999999999999875"));
    expect(Grid.advance(0.00498, 1e-5, 4, 0.004, 0.006)).toBe(0.00502);
    expect(Grid.advance(0, 1e-300, 2)).toBe(2e-300);
  });

  it("reaches both ends of a grid whose points no JSON number holds", () => {
    const third = 10 / 3;

    expect(Grid.contains(10, 0, third)).toBe(true);
    expect(Grid.advance(2 * third, third, 1, 0, 10)).toBe(10);
    expect(Grid.advance(10, third, -1, 0, 10)).toBe(2 * third);
    expect(Grid.advance(1 / 3, 1, 10, 1 / 3, 100)).toBe(10.333333333333334);
  });

  it("moves along every grid to values the control accepts, and back", () => {
    const numbers = [0, 0.1, 1 / 3, -2.5, 1e-7, 1e6];
    const steps = [0.1, 1 / 3, 0.0025, 1, 1e-9, 7e5];
    const broken: Array<ReadonlyArray<number>> = [];

    for (const min of numbers) {
      for (const step of steps) {
        const max = Grid.advance(min, step, 7, min);

        for (let from = 0; from <= 7; from++) {
          const value = Grid.advance(min, step, from, min, max);
          const next = Grid.advance(value, step, 1, min, max);
          const holds =
            Grid.contains(value, min, step) &&
            value <= max &&
            (from < 7
              ? next > value && Grid.advance(next, step, -1, min, max) === value
              : next === value && value === max);

          if (!holds) {
            broken.push([min, step, from, value, next]);
          }
        }
        if (Grid.contains(min + step / 2, min, step)) {
          broken.push([min, step]);
        }
      }
    }
    expect(broken).toEqual([]);
  });

  it("stops at the largest numbers", () => {
    expect(Grid.advance(0, 1e308, 5)).toBe(1e308);
    expect(Grid.advance(0, 1e308, -5)).toBe(-1e308);
  });
});
