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
});
