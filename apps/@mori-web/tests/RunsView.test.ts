import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as View from "@mori/view/View";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import * as Sent from "../src/views/notebook/Sent.ts";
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

const props = { host: "py", notebook: "n1", selected: null };

it.effect(
  "explains each outdated result by the change that started it and the cells between",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(RunsView, props);

      scene
        .loaded(
          "notebook",
          forecast(["outdated", "outdated", "current"], "a", "growth = 0.09"),
        )
        .expect(Locator.text("Cell growth changed since it ran"))
        .toHaveCount(2)
        .expect(Locator.inside(Locator.attr("class", "stale-via"), Locator.tag("code")))
        .toHaveText("growth");
    }),
);

it.effect("lists the cells a manual cell holds apart, with no Run button", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(RunsView, props);
    const notebook = forecast(
      ["outdated", "outdated", "outdated"],
      "a",
      "growth = 0.09",
    );
    const [growth, held, summary] = notebook.cells;

    scene
      .loaded("notebook", {
        ...notebook,
        cells: [
          growth,
          { ...held, manual: true },
          { ...summary, waitsFor: "forecast" },
        ],
      })
      .expect(
        Locator.inside(
          HtmlLocator.role("region", { name: "Needs a run" }),
          Locator.text("Keeps its last result until you run forecast", {
            exact: false,
          }),
        ),
      )
      .toExist()
      .expect(HtmlLocator.role("button", { name: "Run summary" }))
      .toBeAbsent()
      .click(HtmlLocator.role("button", { name: "Run growth" }));

    scene.sent(
      Sent.Sent,
      Sent.SentMessage.AskedRun({
        target: { host: "py", notebook: "n1" },
        label: "growth",
        cells: [{ id: "growth", etag: "etag-growth = 0.09" }],
      }),
    );
  }),
);

it.effect("shows stale cells without run controls on a read-only document", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(RunsView, props);
    scene
      .loaded("notebook", {
        ...forecast(["unexecuted", "unexecuted", "unexecuted"]),
        operations: [],
      })
      .expect(Locator.text("Never ran", { exact: false }))
      .toExist()
      .expect(HtmlLocator.role("button", { name: /^Run / }))
      .toBeAbsent();
  }),
);

it.effect("clears the selection when the selected lane is pressed again", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(RunsView, {
      host: "compose",
      notebook: "n1",
      selected: "tier",
    });
    scene
      .loaded("notebook", tier("current", "running"))
      .click(lane("JavaScript", "tier", "running"))
      .emitted(View.Events.Selected({ cell: null }));
  }),
);

it.effect("offers no Run button until the snapshot's results arrive", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(RunsView, props);

    scene
      .loaded("notebook", {
        ...forecast(["unexecuted", "unexecuted", "unexecuted"]),
        phase: "snapshot",
      })
      .expect(Locator.text("Never ran", { exact: false }))
      .toExist()
      .expect(HtmlLocator.role("button", { name: "Run growth" }))
      .toBeAbsent()
      .expectNone();
  }),
);

it.effect("says so in one line when every result is current", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(RunsView, props);

    scene
      .loaded("notebook", forecast(["current", "current", "current"]))
      .expect(Locator.text("Every result describes the document as it is now."))
      .toExist()
      .expect(Locator.attr("class", "stale-group"))
      .toBeAbsent();
  }),
);
