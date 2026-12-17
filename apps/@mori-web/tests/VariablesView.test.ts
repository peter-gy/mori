import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as View from "@mori/view/View";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { VariablesView } from "../src/views/variables/VariablesView.ts";
import { forecast, tier } from "./notebooks.ts";

const selected = HtmlLocator.role("region", { name: "Selected cell" });

it.effect("names the transfer a segment reported for a read across engines", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(VariablesView, {
      host: "compose",
      notebook: "n1",
      selected: "tier",
    });
    const snapshot = tier();

    scene
      .loaded("notebook", snapshot)
      .expect(HtmlLocator.role("list", { name: "Recorded inputs" }))
      .toExist()
      .expect(
        Locator.inside(selected, Locator.text("Transfer · 3 B JSON, loaded in 2 ms")),
      )
      .toExist()
      .click(
        Locator.inside(selected, HtmlLocator.role("button", { name: "threshold" })),
      )
      .emitted(View.Events.Selected({ cell: "threshold" }))
      // Without the segment, the read keeps its revision and names no transfer.
      .loaded("notebook", {
        ...snapshot,
        runs: snapshot.runs.map((run) => ({ ...run, segments: [] })),
      })
      .expect(Locator.inside(selected, Locator.text("update 3")))
      .toExist()
      .expect(Locator.text("Transfer", { exact: false }))
      .toBeAbsent();
  }),
);

it.effect("shows what the selected cell defines, reads and why it is outdated", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(VariablesView, {
      host: "py",
      notebook: "n1",
      selected: "forecast",
    });

    scene
      .loaded(
        "notebook",
        forecast(["outdated", "outdated", "current"], "a", "growth = 0.09"),
      )
      .expect(Locator.inside(selected, Locator.text("growth", { exact: true })))
      .toExist()
      .expect(
        Locator.inside(
          selected,
          Locator.text("Cell growth changed since it ran, via growth"),
        ),
      )
      .toExist();
  }),
);

it.effect("asks for a selection in one line without one", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(VariablesView, {
      host: "py",
      notebook: "n1",
      selected: null,
    });

    scene
      .loaded("notebook", forecast(["current", "current", "current"]))
      .expect(
        Locator.inside(selected, Locator.text("Select a cell to see what it read.")),
      )
      .toExist();
  }),
);
