import { describe, expect, it } from "vite-plus/test";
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
});
