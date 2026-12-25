/** What the data views mount of a large document, and draw again for one event. */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import { results, runs, variables } from "../src/views/registry.ts";
import { busy, following } from "./live.ts";
import { forecast } from "./notebooks.ts";

/** 200 cells that ran ten times, 2,000 executions. */
const large = busy(forecast(["current", "current", "current"]), 200, 10);
const total = (count: ReadonlyMap<string, number>, ...names: ReadonlyArray<string>) =>
  names.reduce((sum, name) => sum + (count.get(name) ?? 0), 0);

/** The document after the cell `id` ran once more and changed its value. */
const after = (id: string) => ({
  ...large,
  cells: large.cells.map((cell) =>
    cell.id === id
      ? { ...cell, output: { mimetype: "text/plain", data: "another value" } }
      : { ...cell },
  ),
  executions: large.executions.map((execution) =>
    execution.id === `r10-${id}`
      ? { ...execution, outcome: "failed" }
      : { ...execution },
  ),
  variables: large.variables.map((variable) =>
    variable.name === id ? { ...variable, preview: "2" } : { ...variable },
  ),
});

const runsOf = following(runs, large);
it.layer(runsOf.layer, { buildPerTest: true })("Runs of a large document", (it) => {
  it.effect("mounts a dozen lanes and draws again the one that changed", () =>
    Effect.gen(function* () {
      const { mounted, show, drawn } = yield* runsOf.open;
      assert.strictEqual((yield* mounted).get("RunLane"), 12);

      const event = yield* drawn(show(after("c3")));
      assert.deepStrictEqual(
        [total(event, "RunLane"), total(event, "RunCard"), total(event, "StaleRow")],
        [1, 1, 0],
      );
    }),
  );
});

const variablesOf = following(variables, large);
it.layer(variablesOf.layer, { buildPerTest: true })(
  "Variables of a large document",
  (it) => {
    it.effect("mounts the first names and draws again the one that changed", () =>
      Effect.gen(function* () {
        const { mounted, show, drawn } = yield* variablesOf.open;
        assert.isAtMost((yield* mounted).get("VariableRow") ?? 0, 24);

        const event = yield* drawn(show(after("c3")));
        assert.strictEqual(total(event, "VariableRow"), 1);
        assert.strictEqual(total(event, "SelectedCell"), 0);
        const hidden = yield* drawn(show(large));
        assert.strictEqual(total(hidden, "VariableRow"), 1);
      }),
    );
  },
);

const resultsOf = following(results, large, "c7");
it.layer(resultsOf.layer, { buildPerTest: true })(
  "Results of a large document",
  (it) => {
    it.effect("leaves the output on show alone when another cell ran", () =>
      Effect.gen(function* () {
        const { mounted, show, drawn } = yield* resultsOf.open;
        assert.strictEqual((yield* mounted).get("ResultOutput"), 1);
        const other = yield* drawn(show(after("c3")));
        assert.strictEqual(total(other, "ResultOutput", "ResultPicker"), 0);
        const own = yield* drawn(show(after("c7")));
        assert.strictEqual(total(own, "ResultOutput"), 1);
      }),
    );
  },
);
