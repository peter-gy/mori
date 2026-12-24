import * as Document from "@mori/core/Document";
import * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import * as Syntax from "@mori/protocol/Syntax";
import { describe, expect, it } from "@effect/vitest";
import * as Analysis from "../src/Analysis.ts";
import { spec } from "../src/host.ts";

/** The analysis the R host publishes for `cells`. */
const graph = (cells: Readonly<Record<string, string>>, spool = false) =>
  Graph.analyze(
    Document.make({
      notebookId: Protocol.Schemas.NotebookId.make("n1"),
      cells: Object.entries(cells).map(([id, code]) => ({
        id: Protocol.Schemas.CellId.make(id),
        code,
      })),
    }),
    spec.parse,
    {
      source: "r",
      spool,
      transfer: spec.transfer ?? "mori.load and mori.export",
      provided: spec.provided ?? (() => false),
      isPrivate: spec.isPrivate ?? ((name) => name.startsWith("_")),
    },
  ).cells;

const analyzed = (cells: Readonly<Record<string, string>>, spool = false) => ({
  cells: graph(cells, spool),
});

describe("R analysis", () => {
  it("tracks top-level bindings (<-, =, ->), local function scopes, pipes, and formulas", () => {
    const graph = analyzed({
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
    });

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
    const graph = analyzed(
      {
        helper: "rescale <- function(x) x / max(x)",
        bridged: "c <- mori$load(NULL)",
        size: "n <- mori$live(3, min = 1, max = 5, step = 1)",
        called: "y <- rescale(c(1, 2))\nz <- dplyr::summarise(rows, k = n())",
        read: "w <- c\nv <- n + 1",
      },
      true,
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

/** `code` with its first parameter set to `value`. */
const rewritten = (code: string, value: number) => {
  const [parameter] = Analysis.describe(code).parameters;

  return parameter && Syntax.rewrite(code, parameter, value);
};

describe("R literals", () => {
  it("keeps an integer an integer when a client changes it", () => {
    expect(rewritten("n <- 5L\n", 6)).toBe("n <- 6L\n");
    expect(rewritten("n <- -0x10L", -17)).toBe("n <- -17L");
    expect(rewritten("n <- 1e3L", 1001)).toBe("n <- 1001L");
    expect(rewritten("n <- 5", 6)).toBe("n <- 6");
  });

  it("reads octal escapes and points at a character Unicode does not have", () => {
    expect(
      Analysis.describe(String.raw`x <- "\101\60a"`).parameters[0]?.literal,
    ).toEqual({
      kind: "text",
      value: "A0a",
      quote: '"',
    });
    expect(Analysis.parseCell(String.raw`x <- "a\U{110000}"`).error).toMatchObject({
      kind: "syntax-error",
      message: "Unicode has no character 110000",
      range: { start: { line: 0, character: 10 }, end: { line: 0, character: 16 } },
    });
  });
});
