import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import * as View from "@mori/view/View";
import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { GraphView, ShowSelected, TrackWidth } from "../src/views/graph/GraphView.ts";
import { forecast, tier } from "./notebooks.ts";

const props = { host: "py", notebook: "n1", selected: null };
const node = (label: string) =>
  HtmlLocator.role("button", { name: new RegExp(`^${label},`) });
const glows = Locator.attr("class", "graph-node-glow");

/** What scrolls to the selected node, before the pane's width is known. */
const follows = (selected: string | null = null) =>
  ShowSelected({ key: JSON.stringify(["py", "n1"]), drawn: false, selected });

describe("GraphView", () => {
  it.effect("names the bytes a segment moved in a transfer between engines", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(GraphView, { ...props, selected: "tier" });
      // The completed tier execution's segment reported the bytes it loaded.
      const transferred = HtmlLocator.role("img", {
        name: "Transfer between engines, threshold to tier, threshold 3 B JSON, loaded in 2 ms",
      });
      // A running tier has not recorded what it read yet.
      const planned = HtmlLocator.role("img", {
        name: "Transfer between engines, threshold to tier, threshold",
      });

      scene
        .loaded("notebook", tier("outdated", "outdated"))
        .expectMount(TrackWidth())
        .expectMount(follows("tier"))
        .expect(transferred)
        .toHaveAttribute("data-relation", "upstream")
        .expect(transferred)
        .toHaveAttribute("data-state", "outdated")
        .expect(transferred)
        .toHaveAttribute("data-transfer", "")
        .loaded("notebook", tier("current", "running"))
        .expect(planned)
        .toHaveAttribute("data-state", "flowing");
    }),
  );

  it.effect(
    "follows each node through an edit's propagation: outdated, queued, running, current",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(GraphView, props);

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(TrackWidth())
          .expectMount(follows())
          .expect(node("summary"))
          .toHaveAttribute("data-status", "current")
          .loaded(
            "notebook",
            forecast(["outdated", "outdated", "outdated"], "a", "growth = 0.09"),
          )
          .expect(node("growth"))
          .toHaveAttribute("data-status", "outdated")
          .expect(node("summary"))
          .toHaveAttribute("data-status", "outdated")
          .loaded(
            "notebook",
            forecast(["current", "running", "queued"], "b", "growth = 0.09"),
          )
          .expect(node("forecast"))
          .toHaveAttribute("data-status", "running")
          .expect(node("summary"))
          .toHaveAttribute("data-status", "queued")
          .loaded(
            "notebook",
            forecast(["current", "current", "current"], "b", "growth = 0.09"),
          )
          .expect(node("summary"))
          .toHaveAttribute("data-status", "current");
      }),
  );

  it.effect(
    "marks only the cells that got a new result since the view first saw the notebook",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(GraphView, props);

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(TrackWidth())
          .expectMount(follows())
          .expect(glows)
          .toBeAbsent()
          .loaded("notebook", forecast(["current", "current", "current"], "b"))
          .expect(glows)
          .toHaveCount(3);
      }),
  );

  it.effect(
    "asks for a clicked node to become the shared selection, and a second click clears it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(GraphView, props);

        s.loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(TrackWidth())
          .expectMount(follows())
          .click(node("forecast"))
          .emitted(View.Events.Selected({ cell: "forecast" }));

        const selected = yield* HtmlScene.make(GraphView, {
          ...props,
          selected: "forecast",
        });

        selected
          .loaded("notebook", forecast(["current", "current", "current"]))
          .expectMount(TrackWidth())
          .expectMount(follows("forecast"))
          .expect(node("forecast"))
          .toHaveAttribute("data-relation", "selected")
          .expect(node("growth"))
          .toHaveAttribute("data-relation", "upstream")
          .expect(node("summary"))
          .toHaveAttribute("data-relation", "downstream")
          .click(node("forecast"))
          .emitted(View.Events.Selected({ cell: null }));
      }),
  );
});
