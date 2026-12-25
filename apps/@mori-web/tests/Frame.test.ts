/** The decisions behind the frame of a compact window: its tabs, its bars and its panes. */
import { readFile } from "node:fs/promises";
import * as Compact from "@mori/design/Compact";
import { describe, expect, it } from "@effect/vitest";
import { keyOf } from "../src/App.ts";
import { scrolled, start } from "../src/components/Bars.ts";
import type { Reading } from "../src/components/Bars.ts";
import { columns, place, toggle } from "../src/components/PaneDivider.ts";
import { arrange } from "../src/components/ViewBar.ts";

const ids = (views: ReadonlyArray<{ readonly id: string }>) =>
  views.map(({ id }) => id);

const sum = (shares: ReadonlyArray<number>) =>
  shares.reduce((total, share) => total + share, 0);

const read = (tops: ReadonlyArray<number>, height = 4000) =>
  tops.reduce<Reading>(
    (last, top) => scrolled(last, { top, height, visible: 800 }),
    start,
  ).away;

describe("the bar of views", () => {
  const views = ["notebook", "inputs", "results", "canvas", "graph", "runs"].map(
    (id) => ({ id }),
  );

  it("puts the views of the document's panes first and the rest under More", () => {
    const { more, tabs } = arrange(views, ["graph", "notebook", "graph"]);
    expect(ids(tabs)).toEqual(["graph", "notebook", "inputs", "results"]);
    expect(ids(more)).toEqual(["canvas", "runs"]);
  });

  it("needs no More when every view has a place", () => {
    const { more, tabs } = arrange(views.slice(0, 5), ["notebook"]);
    expect(tabs).toHaveLength(5);
    expect(more).toEqual([]);
  });

  it("leaves out a pane whose view the document doesn't offer", () => {
    expect(ids(arrange(views.slice(0, 2), ["database"]).tabs)).toEqual([
      "notebook",
      "inputs",
    ]);
  });
});

describe("the sliding bars", () => {
  it("go once a finger clearly scrolls down, and return when it turns", () => {
    expect(read([50, 70])).toBe(false);
    expect(read([50, 100, 140])).toBe(true);
    expect(read([50, 100, 140, 135])).toBe(true);
    expect(read([50, 100, 140, 120])).toBe(false);
  });

  it("stay at both ends of a view and in one that hardly scrolls", () => {
    expect(read([200, 400, 3200])).toBe(false);
    expect(read([200, 400, 3400])).toBe(false);
    expect(read([200, 400, 0, -20])).toBe(false);
    expect(read([10, 40, 80], 880)).toBe(false);
  });
});

describe("the line between panes", () => {
  it("moves only the panes beside it and keeps them readable", () => {
    const shares = [0.3, 0.3, 0.4];
    for (const share of [-1, 0, 0.1, 0.17, 0.25, 0.44, 0.6, 2]) {
      const next = place(shares, 0, share, 1200);
      expect(next[2]).toBe(0.4);
      expect(sum(next)).toBeCloseTo(1);
      for (const pane of next) {
        expect(pane === 0 || pane >= 0.2 - 1e-9).toBe(true);
      }
    }
  });

  it("folds a pane that is pushed aside and brings it back", () => {
    const folded = place([0.5, 0.5], 0, 0.95, 820);
    expect(folded).toEqual([1, 0]);
    expect(toggle(folded, 0)[1]).toBeCloseTo(1 / 3);
    expect(toggle([0.6, 0.4], 0)).toEqual([1, 0]);
    expect(toggle([0, 1], 0)).toEqual([0.5, 0.5]);
  });

  it("gives every line a column without width", () => {
    expect(columns([0.25, 0.75])).toBe("minmax(0, 0.2500fr) 0px minmax(0, 0.7500fr)");
  });
});

it("finds the launch key in a pasted link, or in the end of one", () => {
  expect(keyOf("http://127.0.0.1:2718/#key=abc-1_2")).toBe("abc-1_2");
  expect(keyOf("  https://mori.example/?panes=graph#key=abc&x=1\n")).toBe("abc");
  expect(keyOf("key=abc")).toBe("abc");
  expect(keyOf("https://mori.example/")).toBeNull();
});

it("turns popups into sheets in the windows that show one view", async () => {
  const styles = await readFile(
    new URL("../../../packages/@mori-design/src/style.css", import.meta.url),
    "utf8",
  );
  expect(styles).toContain(`@media ${Compact.compact} {\n  .md-positioner`);
  const app = await readFile(new URL("../src/app.css", import.meta.url), "utf8");
  expect(app).toContain(`@media ${Compact.compact} {`);
});
