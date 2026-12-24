import { describe, expect, it } from "vite-plus/test";
import * as Document from "@mori/core/Document";
import { Schemas } from "@mori/core/Protocol";
import * as Sql from "../src/SqlAnalysis.ts";
import { formatSqlCell } from "../src/SqlCell.ts";

describe("direct SQL dependencies", () => {
  it("splits DuckDB dollar strings and nested comments with UTF-16 spans", () => {
    const sql =
      "-- 😀\n SELECT $x$; FROM hidden$x$, 'it''s;fine'; /* /* nested */ ; */ SELECT * FROM raw.orders";

    const [a, b] = Sql.splitStatements(sql, "duckdb");
    expect(a.start).toBe(sql.indexOf("SELECT"));
    expect(b.sql).toBe("SELECT * FROM raw.orders");
    expect(sql.slice(b.start, b.end)).toBe(b.sql);
    expect(Sql.analyzeCell(sql, "duckdb").refs).toEqual(["raw.orders"]);
  });
  it("keeps nested CTE names local and reads quoted relations and foreign keys", () => {
    const sql =
      "WITH RECURSIVE chain(x) AS (SELECT x FROM [base table] UNION ALL SELECT x FROM chain) SELECT * FROM chain JOIN (WITH z AS (SELECT * FROM `b`) SELECT * FROM z) sub ON 1 JOIN z ON 1";

    expect(Sql.analyzeCell(sql, "sqlite").refs).toEqual(['"base table"', "b", "z"]);
    expect(
      Sql.analyzeCell(
        'CREATE TEMP TABLE IF NOT EXISTS x (y REFERENCES main."a.b"(id))',
        "sqlite",
      ),
    ).toMatchObject({
      defs: ["x"],
      refs: ['main."a.b"'],
      statementKind: "table",
      mutating: false,
    });
  });
  it("keeps SQLite trigger bodies together across internal semicolons", () => {
    const sql =
      "CREATE TRIGGER log AFTER UPDATE ON t BEGIN INSERT INTO history VALUES (CASE WHEN new.x>0 THEN 1 ELSE 0 END); UPDATE stats SET n=n+1; END; SELECT 42";

    expect(Sql.splitStatements(sql, "sqlite").map((s) => s.sql)).toEqual([
      sql.slice(0, sql.indexOf("; SELECT")),
      "SELECT 42",
    ]);
  });
  it("keeps a relation created by an earlier statement local to its cell", () => {
    expect(
      Sql.analyzeCell(
        "CREATE TEMP TABLE t AS SELECT * FROM src; INSERT INTO t VALUES (1); SELECT * FROM t",
        "sqlite",
      ),
    ).toMatchObject({ defs: ["t"], refs: ["src"] });
  });
  it("tracks writes, comma joins, nested selects, and query assignments", () => {
    expect(
      Sql.analyzeCell(
        formatSqlCell(
          "INSERT INTO dst(id) SELECT a.id FROM a,b WHERE EXISTS (SELECT 1 FROM c)",
          "task",
        ),
      ),
    ).toMatchObject({
      defs: ["task"],
      refs: ["dst", "a", "b", "c"],
      writes: ["dst"],
      statementKind: "dml",
    });
    expect(
      Sql.analyzeCell("DELETE FROM a USING b WHERE a.id=b.id; UPDATE c SET n=1").refs,
    ).toEqual(["a", "b", "c"]);
    expect(
      Sql.analyzeCell(
        "CREATE OR REPLACE VIEW v AS WITH a AS (SELECT * FROM b) SELECT * FROM a",
      ).refs,
    ).toEqual(["b"]);
  });
  it("resolves qualified and unqualified names and diagnoses dependency cycles", () => {
    const code = [
      "CREATE VIEW raw.a AS SELECT * FROM b",
      "CREATE VIEW b AS SELECT * FROM raw.a",
      "SELECT * FROM a",
    ];

    const doc = Document.make({
      notebookId: Schemas.NotebookId.make("sql"),
      cells: code.map((code, i) => ({ id: Schemas.CellId.make(String(i)), code })),
    });

    const graph = Sql.analyzeDocument(doc, "duckdb");
    expect(graph["0"].parents).toEqual(["1"]);
    expect(graph["1"].parents).toEqual(["0"]);
    expect(graph["2"].parents).toEqual(["0"]);
    expect(graph["0"].diagnostics[0].kind).toBe("cycle-dependencies");
    expect(graph["2"].diagnostics).toEqual([]);
  });
  it("reads a relation under the name its cell binds, however it is spelled", () => {
    const doc = Document.make({
      notebookId: Schemas.NotebookId.make("sql"),
      cells: [
        { id: Schemas.CellId.make("made"), code: "CREATE TABLE t(x INTEGER)" },
        { id: Schemas.CellId.make("staged"), code: "CREATE TEMP TABLE s(x INTEGER)" },
        {
          id: Schemas.CellId.make("schema"),
          code: "CREATE TABLE shop.orders(x INTEGER)",
        },
        {
          id: Schemas.CellId.make("reader"),
          code: "SELECT * FROM main.T JOIN temp.s USING (x) JOIN orders USING (x) JOIN other.t USING (x)",
        },
      ],
    });

    expect(Sql.analyzeDocument(doc, "duckdb").reader).toMatchObject({
      parents: ["made", "staged", "schema"],
      refs: ["t", "s", "shop.orders", "other.t"],
    });
  });
  it("maps syntax diagnostics to the wrapper's UTF-16 editor columns", () => {
    const code = formatSqlCell("SELECT '😀', (", "q");
    expect(Sql.analyzeCell(code).diagnostics[0].range).toEqual({
      start: { line: 2, character: 17 },
      end: { line: 2, character: 18 },
    });
    expect(Sql.analyzeCell("SELECT /* unfinished").diagnostics[0].message).toContain(
      "Unterminated",
    );
  });
});

it("distinguishes expression FROM from relation reads and finds scalar subqueries", () => {
  const sql =
    "SELECT a IS DISTINCT FROM b, EXTRACT(year FROM stamp), TRIM(both 'x' FROM name), COALESCE((SELECT n FROM sub),0) FROM rows";

  expect(Sql.analyzeCell(sql, "duckdb").refs).toEqual(["sub", "rows"]);
});

it.each([
  "SUMMARIZE t",
  "DESCRIBE t",
  "SHOW TABLES",
  "PIVOT t ON a USING sum(b)",
  "UNPIVOT t ON a,b INTO NAME col VALUE val",
  "PRAGMA version",
  "CALL pragma_version()",
  "WITH t AS (SELECT 1 AS n) SELECT n FROM t",
  "WITH t AS (SELECT 1 AS n) SUMMARIZE t",
  "WITH t AS (SELECT 1 AS n) PIVOT t ON n",
])("classifies %s as a DuckDB read", (sql) => {
  expect(Sql.analyzeCell(sql, "duckdb")).toMatchObject({
    statementKind: "select",
    mutating: false,
  });
});

it("tracks TRUNCATE with and without TABLE", () => {
  for (const sql of ["TRUNCATE raw.t", "TRUNCATE TABLE raw.t"]) {
    expect(Sql.analyzeCell(sql, "duckdb")).toMatchObject({
      refs: ["raw.t"],
      writes: ["raw.t"],
      mutating: true,
    });
  }
});

it("keeps DuckDB escape strings intact across quote and statement delimiters", () => {
  const sql = String.raw`SELECT E'it\'s; FROM hidden'; SELECT * FROM visible`;
  expect(Sql.splitStatements(sql, "duckdb").map((s) => s.sql)).toEqual([
    String.raw`SELECT E'it\'s; FROM hidden'`,
    "SELECT * FROM visible",
  ]);
  expect(Sql.analyzeCell(sql, "duckdb")).toMatchObject({
    refs: ["visible"],
    diagnostics: [],
  });
});

it("orders a table replacement after its definition and preserves the consumer edge", () => {
  const doc = Document.make({
    notebookId: Schemas.NotebookId.make("db"),
    cells: [
      { id: Schemas.CellId.make("owner"), code: "CREATE TABLE t(i INT)" },
      {
        id: Schemas.CellId.make("replace"),
        code: "CREATE OR REPLACE TABLE t AS SELECT 2 AS i",
      },
      { id: Schemas.CellId.make("read"), code: "SELECT i FROM t" },
    ],
  });

  const graph = Sql.analyzeDocument(doc, "duckdb");
  expect(graph.replace).toMatchObject({
    parents: ["owner"],
    refs: ["t"],
    defs: [],
    diagnostics: [],
  });
  expect(graph.read.parents).toEqual(["owner"]);
});

it.each([
  ["CREATE TEMP TABLE t(x); INSERT INTO t VALUES (1)", false],
  ["CREATE TABLE t(x); INSERT INTO t VALUES (1)", true],
  ["CREATE TEMP TABLE t(x); INSERT INTO main.t VALUES (1)", true],
  ["INSERT INTO t VALUES (1)", true],
])("decides whether `%s` changes anything persistent", (sql, mutating) => {
  expect(Sql.analyzeCell(sql, "sqlite").mutating).toBe(mutating);
});
