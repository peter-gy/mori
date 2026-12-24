/** The axes of charts, over values close together, far apart, and beyond 2^53. */
import { describe, expect, it } from "vite-plus/test";
import * as Charts from "../src/internal/charts.ts";
import * as Render from "../src/internal/render.ts";

/** The labels of a line chart's y axis, then those of its x axis. */
const labels = (rows: ReadonlyArray<{ readonly x: unknown; readonly y: number }>) => {
  const drawn = Render.markup(Charts.line(rows, { x: "x", y: "y" }));
  const read = (anchor: string) =>
    [...drawn.matchAll(new RegExp(`text-anchor="${anchor}"[^>]*>([^<]*)<`, "g"))].map(
      (match) => match[1],
    );

  return { y: read("end"), x: read("middle") };
};
const between = (low: number, high: number) =>
  labels([
    { x: 1, y: low },
    { x: 2, y: high },
  ]).y;

/** The x labels of a line from one number or date to another. */
const over = (low: string | number, high: string | number) =>
  labels(
    [low, high].map((at) => ({ x: typeof at === "number" ? at : new Date(at), y: 1 })),
  ).x;

describe("a chart's axes", () => {
  it("label every tick apart, for any range", () => {
    const wrong: Array<unknown> = [];

    for (const start of [0, 1, -3, 100, 9999, 100_000, 1.7e12, 1.7e18, 1e300]) {
      for (const span of [0, 1e-9, 0.04, 1, 7, 200, 1e6, 1e18]) {
        const shown = between(start, start + span);

        if (
          shown.length < 2 ||
          shown.length > 12 ||
          new Set(shown).size !== shown.length
        ) {
          wrong.push([start, span, shown]);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(between(100.01, 100.05)).toEqual([
      "100.01",
      "100.02",
      "100.03",
      "100.04",
      "100.05",
    ]);
    expect(between(0, 40_000)).toEqual(["0", "10K", "20K", "30K", "40K"]);
  });

  it("reads years and dates as such", () => {
    expect(over(2022, 2024)).toEqual(["2022", "2022.5", "2023", "2023.5", "2024"]);
    expect(over("2024-01-01", "2024-06-15")).toEqual([
      "2024-01-01",
      "2024-02-01",
      "2024-03-01",
      "2024-04-01",
      "2024-05-01",
      "2024-06-01",
    ]);
    expect(over("2024-01-01T22:00Z", "2024-01-02T03:00Z")).toEqual([
      "2024-01-01 22:00",
      "23:00",
      "2024-01-02 00:00",
      "01:00",
      "02:00",
      "03:00",
    ]);
    expect(over("1990-05-01", "2024-01-01")).toEqual([
      "2000-01-01",
      "2010-01-01",
      "2020-01-01",
    ]);
    expect(over("2024-01-01", "2024-01-01")).toEqual(["2024-01-01"]);
  });

  it("names the bars of dates", () => {
    const drawn = Render.markup(
      Charts.bar([{ day: new Date("2024-01-05"), n: 1 }], { x: "day", y: "n" }),
    );

    expect(drawn).toContain(">2024-01-05<");
  });
});
