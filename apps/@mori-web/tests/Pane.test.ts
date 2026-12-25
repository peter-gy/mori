import { Component } from "effect/ui";
import { Select, SelectEvents } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { TipButton, TipButtonEvents } from "@mori/design";
import * as View from "@mori/view/View";
import { describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Pane from "../src/components/Pane.ts";
import { KeepPlace } from "../src/components/Place.ts";

const stub = (name: string) =>
  Html.component({
    name,
    props: View.Props,
    model: Schema.Struct({}),
    message: Schema.Never,
    events: View.Events,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) => h.p(`${name} of ${h.props.notebook}`),
  });

const Table = stub("Table");
const Chart = stub("Chart");

const PaneOf = Pane.make([
  View.define({
    id: "table",
    title: "Table",
    description: "Cells as rows",
    icon: "notebook",
    component: Table,
  }),
  View.define({
    id: "chart",
    title: "Chart",
    description: "Cells as marks",
    icon: "graph",
    component: Chart,
  }),
]);

const props = {
  view: "table",
  host: "sql",
  notebook: "n1",
  selected: null,
  choices: ["table", "chart"],
  capabilities: "ready" as const,
  canSplit: true,
  canClose: false,
};

const openPane = (given: Parameters<typeof HtmlScene.make<typeof PaneOf>>[1]) =>
  Effect.map(HtmlScene.make(PaneOf, given), (scene) =>
    scene.mounted(KeepPlace, Component.noop),
  );

describe("Pane", () => {
  it.effect(
    "names its view in the picker and asks the workspace for the view picked",
    () =>
      Effect.gen(function* () {
        const s = yield* openPane(props);

        s.expect(HtmlLocator.role("region", { name: "Table view" }))
          .toExist()
          .childEmit(
            Select,
            SelectEvents.Picked({ value: "chart", reason: "item-press" }),
          )
          .emitted(Pane.PaneEvents.RequestedView({ view: "chart" }));
      }),
  );

  it.effect("passes a selection made in its view on to the workspace", () =>
    Effect.gen(function* () {
      const s = yield* openPane(props);

      s.childEmit(Table, "table", View.Events.Selected({ cell: "forecast" })).emitted(
        Pane.PaneEvents.Selected({ cell: "forecast" }),
      );
    }),
  );

  it.effect(
    "offers to split while there is room and to close only when another pane remains",
    () =>
      Effect.gen(function* () {
        const s = yield* openPane(props);

        s.expect(HtmlLocator.role("button", { name: "Close this pane" }))
          .toBeAbsent()
          .childEmit(TipButton, "split", TipButtonEvents.Pressed())
          .emitted(Pane.PaneEvents.RequestedSplit());
      }),
  );

  it.effect("tells a view id nobody registered apart from a view", () =>
    Effect.gen(function* () {
      const s = yield* openPane({ ...props, view: "timeline" });

      s.expect(Locator.text('No view is registered as "timeline".')).toExist();
    }),
  );
});
