import { describe, expect, it } from "@effect/vitest";
import * as Protocol from "@mori/core/Protocol";
import * as Format from "../src/Format.ts";

describe("notebook files", () => {
  it("reads Malloy and Markdown cells with names and settings, and writes them back", () => {
    const text = [
      ">>>markdown",
      "# Orders",
      '>>>malloy // @cell model {"hide_code":true}',
      'import "orders.malloy"',
      ">>>malloy",
      "run: orders -> by_month",
      "",
    ].join("\n");
    const contents = Format.parse(text);

    expect(contents.cells).toEqual([
      { id: "cell-1", code: ">>>markdown\n# Orders", name: "_", config: {} },
      {
        id: "model",
        code: 'import "orders.malloy"',
        name: "model",
        config: { hide_code: true },
      },
      { id: "cell-3", code: "run: orders -> by_month", name: "_", config: {} },
    ]);
    expect(Format.format(contents)).toBe(text);
  });

  it("escapes code lines that look like delimiters, as the VS Code extension does", () => {
    const cells = [
      {
        id: Protocol.Schemas.CellId.make("a"),
        name: "a",
        code: "// see\n>>>malloy\n\\path",
      },
    ];
    const text = Format.format({ cells, appConfig: {} });

    expect(text).toBe(">>>malloy // @cell a\n// see\n\\>>>malloy\n\\\\path\n");
    expect(Format.parse(text).cells[0]?.code).toBe(cells[0]?.code);
  });

  it("keeps app config on a comment line before the first cell", () => {
    const text = '// @app {"width":"full"}\n>>>malloy\nrun: x\n';

    expect(Format.parse(text).appConfig).toEqual({ width: "full" });
    expect(Format.format(Format.parse(text))).toBe(text);
  });
});

describe("model files", () => {
  const model = [
    "##! experimental.givens",
    "",
    "// Orders",
    "source: orders is duckdb.table('orders.csv') extend {",
    "  measure: n is count()",
    "",
    "  view: by_customer is { group_by: customer }",
    "}",
    "",
    "query: top is orders -> by_customer",
    "",
  ].join("\n");

  it("opens each top-level statement with its comments as a cell named by its definition", () => {
    expect(
      Format.parseModel(model).cells.map(({ id, code }) => ({ id, code })),
    ).toEqual([
      { id: "cell-1", code: "##! experimental.givens" },
      {
        id: "orders",
        code: [
          "// Orders",
          "source: orders is duckdb.table('orders.csv') extend {",
          "  measure: n is count()",
          "",
          "  view: by_customer is { group_by: customer }",
          "}",
        ].join("\n"),
      },
      { id: "top", code: "query: top is orders -> by_customer" },
    ]);
  });

  it("writes an unchanged model byte for byte", () => {
    expect(Format.formatModel(Format.parseModel(model))).toBe(model);
  });
});
