import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { Router } from "effect/ui";
import type * as Snapshot from "@mori/view/Snapshot";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { runs } from "../src/views/registry.ts";
import { busy, following } from "./live.ts";
import { forecast, tier } from "./notebooks.ts";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const lane = (engine: string, label: string, status: string) =>
  Locator.inside(
    HtmlLocator.role("list", { name: engine }),
    button(`${label} ${status}`),
  );
const selected = Effect.map(Router.Router, (router) =>
  new URL(router.location().url, "http://mori.test").searchParams.get("cell"),
);

const engines = following(runs, tier("running", "queued"));
it.layer(engines.layer, { buildPerTest: true })("A run in several engines", (it) => {
  it.effect("draws each reported segment as a lane that settles on its own", () =>
    Effect.gen(function* () {
      const { play, show } = yield* engines.open;
      yield* play.expect(lane("DuckDB", "threshold", "running")).toExist();
      yield* play.expect(lane("JavaScript", "tier", "queued")).toExist();
      yield* show(tier("current", "running"));
      yield* play.expect(lane("JavaScript", "tier", "running")).toExist();
      yield* show(tier());
      yield* play
        .expect(
          Locator.inside(
            HtmlLocator.role("list", { name: "JavaScript received" }),
            Locator.text("3 B JSON, loaded in 2 ms"),
          ),
        )
        .toExist();
      yield* play.click(lane("JavaScript", "tier", "4 ms"));
      assert.strictEqual(yield* selected, "tier");
      yield* play.click(lane("JavaScript", "tier", "4 ms"));
      assert.strictEqual(yield* selected, null);
    }),
  );
});

/** A completed run of `cells` whose executions are named after it. */
const run = (id: string, cells: ReadonlyArray<string>, at: number) => ({
  id,
  origin: "cells" as const,
  cells,
  status: "completed" as const,
  outcome: "succeeded" as const,
  message: null,
  createdAt: at,
  startedAt: at,
  completedAt: at + 4,
  executions: cells.map((cell) => `${id}-${cell}`),
  segments: [],
  requests: [],
});
/** A completed execution of `cell` in the run its id starts with. */
const execution = (id: string, cell: string, at: number) => ({
  id,
  cell,
  run: id.split("-")[0] ?? null,
  engine: null,
  reads: [],
  status: "completed" as const,
  outcome: "succeeded" as const,
  createdAt: at,
  startedAt: at,
  completedAt: at + 4,
});
const twice: Snapshot.Snapshot = {
  ...forecast(["current", "current", "current"]),
  // r2 ran growth and forecast again, so the host retired r1's results for them.
  runs: [
    run("r2", ["growth", "forecast"], 2000),
    run("r1", ["growth", "forecast", "summary"], 1000),
  ],
  executions: [
    execution("r2-growth", "growth", 2000),
    execution("r2-forecast", "forecast", 2000),
    execution("r1-summary", "summary", 1000),
  ],
};
const history = following(runs, twice);
it.layer(history.layer, { buildPerTest: true })("A cell that ran twice", (it) => {
  it.effect(
    "opens the latest run, and an earlier one says what later runs replaced",
    () =>
      Effect.gen(function* () {
        const { play } = yield* history.open;
        const replaced = Locator.text(
          "Later runs replaced the results of 2 cells this run was asked to run. Each cell keeps only its latest result.",
        );
        const earlier = button(/^Ran growth and 2 more/);
        yield* play
          .expect(button(/^Ran growth and 1 more/))
          .toHaveAttribute("aria-expanded", "true");
        yield* play.expect(button("growth 4 ms")).toExist();
        yield* play.expect(Locator.text("1 result · 4 ms")).toExist();
        yield* play.expect(replaced).toBeAbsent();
        yield* play.expect(button("summary 4 ms")).toBeAbsent();

        yield* play.click(earlier);
        yield* play.expect(replaced).toExist();
        yield* play.expect(button("summary 4 ms")).toExist();
        yield* play.click(earlier);
        yield* play.expect(button("summary 4 ms")).toBeAbsent();
      }),
  );
});

const long = following(runs, busy(forecast(["current", "current", "current"]), 30, 1));
it.layer(long.layer, { buildPerTest: true })("A run of many cells", (it) => {
  it.effect("shows the first executions and the rest on request", () =>
    Effect.gen(function* () {
      const { play } = yield* long.open;
      yield* play.expect(button("c11 1 ms")).toExist();
      yield* play.expect(button("c12 1 ms")).toBeAbsent();
      yield* play.click(button("Show all 30 executions"));
      yield* play.expect(button("c29 1 ms")).toExist();
    }),
  );
});

const edited = following(
  runs,
  forecast(["outdated", "outdated", "current"], "a", "growth = 0.09"),
);
it.layer(edited.layer, { buildPerTest: true })("Outdated results", (it) => {
  it.effect("name the change that started it and the cells between", () =>
    Effect.gen(function* () {
      const { play } = yield* edited.open;
      yield* play
        .expect(Locator.text("Cell growth changed since it ran"))
        .toHaveCount(2);
      yield* play
        .expect(Locator.inside(Locator.attr("class", "stale-via"), Locator.tag("code")))
        .toHaveText("growth");
    }),
  );
});

const outdated = forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.09");
const manual = following(runs, {
  ...outdated,
  cells: outdated.cells.map((cell) =>
    cell.id === "forecast"
      ? { ...cell, manual: true }
      : cell.id === "summary"
        ? { ...cell, waitsFor: "forecast", stale: false }
        : cell,
  ),
});
it.layer(manual.layer, { buildPerTest: true })("A manual cell", (it) => {
  it.effect("lists the cells it holds apart, with no Run button", () =>
    Effect.gen(function* () {
      const { play } = yield* manual.open;
      yield* play
        .expect(
          Locator.inside(
            HtmlLocator.role("region", { name: "Needs a run" }),
            Locator.text("Keeps its last result until you run forecast", {
              exact: false,
            }),
          ),
        )
        .toExist();
      yield* play.expect(button("Run summary")).toBeAbsent();
      yield* play.click(button("Run growth"));
      assert.deepStrictEqual(manual.sent, ["run growth@etag-growth = 0.09"]);
    }),
  );
});

const never = forecast(["unexecuted", "unexecuted", "unexecuted"]);
const reading = following(runs, { ...never, operations: [] });
it.layer(reading.layer, { buildPerTest: true })("A read-only document", (it) => {
  it.effect("shows stale cells without run controls", () =>
    Effect.gen(function* () {
      const { play } = yield* reading.open;
      yield* play.expect(Locator.text("Never ran", { exact: false })).toExist();
      yield* play.expect(button("Run growth")).toBeAbsent();
    }),
  );
});

const arriving = following(runs, { ...never, phase: "snapshot" });
it.layer(arriving.layer, { buildPerTest: true })("A document that arrives", (it) => {
  it.effect("offers no Run button until its results are here", () =>
    Effect.gen(function* () {
      const { play, show } = yield* arriving.open;
      yield* play.expect(Locator.text("Never ran", { exact: false })).toExist();
      yield* play.expect(button("Run growth")).toBeAbsent();
      yield* show(never);
      yield* play.expect(button("Run growth")).toExist();
    }),
  );
});

const current = following(runs, forecast(["current", "current", "current"]));
it.layer(current.layer, { buildPerTest: true })("A current document", (it) => {
  it.effect("says so in one line", () =>
    Effect.gen(function* () {
      const { play } = yield* current.open;
      yield* play
        .expect(Locator.text("Every result describes the document as it is now."))
        .toExist();
      yield* play.expect(Locator.attr("class", "stale-group")).toBeAbsent();
    }),
  );
});

const cancelled = following(runs, forecast(["failed", "cancelled", "current"]));
it.layer(cancelled.layer, { buildPerTest: true })("An interrupted run", (it) => {
  it.effect("lists the cancelled cell among those that need a run", () =>
    Effect.gen(function* () {
      const { play } = yield* cancelled.open;
      const needs = HtmlLocator.role("region", { name: "Needs a run" });
      yield* play
        .expect(
          Locator.inside(needs, Locator.text("It was cancelled before it finished")),
        )
        .toExist();
      yield* play.click(button("Run forecast"));
      assert.strictEqual(cancelled.sent.length, 1);
      assert.match(cancelled.sent[0] ?? "", /^run forecast@/);
    }),
  );
});

const failing = following(runs, forecast(["failed", "failed", "skipped"]));
it.layer(failing.layer, { buildPerTest: true })("A document that failed", (it) => {
  it.effect("doesn't say that every result describes it", () =>
    Effect.gen(function* () {
      const { play, show } = yield* failing.open;
      yield* play
        .expect(
          Locator.text("No cell needs a run now, though 2 failed and 1 was skipped."),
        )
        .toExist();
      yield* show(forecast(["current", "running", "failed"]));
      yield* play
        .expect(
          Locator.text(
            "No cell needs a run now, though 1 is still running and 1 failed.",
          ),
        )
        .toExist();
    }),
  );
});
