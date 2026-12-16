import * as Chart from "@mori/design/Chart";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as FileHost from "@mori/core/FileHost";
import { open, result, until } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const examples = (root: string) => FileHost.examples(root, implementation.examples);

describe("R examples", () => {
  it("runs fuel_economy.R and redraws its charts when max_weight changes", async () => {
    const s = await open(implementation, examples);

    try {
      const notebook = await s.notebook("fuel_economy.R");

      await notebook.start();
      const runtime = await notebook.runtime();
      let state = await notebook.state();

      for (const cell of state.cells) {
        expect(state.analysis?.cells[cell.id]?.diagnostics ?? []).toEqual([]);
      }

      await notebook.run(...state.cells.map((cell) => cell.id));
      state = await notebook.state();

      for (const cell of state.cells) {
        expect(result(state, cell.id).outcome).toEqual({ kind: "succeeded" });
      }

      const scatter = result(state, "weight_plot").output;

      expect(scatter?.mimetype).toBe("image/svg+xml");
      expect(scatter?.data).toContain(Chart.stylesheet);
      expect(scatter?.data).toContain(
        "<title>Scatter plot of miles per gallon against weight for 32 cars",
      );
      expect(result(state, "coefficient_plot").output?.data).toContain(
        "<title>Dot-and-whisker plot of 4 model coefficients",
      );

      await Effect.runPromise(
        s.host.commitBinding({
          key: "lower-weight",
          notebookId: notebook.id,
          body: { id: "max_weight", runtime_id: runtime!.id, revision: 0, value: 3.5 },
        }),
      );
      await until(async () => {
        state = await notebook.state();

        return (
          result(state, "weight_plot").output?.data.includes(
            "up to 3.50 thousand lb",
          ) ?? false
        );
      });
      expect(result(state, "weight_plot").output?.data).toContain(
        "<title>Scatter plot of miles per gallon against weight for 21 cars",
      );
    } finally {
      await s.close();
    }
  }, 60_000);

  it("runs ab_experiment.R and renders its verdict and posterior charts", async () => {
    const s = await open(implementation, examples);

    try {
      const notebook = await s.notebook("ab_experiment.R");

      await notebook.start();
      let state = await notebook.state();

      for (const cell of state.cells) {
        expect(state.analysis?.cells[cell.id]?.diagnostics ?? []).toEqual([]);
      }

      await notebook.run(...state.cells.map((cell) => cell.id));
      state = await notebook.state();

      for (const cell of state.cells) {
        expect(result(state, cell.id).outcome).toEqual({ kind: "succeeded" });
      }

      expect(result(state, "verdict").output).toMatchObject({
        mimetype: "text/markdown",
        data: expect.stringContaining("The new page converts better with probability"),
      });
      for (const [id, title] of [
        ["posterior_plot", "<title>Density plot of the posterior conversion rate"],
        ["lift_plot", "<title>Histogram of 8,000 posterior draws"],
      ]) {
        expect(result(state, id).output?.mimetype).toBe("image/svg+xml");
        expect(result(state, id).output?.data).toContain(title);
      }
    } finally {
      await s.close();
    }
  }, 60_000);
});
