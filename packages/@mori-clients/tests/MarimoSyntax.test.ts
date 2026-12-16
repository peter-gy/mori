import { describe, expect, it } from "vite-plus/test";
import * as Syntax from "@mori/protocol/Syntax";
import * as MarimoSyntax from "../src/MarimoSyntax.ts";

describe("the marimo convention", () => {
  it("reads each literal of a cell that only assigns literals", () => {
    expect(
      MarimoSyntax.describe(
        '# Inputs\nyears = 1_000\nregion = "EU"  # sales\nlive = True',
      ).parameters,
    ).toEqual([
      {
        name: "years",
        range: { start: { line: 1, character: 8 }, end: { line: 1, character: 13 } },
        literal: { kind: "number", value: 1000, integer: true },
      },
      {
        name: "region",
        range: { start: { line: 2, character: 9 }, end: { line: 2, character: 13 } },
        literal: { kind: "text", value: "EU", quote: '"' },
      },
      {
        name: "live",
        range: { start: { line: 3, character: 7 }, end: { line: 3, character: 11 } },
        literal: { kind: "boolean", value: true, spelling: ["False", "True"] },
      },
    ]);
  });

  it("finds no parameters in a cell with any other statement or repeated name", () => {
    expect(MarimoSyntax.describe("growth = 0.08\nprint(growth)").parameters).toEqual(
      [],
    );
    expect(MarimoSyntax.describe("x = 2\nx = 8").parameters).toEqual([]);
    expect(MarimoSyntax.describe("limit = None").parameters).toEqual([]);
    expect(MarimoSyntax.describe("x = 9007199254740993").parameters).toEqual([]);
  });

  it("finds the SQL inside a mo.sql string literal", () => {
    const code = 'df = mo.sql(\n    f"""\n    SELECT 1\n    """\n)';

    expect(MarimoSyntax.describe(code)).toEqual({
      language: "python",
      manual: false,
      parameters: [],
      sql: {
        range: { start: { line: 1, character: 8 }, end: { line: 3, character: 4 } },
        quoted: { quote: '"""', escapes: true, braces: true },
      },
    });
    expect(MarimoSyntax.describe('mo.md(r"""# Notes""")').sql).toBeNull();
  });

  it("writes new SQL and Markdown cells the way marimo's editor does", () => {
    const code = MarimoSyntax.sql('SELECT """quoted""" AS q');
    expect(code).toBe(
      '_df = mo.sql(\n    f"""\n    SELECT \\"\\"\\"quoted\\"\\"\\" AS q\n    """\n)',
    );
    // The recognizer reads the writer's cell as SQL, with the quotes unescaped.
    const sql = MarimoSyntax.describe(code).sql;
    const at = sql === null ? undefined : Syntax.span(code, sql.range);
    expect(
      sql === null || at === undefined
        ? null
        : Syntax.decode(code.slice(at.start, at.end), sql.quoted).text.trim(),
    ).toBe('SELECT """quoted""" AS q');
    expect(MarimoSyntax.markdown('Use """ to quote')).toBe(
      "mo.md(r'''\nUse \"\"\" to quote\n''')",
    );
  });

  it("tells SQL a person typed from Python that opens with an SQL keyword", () => {
    expect(MarimoSyntax.looksLikeSql("x = 1")).toBe(false);
    expect(MarimoSyntax.looksLikeSql("FROM orders SELECT total")).toBe(true);
    expect(MarimoSyntax.looksLikeSql("-- recent\nCREATE VIEW v AS SELECT 1")).toBe(
      true,
    );
    expect(MarimoSyntax.looksLikeSql("from math import sqrt\nsqrt(2)")).toBe(false);
    expect(MarimoSyntax.looksLikeSql("with open(path) as f:\n    f.read()")).toBe(
      false,
    );
    expect(MarimoSyntax.looksLikeSql("with t as (select 1) select * from t")).toBe(
      true,
    );
  });
});
