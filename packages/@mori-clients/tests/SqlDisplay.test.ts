import { describe, expect, it } from "vite-plus/test";
import * as SqlDisplay from "../src/SqlDisplay.ts";

describe("SQL cells", () => {
  it("writes a new query the way marimo's editor does", () => {
    expect(SqlDisplay.sql("SELECT * FROM orders")).toBe(
      '_df = mo.sql(\n    f"""\n    SELECT * FROM orders\n    """\n)',
    );
  });

  it("shows the query of a stock cell and keeps its arguments on edit", () => {
    const code = [
      "# Revenue by region",
      "revenue = mo.sql(",
      '    f"""',
      "    SELECT region, sum(amount)",
      "    FROM {orders}",
      "    GROUP BY region",
      '    """,',
      "    output=False,",
      "    engine=warehouse",
      ")",
    ].join("\n");

    const view = SqlDisplay.parse(code);
    expect(view).toEqual({
      kind: "sql",
      text: "SELECT region, sum(amount)\nFROM {orders}\nGROUP BY region",
      dataframe: "revenue",
      output: false,
      engine: "warehouse",
      comments: ["# Revenue by region"],
    });
    expect(SqlDisplay.format(view)).toBe(
      [
        "# Revenue by region",
        "revenue = mo.sql(",
        '    f"""',
        "    SELECT region, sum(amount)",
        "    FROM {orders}",
        "    GROUP BY region",
        '    """,',
        "    output=False,",
        "    engine=warehouse",
        ")",
      ].join("\n"),
    );
    expect(SqlDisplay.edit(code, "SELECT 1")).toContain(
      "output=False,\n    engine=warehouse",
    );
  });

  it("reads single-line and plain-string queries as f-string source", () => {
    expect(SqlDisplay.parse('_df = mo.sql(f"SELECT {x}")')).toMatchObject({
      kind: "sql",
      text: "SELECT {x}",
    });
    // A plain string has literal braces, which the f-string editor shows doubled.
    expect(SqlDisplay.parse("_df = mo.sql(\"SELECT '{}'\")")).toMatchObject({
      kind: "sql",
      text: "SELECT '{{}}'",
    });
  });

  it("round-trips triple quotes inside the query", () => {
    const code = SqlDisplay.sql('SELECT """quoted""" AS q');
    expect(code).toContain(String.raw`\"\"\"quoted\"\"\"`);
    expect(SqlDisplay.parse(code)).toMatchObject({ text: 'SELECT """quoted""" AS q' });
  });

  it("is stable across repeated parsing and formatting", () => {
    const code = SqlDisplay.sql("WITH t AS (SELECT 1)\nSELECT * FROM t", {
      dataframe: "result",
    });

    const once = SqlDisplay.format(SqlDisplay.parse(code));
    expect(once).toBe(code);
    expect(SqlDisplay.format(SqlDisplay.parse(once))).toBe(code);
  });

  it("leaves Python that only mentions mo.sql as Python", () => {
    for (const code of [
      'df = mo.sql(f"SELECT 1") if ready else None',
      'a = mo.sql(f"SELECT 1")\nb = mo.sql(f"SELECT 2")',
      'mo.sql(f"SELECT 1")',
      'df = mo.sql(f"SELECT 1")\nprint(df)',
    ]) {
      expect(SqlDisplay.parse(code)).toEqual({ kind: "python", text: code });
    }
  });

  it("classifies statements for grouping", () => {
    expect(SqlDisplay.statement("CREATE OR REPLACE TABLE t AS SELECT 1")).toBe("table");
    expect(SqlDisplay.statement("-- recent\nCREATE VIEW v AS SELECT 1")).toBe("view");
    expect(SqlDisplay.statement("with t as (select 1) select * from t")).toBe("query");
    expect(SqlDisplay.statement("INSERT INTO t VALUES (1)")).toBe("mutation");
    expect(SqlDisplay.looksLikeSql("x = 1")).toBe(false);
    expect(SqlDisplay.looksLikeSql("FROM orders SELECT total")).toBe(true);
    expect(SqlDisplay.looksLikeSql("from math import sqrt\nsqrt(2)")).toBe(false);
    expect(SqlDisplay.looksLikeSql("with open(path) as f:\n    f.read()")).toBe(false);
    expect(SqlDisplay.looksLikeSql("with t as (select 1) select * from t")).toBe(true);
  });
});

describe("Markdown cells", () => {
  it("shows the text of a stock cell and writes it back with its prefix", () => {
    const code = 'mo.md(r"""\n# Revenue\n\nBy **region**.\n""")';
    const view = SqlDisplay.parse(code);
    expect(view).toEqual({
      kind: "markdown",
      text: "# Revenue\n\nBy **region**.",
      prefix: "r",
    });
    expect(SqlDisplay.format(view)).toBe(code);
  });

  it("dedents indented Markdown and reads other quotes", () => {
    expect(
      SqlDisplay.parse("mo.md(\n    '''\n    ## Title\n    body\n    '''\n)"),
    ).toEqual({
      kind: "markdown",
      text: "## Title\nbody",
      prefix: "",
    });
  });

  it("switches delimiters when the text holds triple double quotes", () => {
    const code = SqlDisplay.markdown('Use """ to quote');
    expect(code).toBe("mo.md(r'''\nUse \"\"\" to quote\n''')");
    expect(SqlDisplay.parse(code)).toMatchObject({ text: 'Use """ to quote' });
  });

  it("leaves f-strings and expressions as Python", () => {
    for (const code of ['mo.md(f"# {title}")', 'mo.md("a") + mo.md("b")']) {
      expect(SqlDisplay.parse(code).kind).toBe("python");
    }
  });
});
