import { describe, expect, it } from "@effect/vitest";
import * as Document from "@mori/core/Document";
import * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import * as Syntax from "@mori/protocol/Syntax";
import * as Analysis from "../src/Analysis.ts";

const document = (cells: Readonly<Record<string, string>>) =>
  Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: Object.entries(cells).map(([id, code]) => ({
      id: Protocol.Schemas.CellId.make(id),
      code,
    })),
  });

/** Analyzes a document as the host does, with `resolve` answering its imports. */
const analyze = (
  cells: Readonly<Record<string, string>>,
  resolve: Analysis.Resolve = () => null,
) =>
  Graph.analyze(
    document(cells),
    (code) => Analysis.withImports(Analysis.parseCell(code), resolve),
    {
      source: "malloy",
      spool: true,
      transfer: "mori.load and mori.export",
      provided: () => false,
      isPrivate: () => false,
    },
  );

describe("cells", () => {
  it("defines sources, queries, and givens, and reads sources, joins, and $givens", () => {
    const cell = Analysis.parseCell(
      [
        "source: facts is orders extend {",
        "  join_one: buyer is customers with customer_id",
        "  join_many: items on items.order_id = id",
        "  dimension: large is total > $threshold",
        "  view: by_month is { group_by: month_name; aggregate: n is count() }",
        "}",
        "query: top is facts -> by_month + { limit: 3 }",
      ].join("\n"),
    );

    expect(cell.defs).toEqual(["facts", "top"]);
    expect(cell.reads).toEqual(["threshold", "orders", "customers", "items"]);
    expect(cell.query).toBe("top");
  });

  it("leaves connection calls, field paths, and source arguments out of the reads", () => {
    const cell = Analysis.parseCell(
      "run: duckdb.table('orders.csv') -> { group_by: customer.name }\nrun: recent(since is 3) -> totals",
    );

    expect(cell.reads).toEqual(["recent"]);
    expect(cell.runs).toBe(true);
  });

  it("brings in the names an import selects and records whole-file imports", () => {
    const cell = Analysis.parseCell(
      'import "models/orders.malloy"\nimport { customers, buyers is customers } from "people.malloy"',
    );

    expect(cell.defs).toEqual(["customers", "buyers"]);
    expect(cell.imports.map(({ url, names }) => ({ url, names }))).toEqual([
      { url: "models/orders.malloy", names: null },
      { url: "people.malloy", names: ["customers", "buyers"] },
    ]);
  });

  it("reports a syntax error where Malloy's parser finds it", () => {
    const cell = Analysis.parseCell(
      ">>>malloy\nsource: x is duckdb.table('a') extend {",
    );

    expect(cell.error).toMatchObject({
      kind: "syntax-error",
      range: { start: { line: 1, character: 39 } },
    });
  });
});

describe("notebooks", () => {
  it("connects cells through the names they define and read, imports included", () => {
    const graph = analyze(
      {
        model: 'import "orders.malloy"',
        params: "##! experimental.givens\ngiven: floor :: number is 50",
        query: "run: orders -> { where: total > $floor; aggregate: n is count() }",
        notes: ">>>markdown\n# Notes",
      },
      (url) => (url === "orders.malloy" ? ["orders"] : null),
    );

    expect(graph.cells["query"]).toMatchObject({
      refs: ["floor", "orders"],
      parents: ["params", "model"],
      diagnostics: [],
    });
    expect(graph.cells["notes"]).toMatchObject({ defs: [], refs: [], parents: [] });
  });

  it("defines a loaded name and reads an exported one, as a composite host writes them", () => {
    const graph = analyze({
      bridge: "orders = mori.load(null)",
      model: "source: big is orders extend { where: total > 100 }",
      out: "mori.export(big)",
    });

    expect(graph.cells["model"]).toMatchObject({
      parents: ["bridge"],
      diagnostics: [],
    });
    expect(graph.cells["out"]).toMatchObject({ defs: [], parents: ["model"] });
  });

  it("reports an import it cannot read, a name two cells define, and cycles", () => {
    const graph = analyze({
      missing: 'import "gone.malloy"',
      a: "source: s is duckdb.table('a.csv')",
      b: "source: s is duckdb.table('b.csv')",
      c: "source: c is d",
      d: "source: d is c",
    });
    const kinds = (id: string) => graph.cells[id]?.diagnostics.map((item) => item.kind);

    expect(kinds("missing")).toEqual(["import-not-found"]);
    expect(kinds("a")).toEqual(["multiple-definitions"]);
    expect(kinds("c")).toEqual(["cycle-dependencies"]);
    expect(kinds("d")).toEqual(["cycle-dependencies"]);
  });
});

describe("names from other engines", () => {
  it("accepts names that can become a source or a given, and not Malloy's functions", () => {
    expect(Analysis.accepts("threshold")).toBe(true);
    expect(Analysis.accepts("floor")).toBe(false);
    expect(Analysis.accepts("count")).toBe(false);
    expect(Analysis.accepts("source")).toBe(false);
    expect(Analysis.accepts("_private")).toBe(false);
  });
});

describe("syntax", () => {
  it("declares each given whose default is one literal as a source parameter", () => {
    expect(
      Analysis.describe(
        "given:\n  region :: string is 'West'\n  floor :: number is 2.5\n  open :: boolean is true\n  since :: date is @2024-01-01",
      ),
    ).toEqual({
      language: "malloy",
      manual: false,
      sql: null,
      parameters: [
        {
          name: "region",
          range: { start: { line: 1, character: 22 }, end: { line: 1, character: 28 } },
          literal: { kind: "text", value: "West", quote: "'" },
        },
        {
          name: "floor",
          range: { start: { line: 2, character: 21 }, end: { line: 2, character: 24 } },
          literal: { kind: "number", value: 2.5, integer: false },
        },
        {
          name: "open",
          range: { start: { line: 3, character: 21 }, end: { line: 3, character: 25 } },
          literal: { kind: "boolean", value: true, spelling: ["false", "true"] },
        },
      ],
    });
    expect(Analysis.describe(">>>markdown\n# Notes").language).toBe("markdown");
  });

  it("points at the end of a cell that stops too early", () => {
    for (const code of ["given: \n", "source: a is \n\n", ">>>malloy\nquery: \n"]) {
      const range = Analysis.parseCell(code).error?.range;

      expect(range && Syntax.span(code, range)).toBeDefined();
    }
  });
});
