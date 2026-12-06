import { describe, expect, it } from "@effect/vitest";
import * as Chart from "../src/Chart.ts";

/** The relative luminance of a `#rrggbb` color. */
function luminance(hex: string) {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel * 255 <= 10.31
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2's contrast ratio between two `#rrggbb` colors. */
function contrast(a: string, b: string) {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

describe("chart theme", () => {
  for (const [name, theme] of [
    ["light", Chart.light],
    ["dark", Chart.dark],
  ] as const) {
    it(`keeps ${name} text readable on its paper`, () => {
      for (const role of ["ink", "text", "muted"] as const) {
        expect(contrast(theme[role], theme.paper)).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`keeps ${name} gridlines quieter than the axis, and the axis quieter than the data`, () => {
      const grid = contrast(theme.grid, theme.paper);
      const axis = contrast(theme.axis, theme.paper);
      expect(grid).toBeGreaterThan(1.1);
      expect(axis).toBeGreaterThan(grid);
      for (const color of theme.series) {
        expect(contrast(color, theme.paper)).toBeGreaterThanOrEqual(3);
        expect(contrast(color, theme.paper)).toBeGreaterThan(axis);
      }
    });
  }

  it("draws a raster's light series colors at 3:1 on the dark paper too", () => {
    for (const color of Chart.light.series) {
      expect(contrast(color, Chart.dark.paper)).toBeGreaterThanOrEqual(3);
    }
  });

  it("gives every light color one dark value", () => {
    const light = Object.values(Chart.light).flat();
    expect(new Set(light).size).toBe(light.length);
    expect(Chart.dark.series).toHaveLength(Chart.light.series.length);
    for (const color of light) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
      expect(Chart.stylesheet).toContain(`[fill="${color}"]`);
    }
  });
});
