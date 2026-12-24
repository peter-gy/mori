import { describe, expect, it } from "vite-plus/test";
import * as Cell from "../src/SqlCell.ts";

describe("marimo source", () => {
  it("round trips literal SQL through a stock smart-cell assignment", () => {
    const sql =
      "SELECT '{\"key\": \"value\"}', 'a\\b', '\"\"\"', '😀'\nFROM raw.orders";

    const code = Cell.formatSqlCell(sql, "orders");
    expect(code.startsWith('orders = mo.sql(\n    f"""\n')).toBe(true);
    expect(Cell.parseSqlCell(code)).toMatchObject({
      name: "orders",
      kind: "sql",
      text: sql,
    });
    expect(Cell.parseSqlCell(Cell.formatSqlCell(sql, "orders", "raw")).text).toBe(sql);
  });
  it("reads wrappers written by a stock editor or an agent", () => {
    expect(
      Cell.parseSqlCell('# report\nresult = mo.sql("SELECT 1", output=False)'),
    ).toMatchObject({ name: "result", text: "SELECT 1" });
    expect(Cell.parseSqlCell("mo.sql('select 42')").text).toBe("select 42");
    expect(Cell.parseSqlCell("SELECT 'mo.sql(1)'").name).toBeNull();
  });
  it("round trips markdown including Python string delimiters", () => {
    for (const text of ["# Research\n\n- a", String.raw`A """quote""" and \ a slash`]) {
      expect(Cell.parseSqlCell(Cell.formatMarkdownCell(text))).toMatchObject({
        kind: "markdown",
        text,
      });
    }
  });
  it("preserves literal and binding distinctions in SQL fingerprints", () => {
    expect(Cell.fingerprint("SELECT 1 -- hi")).toBe(
      Cell.fingerprint(" SELECT  /* note */ 1"),
    );
    expect(Cell.fingerprint("SELECT 'a b'")).not.toBe(Cell.fingerprint("SELECT 'ab'"));
    expect(Cell.fingerprint("x = mo.sql('select 1')")).not.toBe(
      Cell.fingerprint("y = mo.sql('select 1')"),
    );
    expect(Cell.fingerprint("SELECT 1")).toMatch(/^sql-v1:[a-f0-9]{64}$/);
  });
  it.each([
    ["joins two strings across a line break", "SELECT 'a'\n'b'", "SELECT 'a' 'b'"],
    ["reads a prefix with the string it touches", "SELECT x'41'", "SELECT x '41'"],
    ["compares or takes a factorial", "SELECT 5 != 4", "SELECT 5 ! = 4"],
    ["reads one operator or two", "SELECT a @> b", "SELECT a @ > b"],
    ["reads a decimal number", "SELECT 1.5", "SELECT 1 .5"],
  ])("tells queries apart where a space %s", (_, a, b) => {
    expect(Cell.fingerprint(a, "duckdb")).not.toBe(Cell.fingerprint(b, "duckdb"));
  });
  it("keeps a query's fingerprint through a formatter", () => {
    expect(Cell.fingerprint("SELECT a+1,b FROM t WHERE x='1' AND y>=2")).toBe(
      Cell.fingerprint(
        "SELECT\n  a + 1,\n  b -- the rest\nFROM t\nWHERE x = '1'\n  AND y >= 2",
      ),
    );
  });
  it("allocates distinct Python names for quoted catalog identifiers", () => {
    const used = new Set<string>();
    expect(
      ["raw.orders", '"x.y"."a b"', '"x-y"."a b"', "class", '"42"'].map((n) =>
        Cell.cellName(n, used),
      ),
    ).toEqual(["raw__orders", "x_y__a_b", "x_y__a_b_2", "_class", "_42"]);
  });
});

it.each([
  ["x = 1", "int", "1"],
  ["x = -1.5e2", "float", "-1.5e2"],
  ['x = "EMEA"', "str", "EMEA"],
  ["ok = True", "bool", "True"],
  ["x = None", "NoneType", "None"],
])("decodes %s as a scalar", (code, type, preview) => {
  expect(Cell.parseSqlCell(code)).toMatchObject({
    kind: "parameter",
    literal: { type, preview },
  });
});

it("includes output visibility and active interpolations in the cell fingerprint", () => {
  expect(Cell.fingerprint('mo.sql("SELECT 1")')).not.toBe(
    Cell.fingerprint('mo.sql("SELECT 1", output=False)'),
  );
  expect(Cell.fingerprint('mo.sql(f"SELECT {x}, {{x}}")')).not.toBe(
    Cell.fingerprint('mo.sql(f"SELECT {{x}}, {x}")'),
  );
});

describe("describeSqlCell", () => {
  it("declares the SQL of a raw query cell as the whole cell", () => {
    expect(Cell.describeSqlCell("SELECT 1\nFROM t")).toEqual({
      language: "sql",
      manual: false,
      parameters: [],
      sql: {
        range: { start: { line: 0, character: 0 }, end: { line: 1, character: 6 } },
        quoted: null,
      },
    });
  });

  it("declares the string literal a mo.sql cell holds its SQL in", () => {
    expect(
      Cell.describeSqlCell(Cell.formatSqlCell("SELECT 1", "orders")),
    ).toMatchObject({
      language: "python",
      sql: { quoted: { quote: '"""', escapes: true, braces: true } },
    });
  });

  it("declares the literal of a parameter cell, unless it is None", () => {
    expect(Cell.describeSqlCell("threshold = 0.5  # share")).toEqual({
      language: "python",
      manual: false,
      parameters: [
        {
          name: "threshold",
          range: { start: { line: 0, character: 12 }, end: { line: 0, character: 15 } },
          literal: { kind: "number", value: 0.5, integer: false },
        },
      ],
      sql: null,
    });
    expect(Cell.describeSqlCell("region = 'EU'").parameters[0]?.literal).toEqual({
      kind: "text",
      value: "EU",
      quote: "'",
    });
    expect(Cell.describeSqlCell("limit = None").parameters).toEqual([]);
  });
});
