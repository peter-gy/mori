/** Which cells need a run, from facts about the whole notebook. */
import { describe, expect, it } from "vite-plus/test";
import type * as Freshness from "../src/Freshness.ts";
import * as Stale from "../src/Stale.ts";

const ended = (outcome: Freshness.Outcome): Freshness.Freshness => ({
  status: "current",
  executionId: "e",
  outcome,
});
const outdated: Freshness.Freshness = {
  status: "outdated",
  reason: "edited",
  detail: "its code changed",
  executionId: "e",
  outcome: "succeeded",
};
const cell = (id: string, fields: Partial<Stale.Cell> = {}): Stale.Cell => ({
  id,
  parents: [],
  disabled: false,
  manual: false,
  freshness: ended("succeeded"),
  residency: "live",
  started: true,
  skipped: null,
  blocked: false,
  ...fields,
});
const failed = (id: string, fields: Partial<Stale.Cell> = {}) =>
  cell(id, { freshness: ended("failed"), ...fields });
const skipped = (id: string, reason: string, ...parents: ReadonlyArray<string>) =>
  cell(id, { freshness: ended("skipped"), started: false, skipped: reason, parents });
const stale = (...cells: ReadonlyArray<Stale.Cell>) => Stale.read(cells).stale;

describe("a cell that failed", () => {
  it("is left alone while its own code is what fails", () => {
    expect(stale(failed("a"), skipped("b", "upstream-failed", "a"))).toEqual([]);
  });

  it("runs once the cell that broke it lets go of its name", () => {
    expect(
      stale(
        failed("a", { started: false, blocked: true }),
        skipped("b", "upstream-failed", "a"),
      ),
    ).toEqual([]);
    expect(
      stale(
        failed("a", { started: false }),
        skipped("b", "upstream-failed", "a"),
        skipped("c", "upstream-failed", "b"),
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("runs below a cell that fails once the error it shows no longer applies", () => {
    const reader = failed("b", { started: false, parents: ["a"] });

    expect(stale(failed("a"), reader)).toEqual(["b"]);
    expect(stale(failed("a"), { ...reader, blocked: true })).toEqual([]);
    expect(stale(failed("a"), skipped("b", "upstream-failed", "a"))).toEqual([]);
  });

  it("runs with a cell above it that needs a run", () => {
    expect(
      stale(
        cell("later", { freshness: { status: "unexecuted" } }),
        failed("a", { parents: ["later"] }),
        skipped("b", "upstream-failed", "a"),
      ),
    ).toEqual(["later", "a", "b"]);
  });

  it("is left alone while the host has not analyzed the document", () => {
    expect(stale(failed("a", { started: false, parents: null }))).toEqual([]);
  });
});

describe("a cell that was skipped", () => {
  it("runs with a cell above it that was mended, however far", () => {
    expect(
      stale(
        cell("a", { freshness: outdated }),
        skipped("b", "upstream-failed", "a"),
        skipped("c", "upstream-failed", "b"),
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("runs once it and every cell above it are enabled", () => {
    const below = skipped("b", "disabled", "a");

    expect(stale({ ...skipped("a", "disabled"), disabled: true }, below)).toEqual([]);
    expect(stale(skipped("a", "disabled"), below)).toEqual(["a", "b"]);
  });

  it("is left alone with its result below a disabled cell, even when it is outdated", () => {
    expect(
      stale(
        cell("a", { disabled: true, freshness: outdated }),
        cell("b", { parents: ["a"], freshness: outdated }),
        cell("c", { parents: ["b"], freshness: { status: "unexecuted" } }),
      ),
    ).toEqual([]);
  });

  it("is left alone while another cell above it still fails", () => {
    expect(
      stale(
        cell("mended", { freshness: outdated }),
        failed("broken"),
        skipped("reader", "upstream-failed", "mended", "broken"),
      ),
    ).toEqual(["mended"]);
  });

  it("runs for a reason a client does not know only with a cell above it", () => {
    const below = skipped("b", "upstream-stopped", "a");

    expect(stale(cell("a"), below)).toEqual([]);
    expect(stale(cell("a", { freshness: outdated }), below)).toEqual(["a", "b"]);
  });

  it("is left alone below a disabled cell of a cycle, in any order", () => {
    const cells = [
      cell("a", { parents: ["b"], disabled: true }),
      cell("b", { parents: ["a"], freshness: outdated }),
    ];

    expect(stale(...cells)).toEqual([]);
    expect(stale(...cells.toReversed())).toEqual([]);
  });
});

describe("a manual cell", () => {
  const post = cell("post", { manual: true, freshness: outdated });

  it("holds the cells below it until somebody runs it", () => {
    const cells = [
      cell("free", { freshness: outdated }),
      post,
      cell("after", { parents: ["post"], freshness: outdated }),
      skipped("later", "manual", "after"),
    ];

    expect(Stale.read(cells).stale).toEqual(["free"]);
    expect(Object.fromEntries(Stale.read(cells).held)).toEqual({
      after: "post",
      later: "post",
    });
    expect(
      stale(cell("post", { manual: true }), skipped("after", "manual", "post")),
    ).toEqual(["after"]);
  });

  it("keeps a cell out of a run while its place in the graph is not known", () => {
    const unknown = cell("after", { parents: null, freshness: outdated });

    expect(stale(post, unknown)).toEqual([]);
    expect(stale(unknown)).toEqual(["after"]);
  });

  it("holds every cell of a cycle below it, in any order", () => {
    const cells = [
      post,
      cell("a", { parents: ["b"], freshness: outdated }),
      cell("b", { parents: ["a", "post"], freshness: outdated }),
      cell("free", { freshness: outdated }),
    ];

    for (const order of [cells, cells.toReversed()]) {
      expect(Object.fromEntries(Stale.read(order).held)).toEqual({
        a: "post",
        b: "post",
      });
      expect(Stale.read(order).stale).toEqual(["free"]);
    }
  });
});
