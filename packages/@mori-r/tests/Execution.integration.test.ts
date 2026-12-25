import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Chart from "@mori/design/Chart";
import { describe, expect, it } from "@effect/vitest";
import {
  cellFile,
  data,
  greatest,
  open,
  result,
  until,
} from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";
import * as R from "../src/R.ts";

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
  it("keeps a data frame of 300,000 rows for the table viewer", async () => {
    const code = [
      "id <- seq_len(300000)",
      "data.frame(id, name = paste0('n', id %% 1000), value = id / 2)",
    ].join("\n");
    const shown = await greatest(
      implementation,
      { "rows.R": notebookFile({ rows: code }) },
      "rows",
    );

    expect(shown).toEqual({
      relation: {
        columns: [
          { name: "id", type: "number" },
          { name: "name", type: "string" },
          { name: "value", type: "number" },
        ],
        rows: 300_000,
      },
      row: ["300000", "n0", "150000"],
    });
  });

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

  it("words the errors and warnings of commands as R does", async () => {
    const calls = [
      "system(1)",
      'system("true", wait = NA)',
      'system("exit 3", intern = TRUE)',
      'system("exit 3")',
      'system("mori-no-such-command", ignore.stderr = TRUE)',
      'system2("true", wait = NA)',
      'system2("mori-no-such-command", stderr = FALSE)',
      'system2("sh", c("-c", shQuote("exit 3")), stdout = TRUE)',
      'system2("true", stderr = TRUE)',
      'close(pipe("exit 3", "r"))',
      'close(pipe("true", "r"), 1)',
      "close(textConnection(1))",
    ];
    // Each call's condition, the call that raised it, and whether its value shows.
    const source = `said <- function(e) {
  paste(class(e)[1], paste(deparse(conditionCall(e)), collapse = " "), conditionMessage(e))
}
seen <- vapply(c(${calls.map((call) => JSON.stringify(call)).join(", ")}), function(text) {
  notes <- character()
  value <- tryCatch(
    withCallingHandlers(
      withVisible(eval(parse(text = text))),
      warning = function(w) {
        notes <<- c(notes, said(w))
        invokeRestart("muffleWarning")
      }
    ),
    error = said
  )
  paste(c(text, notes, deparse(value)), collapse = " | ")
}, "")
paste(seen, collapse = "\\n")`;
    const script = NodePath.join(
      await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-r-plain-")),
      "plain.R",
    );

    await NodeFs.writeFile(script, `cat(local({\n${source}\n}))`);
    const plain = NodeChildProcess.spawnSync(R.find() ?? "", ["--vanilla", script], {
      encoding: "utf8",
      env: { ...process.env, LANGUAGE: "en" },
    }).stdout;

    await NodeFs.rm(NodePath.dirname(script), { recursive: true });
    const state = await ran({ said: source, fails: "system(1)" });

    expect(plain.split("\n")).toHaveLength(calls.length);
    expect(result(state, "said").output?.data).toBe(plain);
    expect(result(state, "fails").outcome).toMatchObject({
      error: {
        traceback: {
          data: "Error in system(1): non-empty character argument expected",
        },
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
