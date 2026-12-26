/** A chart that is drawn again on an axis it had keeps every tick and place. */
import { expect, it } from "vite-plus/test";
import * as Plot from "../src/Plot.ts";

const chart = (mark: Plot.Data["mark"], top: number): Plot.Data => ({
  mark,
  x: [1, 2, 3],
  series: [{ name: "Pot", values: [12_336, null, top] }],
});

const place = ({ low, high, top, bottom }: Plot.Drawn["axis"], value: number) =>
  bottom - ((value - low) / (high - low)) * (bottom - top);

it.each(["line", "bar", "scatter"] as const)("holds the axis of a %s chart", (mark) => {
  const before = Plot.chart(chart(mark, 1_004_515));
  const held = Plot.chart(chart(mark, 678_248), before.axis.extent);

  expect(held.axis).toEqual(before.axis);
  expect(held.points[0]?.[2]?.y).toBeCloseTo(place(before.axis, 678_248), 6);
  expect(held.points[0]?.[1]).toBeNull();
});
