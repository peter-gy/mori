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

const code = (text: string) => Format.parse(text).cells.map((cell) => cell.code);

describe("what a person typed", () => {
  it("keeps text after a delimiter, in a file and at the top of a cell", () => {
    expect(code(">>>markdown # Orders\nAll of them.\n")).toEqual([
      ">>>markdown\n# Orders\nAll of them.",
    ]);
    const typed = ">>>markdown # Orders\nAll of them.";
    const cell = { id: Protocol.Schemas.CellId.make("a"), code: typed };

    expect(Format.split(typed)).toEqual({ kind: "malloy", marked: false, body: typed });
    expect(code(Format.format({ cells: [cell], appConfig: {} }))).toEqual([typed]);
  });

  it("keeps app config that holds a line separator", () => {
    const appConfig = { "mori.guide": "first\u2028second" };

    expect(Format.parse(Format.format({ cells: [], appConfig }))).toEqual({
      cells: [],
      appConfig,
    });
  });

  it("reads back every cell of a few lines", () => {
    const lines = [
      "",
      "run: x",
      ">>>malloy",
      ">>>markdown a",
      String.raw`\>>>sql`,
      "// @app {}",
    ];
    const codes = lines.flatMap((a) => [
      a,
      ...lines.flatMap((b) => [`${a}\n${b}`, ...lines.map((c) => `${a}\n${b}\n${c}`)]),
    ]);
    const lost = codes.filter((typed) => {
      // A cell that starts with the delimiter of its own kind reads as what follows it.
      const { kind, marked, body } = Format.split(typed);
      const kept = kind === "malloy" && marked ? body : typed;
      const cells = [typed, "run: next"].map((text, index) => ({
        id: Protocol.Schemas.CellId.make(`c${index}`),
        code: text,
      }));

      return (
        JSON.stringify(code(Format.format({ cells, appConfig: {} }))) !==
        JSON.stringify([kept, "run: next"])
      );
    });

    expect(lost).toEqual([]);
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

  it("writes a model that starts with blank lines byte for byte", () => {
    for (const blank of ["", "\n", "\n\n", "\n\n\n"]) {
      const text = `${blank}source: a is b\n\n\nquery: c is a -> d\n`;

      expect(Format.formatModel(Format.parseModel(text))).toBe(text);
    }
  });
});
