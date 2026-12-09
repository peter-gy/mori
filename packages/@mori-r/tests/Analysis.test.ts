import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import { Analysis } from "../src/index.ts";

const doc = (cells: Readonly<Record<string, string>>) =>
  Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: Object.entries(cells).map(([id, code]) => ({
      id: Protocol.Schemas.CellId.make(id),
      code,
    })),
  });

describe("R analysis", () => {
  it("tracks top-level bindings (<-, =, ->), local function scopes, pipes, and formulas", () => {
    const graph = Analysis.analyze(
      doc({
        data: [
          "scale_factor <- 2.5",
          "offset = 10",
          "c(1, 2, 3) -> raw_vals",
          "transform_vals <- function(xs, bias = offset) {",
          "  local_tmp <- xs * scale_factor",
          "  local_tmp + bias",
          "}",
        ].join("\n"),
        summary: [
          ".hidden <- 2",
          "result <- raw_vals |> transform_vals()",
          "fit <- lm(y ~ x, data = df)",
        ].join("\n"),
      }),
    );

    expect(graph.cells.data?.defs).toEqual([
      "scale_factor",
      "offset",
      "raw_vals",
      "transform_vals",
    ]);
    expect(graph.cells.data?.refs).toEqual([]);
    expect(graph.cells.summary?.defs).toEqual(["result", "fit"]);
    expect(graph.cells.summary?.refs).toContain("raw_vals");
    expect(graph.cells.summary?.refs).toContain("transform_vals");
    expect(graph.cells.summary?.parents).toEqual(["data"]);
  });

  it("resolves a call only to a cell that may define a function", () => {
    const graph = Analysis.analyze(
      doc({
        helper: "rescale <- function(x) x / max(x)",
        bridged: "c <- mori$load(NULL)",
        size: "n <- mori$live(3, min = 1, max = 5, step = 1)",
        called: "y <- rescale(c(1, 2))\nz <- dplyr::summarise(rows, k = n())",
        read: "w <- c\nv <- n + 1",
      }),
      { spool: true },
    );

    expect(graph.cells.called?.refs).toEqual(["rows", "rescale"]);
    expect(graph.cells.called?.parents).toEqual(["helper"]);
    expect(graph.cells.read?.refs).toEqual(["c", "n"]);
    expect(graph.cells.read?.parents).toEqual(["bridged", "size"]);
  });

  it("leaves formulas and quoted code unevaluated", () => {
    const cell = Analysis.parseCell(
      "fit <- lm(mpg ~ wt, data = cars)\ne <- quote(a + b)\nb2 <- bquote(.(k) + j)",
    );

    expect(cell.reads.toSorted()).toEqual(["cars", "k"]);
    expect(cell.calls.toSorted()).toEqual(["bquote", "lm", "quote"]);
  });

  it("detects multiple definitions and dependency cycles", () => {
    const dup = Analysis.analyze(doc({ a: "x <- 1", b: "x <- 2" }));

    expect(dup.cells.a?.diagnostics.map((d) => d.kind)).toContain(
      "multiple-definitions",
    );
    expect(dup.cells.b?.diagnostics.map((d) => d.kind)).toContain(
      "multiple-definitions",
    );

    const cyc = Analysis.analyze(doc({ a: "x <- y + 1", b: "y <- x + 1" }));

    expect(cyc.cells.a?.diagnostics.map((d) => d.kind)).toContain("cycle-dependencies");
    expect(cyc.cells.b?.diagnostics.map((d) => d.kind)).toContain("cycle-dependencies");
  });

  it("parses mori$live, mori$load, and mori$export forms", () => {
    const live = Analysis.parseCell("n <- mori$live(5, min = 1, max = 20, step = 1)");

    expect(live.form).toEqual({
      kind: "live",
      name: "n",
      value: 5,
      control: { kind: "number", min: 1, max: 20, step: 1 },
      problem: null,
    });
    expect(live.defs).toEqual(["n"]);

    const load = Analysis.parseCell('rows <- mori$load("sha256-abc.json")');

    expect(load.form).toEqual({
      kind: "load",
      name: "rows",
      handle: "sha256-abc.json",
    });
    expect(load.defs).toEqual(["rows"]);

    const exp = Analysis.parseCell("mori$export(summary_df)");

    expect(exp.form).toEqual({ kind: "export", name: "summary_df" });
    expect(exp.reads).toEqual(["summary_df"]);
  });

  it("describes source parameters for simple scalar bindings", () => {
    const desc = Analysis.describe('alpha <- 0.05\nlabel <- "control"\nflag <- TRUE\n');

    expect(desc.language).toBe("r");
    expect(desc.manual).toBe(false);
    expect(
      desc.parameters.map((p) => [p.name, p.literal.kind, p.literal.value]),
    ).toEqual([
      ["alpha", "number", 0.05],
      ["label", "text", "control"],
      ["flag", "boolean", true],
    ]);
  });
});
