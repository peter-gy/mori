import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { Router } from "effect/ui";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { variables } from "../src/views/registry.ts";
import { busy, following } from "./live.ts";
import { forecast, linkedTier, tier } from "./notebooks.ts";

const selected = HtmlLocator.role("region", { name: "Selected cell" });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const url = Effect.map(Router.Router, (router) => router.location().url);

const across = tier();
const engines = following(variables, across, "tier");
it.layer(engines.layer, { buildPerTest: true })("A read across engines", (it) => {
  it.effect("names the transfer its segment reported", () =>
    Effect.gen(function* () {
      const { play, show } = yield* engines.open;
      yield* play
        .expect(HtmlLocator.role("list", { name: "Recorded inputs" }))
        .toExist();
      yield* play
        .expect(
          Locator.inside(selected, Locator.text("Transfer · 3 B JSON, loaded in 2 ms")),
        )
        .toExist();
      // Without the segment, the read keeps its revision and names no transfer.
      yield* show({
        ...across,
        runs: across.runs.map((run) => ({ ...run, segments: [] })),
      });
      yield* play.expect(Locator.inside(selected, Locator.text("update 3"))).toExist();
      yield* play.expect(Locator.text("Transfer", { exact: false })).toBeAbsent();
      yield* play.click(Locator.inside(selected, button("threshold")));
      assert.include(yield* url, "cell=threshold");
    }),
  );
});

const linked = following(variables, linkedTier(), "tier");
it.layer(linked.layer, { buildPerTest: true })(
  "A read from a linked notebook",
  (it) => {
    it.effect("names the sampled revision and the source's health", () =>
      Effect.gen(function* () {
        const { play } = yield* linked.open;
        yield* play.expect(Locator.text("source-a")).toExist();
        yield* play
          .expect(Locator.text("finance · disconnected", { exact: false }))
          .toExist();
      }),
    );
  },
);

const edited = following(
  variables,
  forecast(["outdated", "outdated", "current"], "a", "growth = 0.09"),
  "forecast",
);
it.layer(edited.layer, { buildPerTest: true })("A selected cell", (it) => {
  it.effect("shows what it defines, reads and why it is outdated", () =>
    Effect.gen(function* () {
      const { play } = yield* edited.open;
      yield* play
        .expect(Locator.inside(selected, Locator.text("growth", { exact: true })))
        .toExist();
      yield* play
        .expect(
          Locator.inside(
            selected,
            Locator.text("Cell growth changed since it ran, via growth"),
          ),
        )
        .toExist();
    }),
  );
});

const plain = busy(forecast(["current", "current", "current"]), 2, 1);
const wide = `[${Array.from({ length: 40 }, (_, index) => index).join(", ")}]`;
const values = following(variables, {
  ...plain,
  variables: plain.variables.map((variable) =>
    variable.name === "c0" ? { ...variable, preview: wide } : variable,
  ),
});
it.layer(values.layer, { buildPerTest: true })("A bound name", (it) => {
  it.effect("opens to its whole preview, and its cell can be selected there", () =>
    Effect.gen(function* () {
      const { play } = yield* values.open;
      yield* play
        .expect(
          Locator.inside(selected, Locator.text("Select a cell to see what it read.")),
        )
        .toExist();
      const details = button("Details of c0");
      yield* play.expect(details).toHaveAttribute("aria-expanded", "false");
      yield* play.expect(Locator.tag("pre")).toBeAbsent();
      yield* play.click(details);
      yield* play.expect(details).toHaveAttribute("aria-expanded", "true");
      yield* play.expect(Locator.tag("pre")).toHaveText(wide);
      yield* play.click(Locator.inside(Locator.className("vars-detail"), button("c0")));
      assert.include(yield* url, "cell=c0");
    }),
  );
});
