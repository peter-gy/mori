import * as Chart from "@mori/design/Chart";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { data, cellFile, open, result, until } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("#");

async function ran(cells: Readonly<Record<string, string>>) {
  const s = await open(implementation, { "cells.R": notebookFile(cells) });

  try {
    const notebook = await s.notebook("cells.R");

    await notebook.start();
    await notebook.run(...Object.keys(cells));

    return await notebook.state();
  } finally {
    await s.close();
  }
}

describe("R execution", () => {
  it("evaluates reactive cells, prints console output, and displays data frames as relations", async () => {
    const state = await ran({
      params: "threshold <- 20\ncat('threshold ready\\n')",
      filtered: "subset(mtcars, mpg > threshold)[1:3, c('mpg', 'cyl', 'wt')]",
      md: 'mori$md("## Summary")',
      summary: "nrow(mtcars)",
    });

    expect(result(state, "params").console).toContain("threshold ready");
    expect(result(state, "params").variables.map((v) => v.name)).toEqual(["threshold"]);
    expect(result(state, "filtered").output?.mimetype).toBe("text/html");
    expect(result(state, "filtered").relation).toMatchObject({
      rows: 3,
      columns: [{ name: "mpg" }, { name: "cyl" }, { name: "wt" }],
    });
    expect(result(state, "md").output).toEqual({
      mimetype: "text/markdown",
      data: "## Summary",
    });
    expect(result(state, "summary").output?.data).toContain("32");
  });

  it("renders ggplot2 charts with theme_mori() as dark-mode-ready SVG with alt text", async () => {
    const state = await ran({
      chart: [
        "ggplot2::ggplot(mtcars, ggplot2::aes(x = wt, y = mpg, color = factor(cyl))) +",
        "  ggplot2::geom_point(size = 2.4) +",
        '  ggplot2::labs(title = "Fuel economy by weight", alt = "Scatter plot of mpg versus weight by cylinder count") +',
        "  scale_color_mori() +",
        "  theme_mori()",
      ].join("\n"),
    });

    const out = result(state, "chart").output;

    expect(out?.mimetype).toBe("image/svg+xml");
    expect(out?.data).toContain("<svg");
    expect(out?.data).toContain(Chart.stylesheet);
    expect(out?.data).toContain(
      "<title>Scatter plot of mpg versus weight by cylinder count</title>",
    );
    expect(out?.data).toContain('fill="#009172"');
  });

  it("captures base R graphics automatically via svglite", async () => {
    const state = await ran({
      base: "plot(1:6, (1:6)^2, type = 'b', main = 'Squares')",
    });

    const out = result(state, "base").output;

    expect(out?.mimetype).toBe("image/svg+xml");
    expect(out?.data).toContain("<svg");
    expect(out?.data).toContain("Squares");
  });

  it("supports mori$live runtime bindings and reactive recomputation", async () => {
    const s = await open(implementation, {
      "live.R": notebookFile({
        k: "k <- mori$live(3, min = 1, max = 10, step = 1)",
        out: "k * 10",
      }),
    });

    try {
      const notebook = await s.notebook("live.R");

      await notebook.start();
      const runtime = await notebook.runtime();

      await notebook.run("k", "out");
      let state = await notebook.state();

      expect(result(state, "out").output?.data).toContain("30");

      await Effect.runPromise(
        s.host.commitBinding({
          key: "set-k-7",
          notebookId: notebook.id,
          body: { id: "k", runtime_id: runtime!.id, revision: 0, value: 7 },
        }),
      );
      await until(async () => {
        state = await notebook.state();

        return result(state, "out").output?.data.includes("70") ?? false;
      });
      expect(result(state, "out").output?.data).toContain("70");
    } finally {
      await s.close();
    }
  });

  it("interrupts a running R cell via SIGINT without losing the runtime", async () => {
    const s = await open(implementation, {
      "slow.R": notebookFile({
        seed: "x <- 41",
        spin: "repeat { Sys.sleep(0.05) }",
        after: "x + 1",
      }),
    });

    try {
      const notebook = await s.notebook("slow.R");

      await notebook.start();
      await notebook.run("seed");
      const submitted = data(await notebook.client.run({ cells: [{ id: "spin" }] }));

      await until(async () => {
        const st = await notebook.state();
        const ex = st.executions.find((e) => e.cell_id === "spin");

        return ex?.state.status === "running";
      });
      data(await notebook.client.interrupt());
      const run = await notebook.finish(submitted.id);

      expect(run.state).toMatchObject({ outcome: { kind: "cancelled" } });

      // Runtime is still alive and holds `x`.
      await notebook.run("after");
      const st = await notebook.state();

      expect(result(st, "after").output?.data).toContain("42");
    } finally {
      await s.close();
    }
  });

  it("fails with the error's call, message, and the line of the statement that raised it", async () => {
    const state = await ran({
      helper: "fail <- function(x) {\n  stop('no data for ', x)\n}",
      caller: "first <- 1\nsecond <- 2\nfail(first)",
    });

    expect(result(state, "caller").outcome).toMatchObject({
      kind: "failed",
      error: {
        message: "no data for 1",
        range: { start: { line: 2 } },
        traceback: { data: "Error in fail(first): no data for 1" },
      },
    });
  });

  it("reports runtime errors and runs scratch code via execute", async () => {
    const s = await open(implementation, {
      "err.R": notebookFile({
        base: "a <- 10",
        boom: "stop('broken calculation')",
      }),
    });

    try {
      const notebook = await s.notebook("err.R");

      await notebook.start();
      await notebook.run("base", "boom");
      const st = await notebook.state();

      const outcome = result(st, "boom").outcome;

      expect(outcome?.kind).toBe("failed");
      if (outcome?.kind === "failed") {
        expect(outcome.error.message).toContain("broken calculation");
      }

      const scratch = await notebook.execute("a * 5");

      expect(scratch.state).toMatchObject({ outcome: { kind: "succeeded" } });
    } finally {
      await s.close();
    }
  });
});
