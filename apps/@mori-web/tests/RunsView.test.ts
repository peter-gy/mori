import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import * as View from "@mori/view/View";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { RunsView } from "../src/views/runs/RunsView.ts";
import { forecast, tier } from "./notebooks.ts";

const lane = (engine: string, label: string, status: string) =>
  Locator.inside(
    HtmlLocator.role("list", { name: engine }),
    HtmlLocator.role("button", { name: `${label} ${status}` }),
  );

it.effect("draws each reported engine segment as a lane that settles on its own", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(RunsView, {
      host: "compose",
      notebook: "n1",
      selected: null,
    });

    scene
      .loaded("notebook", tier("running", "queued"))
      .expect(lane("DuckDB", "threshold", "running"))
      .toExist()
      .expect(lane("JavaScript", "tier", "queued"))
      .toExist()
      .loaded("notebook", tier("current", "running"))
      .expect(lane("JavaScript", "tier", "running"))
      .toExist()
      .loaded("notebook", tier())
      .expect(
        Locator.inside(
          HtmlLocator.role("list", { name: "JavaScript received" }),
          Locator.text("3 B JSON, loaded in 2 ms"),
        ),
      )
      .toExist()
      .click(
        Locator.inside(
          HtmlLocator.role("list", { name: "JavaScript" }),
          HtmlLocator.role("button", { name: /^tier/ }),
        ),
      )
      .emitted(View.Events.Selected({ cell: "tier" }));
  }),
);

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

it.effect("says when later runs replaced the results of an earlier run", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(RunsView, {
      host: "py",
      notebook: "n1",
      selected: null,
    });
    scene
      .loaded("notebook", {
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
      })
      .expect(Locator.text("1 result · 4 ms"))
      .toExist()
      .expect(
        Locator.text(
          "Later runs replaced the results of 2 cells this run was asked to run. Each cell keeps only its latest result.",
        ),
      )
      .toExist()
      .expect(Locator.text("Later runs replaced the results of 0", { exact: false }))
      .toBeAbsent();
  }),
);
