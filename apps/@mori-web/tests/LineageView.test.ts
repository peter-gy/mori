import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { LineageView } from "../src/views/lineage/LineageView.ts";
import { tier } from "./notebooks.ts";

it.effect("names the transfer a segment reported for a read across engines", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(LineageView, {
      host: "compose",
      notebook: "n1",
      selected: "tier",
    });
    const snapshot = tier();

    scene
      .loaded("notebook", snapshot)
      .expect(Locator.text("Handoff · 3 B JSON, loaded in 2 ms"))
      .toExist()
      // Without the segment, the read keeps its revision and names no transfer.
      .loaded("notebook", {
        ...snapshot,
        runs: snapshot.runs.map((run) => ({ ...run, segments: [] })),
      })
      .expect(Locator.text("update 3"))
      .toExist()
      .expect(Locator.text("Handoff", { exact: false }))
      .toBeAbsent();
  }),
);
