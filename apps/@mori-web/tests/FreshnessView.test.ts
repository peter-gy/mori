import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as Notebook from "@mori/view/Notebook";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { FreshnessView } from "../src/views/freshness/FreshnessView.ts";
import { forecast } from "./notebooks.ts";

const props = { host: "py", notebook: "n1", selected: null };

describe("FreshnessView", () => {
  it.effect(
    "explains each outdated result by the change that started it and the cells between",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FreshnessView, props);

        s.loaded(
          "notebook",
          forecast(["outdated", "outdated", "current"], "a", "growth = 0.09"),
        )
          .expect(Locator.text("Cell growth changed since it ran"))
          .toHaveCount(2)
          .expect(
            Locator.inside(Locator.attr("class", "fresh-via"), Locator.tag("code")),
          )
          .toHaveText("growth");
      }),
  );

  it.effect("leaves a cell a manual cell holds out of Run stale and says why", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FreshnessView, props);
      const notebook = forecast(
        ["outdated", "outdated", "outdated"],
        "a",
        "growth = 0.09",
      );
      const [growth, held, summary] = notebook.cells;

      s.loaded("notebook", {
        ...notebook,
        cells: [
          growth,
          { ...held, manual: true },
          { ...summary, waitsFor: "forecast" },
        ],
      })
        .expect(Locator.text("Waits for a cell you run"))
        .toHaveCount(1)
        .click(HtmlLocator.role("button", { name: "Run 1 stale" }));

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target: { host: "py", notebook: "n1" },
        cells: [{ id: "growth", etag: "etag-growth = 0.09" }],
      });
      s.resolve(Notebook.Run, "run-2");
    }),
  );

  it.effect("runs every stale cell in one run", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FreshnessView, props);

      s.loaded("notebook", forecast(["current", "outdated", "unexecuted"])).click(
        HtmlLocator.role("button", { name: "Run 2 stale" }),
      );

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        target: { host: "py", notebook: "n1" },
        cells: [
          {
            id: "forecast",
            etag: "etag-forecast = [growth * month for month in range(12)]",
          },
          { id: "summary", etag: "etag-summary = max(forecast)" },
        ],
      });
      s.resolve(Notebook.Run, "run-2");
    }),
  );

  it.effect(
    "waits for the snapshot's results before it offers to run stale cells",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(FreshnessView, props);

        s.loaded("notebook", {
          ...forecast(["unexecuted", "unexecuted", "unexecuted"]),
          phase: "snapshot",
        })
          .expect(HtmlLocator.role("button", { name: "Run 3 stale" }))
          .toBeDisabled()
          .expectNone();
      }),
  );

  it.effect("says so when every result is current", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FreshnessView, props);

      s.loaded("notebook", forecast(["current", "current", "current"]))
        .expect(Locator.text("Every result describes the document as it is now."))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Everything is current" }))
        .toBeDisabled();
    }),
  );
});
