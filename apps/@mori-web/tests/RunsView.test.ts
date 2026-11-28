import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import * as View from "@mori/view/View";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { RunsView } from "../src/views/runs/RunsView.ts";
import { tier } from "./notebooks.ts";

const lane = (engine: string, label: string, status: string) =>
  Locator.inside(
    HtmlLocator.role("list", { name: engine }),
    HtmlLocator.role("button", { name: `${label} ${status}` }),
  );

it.effect("updates each engine's executions independently as the run settles", () =>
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
      .click(
        Locator.inside(
          HtmlLocator.role("list", { name: "JavaScript" }),
          HtmlLocator.role("button", { name: /^tier/ }),
        ),
      )
      .emitted(View.Events.Selected({ cell: "tier" }));
  }),
);
