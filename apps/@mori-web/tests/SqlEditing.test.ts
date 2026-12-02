import type * as Sql from "@mori/protocol/Sql";
import type * as Snapshot from "@mori/view/Snapshot";
import { describe, expect, it } from "vite-plus/test";
import {
  selectedSql,
  suggestions,
  toggleComments,
} from "../src/views/notebook/sqlEditing.ts";

type Dialect = "duckdb" | "sqlite";
const relation = (
  schema: string,
  name: string,
  ...columns: Array<string>
): Sql.Relation => ({
  schema,
  name,
  cell: null,
  kind: "table",
  definition: "",
  reference: `"${schema}"."${name}"`,
  columns: columns.map((name) => ({ name, type: "INTEGER" })),
});

const catalog = (dialect: Dialect): Sql.Catalog => ({
  dialect,
  version: "",
  schemas: ["main", "temp"],
  relations: [
    relation("main", "events", "event_id", "event_total"),
    relation("main", "people", "person_id", "name"),
    relation("main", "shadowed", "old_column"),
    relation("temp", "shadowed", "new_column"),
  ],
});

/** A cell that is SQL throughout. */
const raw: Snapshot.SqlFrame = { head: "", tail: "", quoted: null };

/** The frame of SQL inside a marimo string literal from `open` to `close`. */
const literal = (
  code: string,
  open: string,
  close: string,
  quoted: NonNullable<Snapshot.SqlFrame["quoted"]>,
): Snapshot.SqlFrame => ({
  head: code.slice(0, code.indexOf(open) + open.length),
  tail: code.slice(code.lastIndexOf(close)),
  quoted,
});

function complete(dialect: Dialect, marked: string, frame = raw) {
  const caret = marked.indexOf("¦");
  return suggestions(
    marked.replace("¦", ""),
    frame,
    caret,
    catalog(dialect),
    ["threshold"],
    true,
  );
}

const choices = (dialect: Dialect, marked: string) =>
  complete(dialect, marked)?.choices.map(({ text }) => text);

describe.each(["duckdb", "sqlite"] as const)("%s SQL editing", (dialect) => {
  it("completes a chained CTE relation at a comma and resolves its renamed columns", () => {
    const ctes =
      'WITH seed("net revenue", event_id) AS (SELECT event_total, event_id FROM events), ' +
      'summary AS (SELECT s."net revenue" AS "net total", s.event_id FROM seed s) ';
    expect(choices(dialect, ctes + "SELECT * FROM people, sum¦")).toContain("summary");
    expect(choices(dialect, ctes + 'SELECT s."net¦" FROM summary AS s')).toEqual([
      '"net total"',
    ]);
    expect(choices(dialect, ctes + "SELECT s.ev¦ FROM summary s")).toEqual([
      "event_id",
    ]);
    expect(choices(dialect, ctes + "SELECT summary.ev¦ FROM summary s")).toEqual([]);
  });

  it("finds the innermost query and respects CTE and relation alias shadowing", () => {
    const sql =
      "WITH recent AS (SELECT 1 AS outer_value) " +
      "SELECT * FROM recent AS r WHERE EXISTS (" +
      "WITH recent AS (SELECT 2 AS inner_value) " +
      "SELECT r.¦ FROM recent AS r)";
    expect(choices(dialect, sql)).toEqual(["inner_value"]);
    expect(choices(dialect, sql.replace("r.¦", "r.ou¦"))).toEqual([]);
    expect(
      choices(
        dialect,
        "SELECT * FROM events e WHERE EXISTS (SELECT e.ev¦ FROM people p)",
      ),
    ).toEqual(["event_id", "event_total"]);
    expect(
      choices(
        dialect,
        "WITH recent AS (SELECT 1 AS total) SELECT * FROM recent; SELECT * FROM rec¦",
      ),
    ).toEqual([]);
  });

  it("carries declared columns through wildcards with indeterminate output widths", () => {
    const sql =
      'WITH seed("net sales") AS (VALUES (42)), next AS (SELECT * FROM seed) ' +
      "SELECT d.¦ FROM (SELECT n.* FROM next AS n) AS d";
    expect(choices(dialect, sql)).toEqual(['"net sales"']);
  });

  it("resolves a WITH query in a view definition", () => {
    const sql =
      "CREATE VIEW summary AS WITH totals AS (SELECT 42 AS net_amount) SELECT t.net¦ FROM totals t";
    expect(choices(dialect, sql)).toEqual(["net_amount"]);
  });

  it("follows nested derived tables with named projections and known wildcards", () => {
    const sql =
      'SELECT "outer.query".¦ FROM (' +
      'SELECT q.*, sum(q.event_total) "earned ""today""" FROM (' +
      "SELECT event_id, event_total FROM events) AS q GROUP BY q.event_id, q.event_total" +
      ') AS "outer.query"';
    expect(choices(dialect, sql)).toEqual([
      "event_id",
      "event_total",
      '"earned ""today"""',
    ]);
    expect(
      choices(
        dialect,
        'SELECT "outer.query"."earned ""t¦oday"""' + sql.slice(sql.indexOf(" FROM ")),
      ),
    ).toEqual(['"earned ""today"""']);
  });

  it("keeps the quotes of relation and column names declared as identifiers", () => {
    expect(
      choices(
        dialect,
        'WITH "references"("between") AS (SELECT 42) SELECT * FROM ref¦',
      ),
    ).toEqual(['"references"']);
    expect(
      choices(
        dialect,
        'WITH "references"("between") AS (SELECT 42) SELECT q.bet¦ FROM "references" q',
      ),
    ).toEqual(['"between"']);
  });

  it("isolates compound branches and uses the first projection to name the result", () => {
    expect(
      choices(
        dialect,
        "SELECT d.fi¦ FROM (SELECT 1 AS first_name UNION ALL SELECT 2 AS second_name) d",
      ),
    ).toEqual(["first_name"]);
    expect(
      choices(
        dialect,
        "SELECT event_id FROM events e UNION ALL SELECT e.ev¦ FROM people p",
      ),
    ).toEqual([]);
  });

  it("offers known names beside indeterminate expressions and wildcards", () => {
    expect(
      choices(
        dialect,
        "SELECT d.¦ FROM (SELECT 2 + 3, *, 4 AS named FROM unknown_source) d",
      ),
    ).toEqual(["named"]);
    expect(
      choices(
        dialect,
        "SELECT d.¦ FROM (SELECT event_id COLLATE nocase FROM events) d",
      ),
    ).toEqual([]);
    expect(choices(dialect, "SELECT d.¦ FROM (SELECT 1 AS same, 2 AS same) d")).toEqual(
      [],
    );
  });

  it("completes temporary names ahead of a shadowed physical relation", () => {
    expect(choices(dialect, "SELECT s.¦ FROM shadowed s")).toEqual(["new_column"]);
    expect(choices(dialect, "SELECT s.¦ FROM main.shadowed s")).toEqual(["old_column"]);
    expect(
      choices(
        dialect,
        "WITH shadowed AS (SELECT 1 AS local_column) SELECT s.¦ FROM shadowed s",
      ),
    ).toEqual(["local_column"]);
    expect(
      choices(
        dialect,
        "WITH shadowed AS (SELECT 1 AS local_column) SELECT * FROM sha¦",
      ),
    ).toEqual(["shadowed"]);
  });

  it("ignores keywords and statement separators in literals and comments", () => {
    expect(complete(dialect, "SELECT 'FROM e.¦' FROM events e")).toBeUndefined();
    expect(complete(dialect, "SELECT 1 -- e.¦\nFROM events e")).toBeUndefined();
    expect(complete(dialect, "SELECT 1 /* e.¦ */ FROM events e")).toBeUndefined();
    expect(
      choices(dialect, "SELECT 'FROM; q.', e.ev¦ /* FROM people */ FROM events e"),
    ).toEqual(["event_id", "event_total"]);
  });

  it("replaces a quoted token in generated source and keeps the wrapper outside edits", () => {
    const marked =
      'result = mo.sql(\n    f"""\n    WITH q("net sales") AS (SELECT 42)\n    SELECT q."ne¦t" FROM q\n    """\n)';
    const code = marked.replace("¦", "");
    const frame = literal(code, 'f"""', '"""', {
      quote: '"""',
      escapes: true,
      braces: true,
    });
    const options = complete(dialect, marked, frame);
    expect(options?.choices).toEqual([
      { label: "net sales", detail: "q", text: '"net sales"' },
    ]);
    if (!options) {
      throw new Error("Expected completion");
    }
    expect(code.slice(options.from, options.to)).toBe('"net"');
    expect(
      selectedSql(code, frame, code.indexOf("WITH"), code.indexOf('\n    """\n)')),
    ).toBe('WITH q("net sales") AS (SELECT 42)\n    SELECT q."net" FROM q');
    expect(selectedSql(code, frame, 0, code.length)).toBe("");
    expect(toggleComments(code, frame, 0, code.length)).toBeUndefined();
  });
});

it("recognizes SQLite bracket and escaped backtick identifiers", () => {
  const sql =
    "WITH [ranked rows]([quoted column]) AS (SELECT 1) SELECT `q``q`.[quo¦] FROM [ranked rows] `q``q`";
  expect(choices("sqlite", sql)).toEqual(['"quoted column"']);
});

it("escapes an inserted identifier for the generated Python string", () => {
  const marked = String.raw`result = mo.sql(f"WITH q(\"{{net}} sales\") AS (SELECT 42) SELECT q.\"{{n¦\" FROM q")`;
  const options = complete(
    "duckdb",
    marked,
    literal(marked.replace("¦", ""), 'f"', '")', {
      quote: '"',
      escapes: true,
      braces: true,
    }),
  );
  expect(options?.choices.map(({ text }) => text)).toEqual([
    String.raw`\"{{net}} sales\"`,
  ]);
  expect(marked.replace("¦", "").slice(options?.from, options?.to)).toBe(
    String.raw`\"{{n\"`,
  );
});

it("resolves catalog paths with quoted database and schema names", () => {
  const db = catalog("duckdb");
  const stored = {
    ...relation("archive.2024.data team", "totals", "historical_total"),
    reference: '"archive.2024"."data team"."totals"',
  };
  const current = { ...db, relations: [...db.relations, stored] };
  const suggest = (marked: string) =>
    suggestions(
      marked.replace("¦", ""),
      raw,
      marked.indexOf("¦"),
      current,
      [],
      true,
    )?.choices.map(({ text }) => text);
  expect(suggest('SELECT * FROM "archive.2024"."data team".to¦')).toEqual(["totals"]);
  expect(suggest('SELECT t.hist¦ FROM "archive.2024"."data team".totals t')).toEqual([
    "historical_total",
  ]);
  expect(suggest('SELECT t.hist¦ FROM "other"."data team".totals t')).toEqual([]);
});

it("uses alias column lists and the preceding lateral sources in DuckDB", () => {
  expect(
    choices(
      "duckdb",
      'SELECT d.¦ FROM (SELECT event_id, event_total FROM events) AS d("other id")',
    ),
  ).toEqual(['"other id"', "event_total"]);
  expect(choices("duckdb", "SELECT * FROM events e, LATERAL (SELECT e.ev¦) d")).toEqual(
    ["event_id", "event_total"],
  );
  expect(choices("sqlite", "SELECT * FROM events e, (SELECT e.ev¦) d")).toEqual([]);
});

it("uses each dialect's CTE declaration visibility", () => {
  const forward =
    "WITH early AS (SELECT l.¦ FROM late l), late AS (SELECT 1 AS later) SELECT * FROM early";
  expect(choices("sqlite", forward)).toEqual(["later"]);
  expect(choices("duckdb", forward)).toEqual([]);
  const recursive =
    "WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT nums.¦ FROM nums) SELECT * FROM nums";
  expect(choices("sqlite", recursive)).toEqual(["n"]);
  expect(choices("duckdb", recursive)).toEqual(["n"]);
});
