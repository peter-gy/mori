import * as DuckDB from "@duckdb/node-api";
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import type * as Relations from "@mori/protocol/Relations";
import { Relation, Result } from "@mori/protocol/Relations";
import { Catalog, SelectionQuery } from "@mori/protocol/Sql";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { data, interrupted, setup, snapshot } from "./host.ts";

const auth = { authorization: "Bearer local-sql" };

type Sql = Awaited<ReturnType<typeof setup>>;

async function relations(s: Sql) {
  const response = await fetch(
    `${s.url}/notebooks/${s.handle.id}/events?kinds=mori.relation`,
    { headers: auth },
  );
  expect(response.status).toBe(200);
  if (!response.body) {
    throw new Error("Expected a notebook event stream");
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  try {
    while (!text.includes("event: ready")) {
      const chunk = await reader.read();
      if (chunk.done) {
        throw new Error("The notebook event stream ended before ready");
      }
      text += chunk.value;
    }
    return text.split("\n\n").flatMap((event) => {
      if (!event.includes("event: mori.relation\n")) {
        return [];
      }
      const body = event
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice(6);
      if (!body) {
        throw new Error("Expected relation data");
      }
      return [
        Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ "mori.relation": Relation })),
        )(body)["mori.relation"],
      ];
    });
  } finally {
    await reader.cancel();
  }
}

async function forCell(s: Sql, id: string) {
  const state = await snapshot(s.notebook);
  const execution = state.executions.find((item) => item.cell_id === id);
  const relation = (await relations(s)).find(
    (item) => item.execution_id === execution?.id,
  );
  if (!relation) {
    throw new Error(`Cell ${id} has no retained relation`);
  }
  expect(state.outputs.find((item) => item.execution_id === execution?.id)?.id).toBe(
    relation.id,
  );
  return relation;
}

function request(
  s: Sql,
  relation: Relations.Relation,
  query: Relations.Query,
  revision = relation.revision,
) {
  return fetch(
    `${s.url}/notebooks/${s.handle.id}/executions/${relation.execution_id}/relation/query`,
    {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ revision, query }),
    },
  );
}

async function read(s: Sql, relation: Relations.Relation, query: Relations.Query) {
  const response = await request(s, relation, query);
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return Schema.decodeUnknownSync(Result)(body);
}

function exportRequest(
  s: Sql,
  relation: Relations.Relation,
  selection: Relations.ExportSelection,
  revision = relation.revision,
) {
  return fetch(
    `${s.url}/notebooks/${s.handle.id}/executions/${relation.execution_id}/relation/export`,
    {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ revision, format: "parquet", selection }),
    },
  );
}

async function parquet(s: Sql, response: Response) {
  if (!response.ok) {
    throw new Error(
      `Parquet export returned ${response.status}: ${await response.text()}`,
    );
  }
  expect(response.headers.get("content-type")).toBe("application/vnd.apache.parquet");
  const bytes = Buffer.from(await response.arrayBuffer());
  expect(bytes.length).toBe(Number(response.headers.get("content-length")));
  const path = Path.join(Path.dirname(s.path), "export.parquet");
  await Fs.writeFile(path, bytes);
  return path;
}

// Each case starts a real SQL host and engine, about a second locally and several
// seconds on a two-core CI runner.
describe.each(["duckdb", "sqlite"] as const)(
  "%s retained results",
  { timeout: 20_000 },
  (engine) => {
    it("exports the filtered and projected result with native values beyond the visible page", async () => {
      const s = await setup(engine);
      const duck = await DuckDB.DuckDBInstance.create();
      try {
        const blob = engine === "duckdb" ? "from_hex('00FF')" : "X'00FF'";
        await s.add(
          "exported",
          `
        WITH RECURSIVE items(i) AS (
          SELECT 0 UNION ALL SELECT i + 1 FROM items WHERE i < 2600
        )
        SELECT i AS position, 9223372036854770000+i AS "joined""name",
          CASE WHEN i % 4 = 0 THEN NULL ELSE '' END AS "joined""name",
          ${blob} AS "c0",
          CASE WHEN i % 2 = 0 THEN 'match' ELSE 'other' END AS term
        FROM items
      `,
        );
        expect(await s.run("exported")).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const relation = await forCell(s, "exported");
        const db = await duck.connect();
        try {
          const selection: Relations.ExportSelection = {
            columns: [2, 1, 3],
            sort: [{ column: 0, direction: "desc" }],
            search: "MATCH",
            filters: [{ column: 0, op: "gte", value: "4" }],
          };
          const file = await parquet(s, await exportRequest(s, relation, selection));
          const result = await db.run("SELECT * FROM read_parquet(?)", [file]);
          const rows = await result.getRows();
          expect(result.columnNames()).toEqual(['joined"name', 'joined"name_1', "c0"]);
          expect(result.columnTypes().map(String)).toEqual([
            "VARCHAR",
            "BIGINT",
            "BLOB",
          ]);
          expect(rows).toHaveLength(1299);
          expect(rows.map((row) => row[1])).toEqual(
            Array.from(
              { length: 1299 },
              (_, i) => 9_223_372_036_854_772_600n - 2n * BigInt(i),
            ),
          );
          expect(rows[0]).toEqual([
            null,
            9_223_372_036_854_772_600n,
            DuckDB.blobValue(Buffer.from([0, 255])),
          ]);
          expect(rows[1][0]).toBe("");

          const empty = await parquet(
            s,
            await exportRequest(s, relation, {
              ...selection,
              filters: [{ column: 0, op: "gt", value: "2600" }],
            }),
          );
          const emptyResult = await db.run("SELECT * FROM read_parquet(?)", [empty]);
          expect(emptyResult.columnNames()).toEqual(result.columnNames());
          expect(emptyResult.columnTypes().map(String)).toEqual([
            "VARCHAR",
            "BIGINT",
            "BLOB",
          ]);
          expect(await emptyResult.getRows()).toEqual([]);
        } finally {
          db.closeSync();
        }
      } finally {
        duck.closeSync();
        await s.close();
      }
    });

    it("rejects a stale revision and invalid selection before sending Parquet bytes", async () => {
      const s = await setup(engine);
      try {
        await s.add("exported", "SELECT 1 AS value");
        expect(await s.run("exported")).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const relation = await forCell(s, "exported");
        const stale = await exportRequest(s, relation, {}, "stale");
        expect(stale.status).toBe(412);
        expect(await stale.json()).toMatchObject({ revision: relation.revision });
        const invalid = await exportRequest(s, relation, { columns: [0, 0] });
        expect(invalid.status).toBe(400);
        expect(invalid.headers.get("content-type")).toBe("application/problem+json");
        await invalid.body?.cancel();
      } finally {
        await s.close();
      }
    });

    it("splits a floating-point range into histogram bins with readable edges", async () => {
      const s = await setup(engine);
      try {
        const double = engine === "duckdb" ? "DOUBLE" : "REAL";
        await s.add(
          "minutes",
          `SELECT CAST(2 AS ${double}) AS minutes UNION ALL SELECT 40.13 UNION ALL SELECT 129.1`,
        );
        expect(await s.run("minutes")).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const relation = await forCell(s, "minutes");
        const profile = await read(s, relation, { kind: "profile", column: 0 });
        const bins = profile.kind === "profile" ? (profile.bins ?? []) : [];
        // The first edge is the column's minimum in the engine's own spelling.
        expect(bins.map(({ low }) => low).slice(1)).toEqual([
          "14.71",
          "27.42",
          "40.13",
          "52.84",
          "65.55",
          "78.26",
          "90.97",
          "103.68",
          "116.39",
        ]);
        expect(bins.reduce((sum, { count }) => sum + count, 0)).toBe(3);
        expect(bins[3]).toMatchObject({ low: "40.13", count: 1 });
      } finally {
        await s.close();
      }
    });

    it("queries stable pages and profiles with duplicate column names, exact integers, blobs, and nulls", async () => {
      const s = await setup(engine);
      try {
        const source = "WITH items(i) AS (VALUES (0),(1),(2),(3)) SELECT ";
        const blob = engine === "duckdb" ? "from_hex('00FF')" : "X'00FF'";
        await s.add(
          "query",
          source +
            `9223372036854775804+i AS v, i%2 AS v, CASE WHEN i=0 THEN NULL WHEN i=1 THEN '' ELSE 'Résumé' END AS name, ${blob} AS bytes FROM items ORDER BY i DESC`,
        );
        expect(await s.run("query")).toMatchObject({ outcome: { kind: "succeeded" } });
        const relation = await forCell(s, "query");
        expect(relation.rows).toBe(4);
        expect(relation.columns.map(({ name }) => name)).toEqual([
          "v",
          "v",
          "name",
          "bytes",
        ]);
        expect(relation.columns[0].type).toBe(
          engine === "duckdb" ? "BIGINT" : "INTEGER",
        );
        expect(
          await read(s, relation, {
            kind: "page",
            offset: 0,
            limit: 1,
            columns: [3, 0],
          }),
        ).toEqual({
          kind: "page",
          total: 4,
          offset: 0,
          rows: [["0x00ff", "9223372036854775807"]],
        });
        expect(
          await read(s, relation, {
            kind: "page",
            offset: 1,
            limit: 2,
            columns: [2, 0],
            sort: [{ column: 1, direction: "asc" }],
          }),
        ).toEqual({
          kind: "page",
          total: 4,
          offset: 1,
          rows: [
            [null, "9223372036854775804"],
            ["Résumé", "9223372036854775807"],
          ],
        });
        expect(
          await read(s, relation, {
            kind: "page",
            offset: 0,
            limit: 10,
            columns: [0],
            search: "RÉSUMÉ",
            filters: [{ column: 0, op: "lt", value: "9223372036854775806.5" }],
          }),
        ).toMatchObject({ total: 1, rows: [["9223372036854775806"]] });
        expect(await read(s, relation, { kind: "profile", column: 2 })).toMatchObject({
          kind: "profile",
          total: 4,
          distinct: 2,
          nulls: 1,
          min: "",
          max: "Résumé",
          top: [
            { value: "Résumé", count: 2 },
            { value: "", count: 1 },
          ],
        });
        expect(
          await read(s, relation, {
            kind: "profile",
            column: 0,
            filters: [{ column: 2, op: "not_null" }],
          }),
        ).toMatchObject({
          total: 3,
          distinct: 3,
          nulls: 0,
          min: "9223372036854775805",
          max: "9223372036854775807",
          bins: [
            { low: "9223372036854775805", high: "9223372036854775806", count: 1 },
            { low: "9223372036854775806", high: "9223372036854775807", count: 2 },
          ],
        });
        expect(
          (await request(s, relation, { kind: "page", offset: 0, limit: 1001 })).status,
        ).toBe(400);
        expect(
          (await request(s, relation, { kind: "page", offset: 0, limit: 1 }, "stale"))
            .status,
        ).toBe(412);
      } finally {
        await s.close();
      }
    });

    it("ends a page at the byte budget and resumes at the next offset", async () => {
      const s = await setup(engine);
      try {
        await s.add(
          "wide",
          engine === "duckdb"
            ? "SELECT i, repeat('x', 500000) AS cell FROM range(10) AS items(i)"
            : "WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items WHERE i<9) SELECT i, replace(hex(zeroblob(250000)), '0', 'x') AS cell FROM items",
        );
        expect(await s.run("wide")).toMatchObject({ outcome: { kind: "succeeded" } });
        const relation = await forCell(s, "wide");
        for (const encoding of [undefined, "json"] as const) {
          const query = {
            kind: "page",
            offset: 0,
            limit: 10,
            columns: [0, 1],
            ...(encoding && { encoding }),
          } as const;
          const first = await read(s, relation, query);
          if (first.kind !== "page") {
            throw new Error("Expected a page");
          }
          expect(first.total).toBe(10);
          expect(first.rows.map(([i]) => i)).toEqual([
            "0",
            "1",
            "2",
            "3",
            "4",
            "5",
            "6",
            "7",
          ]);
          expect(await read(s, relation, { ...query, offset: 8 })).toMatchObject({
            offset: 8,
            total: 10,
            rows: [
              ["8", expect.any(String)],
              ["9", expect.any(String)],
            ],
          });
        }
      } finally {
        await s.close();
      }
    });

    it("retains the first million rows of an endless result and labels it truncated", async () => {
      const s = await setup(engine);
      try {
        await s.add(
          "endless",
          engine === "duckdb"
            ? "SELECT i FROM range(10000000000) AS items(i)"
            : "WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items) SELECT i FROM items",
        );
        expect(await s.run("endless")).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const relation = await forCell(s, "endless");
        expect(relation).toMatchObject({ rows: 1_000_000, truncated: true });
        expect(
          await read(s, relation, {
            kind: "page",
            offset: 999_999,
            limit: 10,
            filters: [{ column: 0, op: "gte", value: "0" }],
          }),
        ).toEqual({
          kind: "page",
          offset: 999_999,
          total: 1_000_000,
          rows: [["999999"]],
        });
        const state = await snapshot(s.notebook);
        const execution = state.executions.find((item) => item.cell_id === "endless");
        expect(
          JSON.stringify(
            state.outputs.find((item) => item.execution_id === execution?.id),
          ),
        ).toContain("First 1,000,000 rows of a larger result");
      } finally {
        await s.close();
      }
    }, 30_000);

    it("browses the catalog and pages a retained result while a cell runs", async () => {
      const s = await setup(engine);
      const stream = s.notebook.events({ kinds: ["execution"] });
      try {
        await s.add("done", "SELECT 42 AS answer");
        expect(await s.run("done")).toMatchObject({ outcome: { kind: "succeeded" } });
        const completed = await forCell(s, "done");

        await s.add(
          "slow",
          engine === "duckdb"
            ? "SELECT sum(a.i * b.i) FROM range(1000000) a(i), range(1000000) b(i)"
            : "WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items WHERE i<10000000000) SELECT sum(i) FROM items",
        );
        const running = Promise.withResolvers<void>();
        let finished = false;
        stream.subscribe((event) => {
          if (event.event !== "execution" || event.data.execution.cell_id !== "slow") {
            return;
          }
          if (event.data.execution.state.status === "running") {
            running.resolve();
          }
          if (event.data.execution.state.status === "completed") {
            finished = true;
          }
        }, running.reject);
        const submitted = data(await s.notebook.run({ cells: [{ id: "slow" }] }));
        await running.promise;

        const endpoint = `${s.url}/notebooks/${s.handle.id}/sql/catalog`;
        const listed = await fetch(endpoint, { headers: auth });
        expect(listed.status).toBe(200);
        const table = Schema.decodeUnknownSync(Catalog)(
          await listed.json(),
        ).relations.find(
          ({ name }) => name === (engine === "duckdb" ? "orders" : "papers"),
        );
        if (!table?.revision) {
          throw new Error("Expected a queryable catalog table");
        }
        const browsed = await fetch(endpoint + "/query", {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({
            reference: table.reference,
            revision: table.revision,
            query: { kind: "page", offset: 0, limit: 5 },
          }),
        });
        const page = Schema.decodeUnknownSync(Result)(await browsed.json());
        expect(browsed.status).toBe(200);
        expect(page).toMatchObject({ kind: "page", offset: 0 });
        expect(page.kind === "page" && page.rows.length).toBeGreaterThan(0);
        expect(await read(s, completed, { kind: "profile", column: 0 })).toMatchObject({
          total: 1,
          min: "42",
        });
        expect(finished).toBe(false);

        data(await s.notebook.cancel({ runId: submitted.id }));
        expect((await s.finish(submitted.id))?.state).toMatchObject({
          outcome: { kind: "cancelled" },
        });
      } finally {
        stream.close();
        await s.close();
      }
    }, 30_000);

    it("keeps a completed relation readable after cancelling an execution", async () => {
      const s = await setup(engine);
      try {
        await s.add("done", "SELECT 42 AS answer");
        expect(await s.run("done")).toMatchObject({ outcome: { kind: "succeeded" } });
        const completed = await forCell(s, "done");
        await interrupted(
          s,
          engine === "duckdb"
            ? "SELECT sum(a.i * b.i) FROM range(1000000) a(i), range(1000000) b(i)"
            : "WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items WHERE i<10000000000) SELECT sum(i) FROM items",
          "cancel",
        );
        expect(
          await read(s, completed, { kind: "page", offset: 0, limit: 1 }),
        ).toMatchObject({
          total: 1,
          rows: [["42"]],
        });
      } finally {
        await s.close();
      }
    }, 20_000);

    it("retains catalog table and view rows and executes RETURNING once", async () => {
      const s = await setup(engine, { readWrite: true });
      try {
        const original = await snapshot(s.notebook);
        const [table, view] = original.cells.filter((item) =>
          (engine === "duckdb"
            ? ["raw__orders", "analytics__executive_kpis"]
            : ["papers", "paper_metrics"]
          ).includes(item.name ?? ""),
        );
        expect(await s.run(table.id, view.id)).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        for (const id of [table.id, view.id]) {
          const relation = await forCell(s, id);
          expect(relation.rows).toBeGreaterThan(0);
          expect(
            await read(s, relation, {
              kind: "page",
              offset: relation.rows - 1,
              limit: 1,
            }),
          ).toMatchObject({ total: relation.rows, rows: [expect.any(Array)] });
        }
        await s.add(
          "init",
          "CREATE TABLE writes(i INTEGER); INSERT INTO writes VALUES (11)",
        );
        expect(await s.run("init")).toMatchObject({ outcome: { kind: "succeeded" } });
        await s.add("prior", "SELECT i FROM writes");
        expect(await s.run("prior")).toMatchObject({ outcome: { kind: "succeeded" } });
        const before = await forCell(s, "prior");
        await s.add(
          "mutate",
          "UPDATE writes SET i=i+1 RETURNING i AS value, i*2 AS value",
        );
        expect(await s.run("mutate")).toMatchObject({ outcome: { kind: "succeeded" } });
        const returning = await forCell(s, "mutate");
        for (let i = 0; i < 2; i++) {
          expect(
            await read(s, returning, { kind: "page", offset: 0, limit: 1 }),
          ).toMatchObject({ rows: [["12", "24"]] });
        }
        expect(
          await read(s, before, { kind: "page", offset: 0, limit: 1 }),
        ).toMatchObject({ rows: [["11"]] });
        await s.add("verify", "SELECT i FROM writes");
        expect(await s.run("verify")).toMatchObject({ outcome: { kind: "succeeded" } });
        expect(
          await read(s, await forCell(s, "verify"), {
            kind: "page",
            offset: 0,
            limit: 1,
          }),
        ).toMatchObject({ rows: [["12"]] });
      } finally {
        await s.close();
      }
    });
  },
);

it("preserves DuckDB decimals, nested values, JSON and nanosecond timestamps", async () => {
  const s = await setup("duckdb");
  try {
    await s.add(
      "precision",
      `SELECT
      12345678901234567890.123456789012345678::DECIMAL(38,18) AS amount,
      [9223372036854775807::BIGINT, NULL] AS items,
      '{"id":9223372036854775807}'::JSON AS info,
      TIMESTAMP_NS '2026-12-02 12:34:56.123456789' AS time`,
    );
    expect(await s.run("precision")).toMatchObject({ outcome: { kind: "succeeded" } });
    const relation = await forCell(s, "precision");
    expect(relation.columns.map(({ type }) => type)).toEqual([
      "DECIMAL(38,18)",
      "BIGINT[]",
      "JSON",
      "TIMESTAMP_NS",
    ]);
    expect(
      await read(s, relation, {
        kind: "page",
        offset: 0,
        limit: 1,
        filters: [
          { column: 0, op: "eq", value: "12345678901234567890.123456789012345678" },
        ],
      }),
    ).toMatchObject({
      total: 1,
      rows: [
        [
          "12345678901234567890.123456789012345678",
          "[9223372036854775807, NULL]",
          '{"id":9223372036854775807}',
          "2026-12-02 12:34:56.123456789",
        ],
      ],
    });
  } finally {
    await s.close();
  }
});

it("preserves DuckDB decimal and timestamp precision and encodes wide integers as exact text", async () => {
  const s = await setup("duckdb");
  const duck = await DuckDB.DuckDBInstance.create();
  try {
    await s.add(
      "exported",
      `
      SELECT '12345678901234567890.123456789012345678'::DECIMAL(38,18) AS exact,
        TIMESTAMP_NS '2025-01-01 01:02:03.123456789' AS instant,
        '170141183460469231731687303715884105727'::HUGEINT AS wide,
        ['340282366920938463463374607431768211455'::UHUGEINT] AS nested
    `,
    );
    expect(await s.run("exported")).toMatchObject({ outcome: { kind: "succeeded" } });
    const relation = await forCell(s, "exported");
    const file = await parquet(s, await exportRequest(s, relation, {}));
    const db = await duck.connect();
    try {
      const result = await db.run("SELECT * FROM read_parquet(?)", [file]);
      expect(result.columnTypes().map(String)).toEqual([
        "DECIMAL(38,18)",
        "TIMESTAMP_NS",
        "VARCHAR",
        "VARCHAR",
      ]);
      expect((await result.getRows()).map((row) => row.map(String))).toEqual([
        [
          "12345678901234567890.123456789012345678",
          "2025-01-01 01:02:03.123456789",
          "170141183460469231731687303715884105727",
          "[340282366920938463463374607431768211455]",
        ],
      ]);
    } finally {
      db.closeSync();
    }
  } finally {
    duck.closeSync();
    await s.close();
  }
});

it("preserves SQLite mixed storage classes in separate typed fields", async () => {
  const s = await setup("sqlite");
  const duck = await DuckDB.DuckDBInstance.create();
  try {
    await s.add(
      "exported",
      "SELECT 9223372036854775807 AS value UNION ALL SELECT 0.125 UNION ALL SELECT 'text' UNION ALL SELECT X'00FF' UNION ALL SELECT NULL",
    );
    expect(await s.run("exported")).toMatchObject({ outcome: { kind: "succeeded" } });
    const relation = await forCell(s, "exported");
    const file = await parquet(s, await exportRequest(s, relation, {}));
    const db = await duck.connect();
    try {
      const result = await db.run(
        "SELECT value.integer, value.real, value.text, hex(value.blob) FROM read_parquet(?)",
        [file],
      );
      expect(await result.getRows()).toEqual([
        [9_223_372_036_854_775_807n, null, null, null],
        [null, 0.125, null, null],
        [null, null, "text", null],
        [null, null, null, "00FF"],
        [null, null, null, null],
      ]);
      const nulls = await db.run("SELECT value IS NULL FROM read_parquet(?)", [file]);
      expect(await nulls.getRows()).toEqual([
        [false],
        [false],
        [false],
        [false],
        [true],
      ]);
    } finally {
      db.closeSync();
    }
  } finally {
    duck.closeSync();
    await s.close();
  }
});

async function selectionQuery(
  s: Sql,
  relation: Relations.Relation,
  selection: Relations.ExportSelection,
  revision = relation.revision,
) {
  const response = await fetch(
    `${s.url}/notebooks/${s.handle.id}/executions/${relation.execution_id}/relation/sql`,
    {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ revision, selection }),
    },
  );
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return Schema.decodeUnknownSync(SelectionQuery)(body);
}

describe.each(["duckdb", "sqlite"] as const)(
  "%s selection SQL",
  { timeout: 20_000 },
  (engine) => {
    it.each([false, true])(
      "runs the selected projection, filters and order (named: %s)",
      async (named) => {
        const s = await setup(engine);
        try {
          const sql = `
        WITH source_rows(i, pos, label) AS (
          VALUES (7, 2, 'O''Neil'), (4, 2, 'o''neil'), (9, 3, 'O''NEIL'),
                 (6, NULL, 'O''Neil'), (3, 5, 'O''Neil'), (8, 4, 'other')
        )
        SELECT i AS "record""id", pos AS "Sort by", label AS "a.label"
        FROM source_rows ORDER BY "record""id" DESC LIMIT 5; -- initial order
      `;
          if (named) {
            data(
              await s.notebook.edit([
                {
                  kind: "create_cell",
                  cell: {
                    id: "source",
                    name: 'query"name',
                    code: sql,
                  },
                },
              ]),
            );
          } else {
            await s.add("source", sql);
          }
          expect(await s.run("source")).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          const relation = await forCell(s, "source");
          const selection: Relations.ExportSelection = {
            columns: [2, 0],
            filters: [{ column: 0, op: "gte", value: "4" }],
            search: "O'NeIL",
            sort: [{ column: 1, direction: "asc" }],
          };
          const selected = await read(s, relation, {
            ...selection,
            kind: "page",
            offset: 0,
            limit: 20,
          });
          expect(selected).toMatchObject({
            rows: [
              ["O'Neil", "7"],
              ["o'neil", "4"],
              ["O'NEIL", "9"],
              ["O'Neil", "6"],
            ],
          });
          const generated = await selectionQuery(s, relation, selection);
          if (generated.kind !== "sql") {
            throw new Error(generated.reason);
          }
          expect(generated.sql).toContain(
            named ? 'FROM "query""name" AS source' : "WITH source_rows(i, pos, label)",
          );
          await s.add("transformed", generated.sql);
          expect(await s.run("transformed")).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          const transformed = await forCell(s, "transformed");
          expect(transformed.columns.map((column) => column.name)).toEqual([
            "a.label",
            'record"id',
          ]);
          expect(
            await read(s, transformed, { kind: "page", offset: 0, limit: 20 }),
          ).toEqual(selected);
        } finally {
          await s.close();
        }
      },
    );

    it("uses the quoted catalog relation for a generated cell", async () => {
      const s = await setup(engine);
      try {
        const response = await fetch(`${s.url}/notebooks/${s.handle.id}/sql/catalog`, {
          headers: auth,
        });
        const catalog = Schema.decodeUnknownSync(Schema.fromJsonString(Catalog))(
          await response.text(),
        );
        const table = catalog.relations.find((item) => item.kind === "table");
        if (!table?.cell) {
          throw new Error("Expected a catalog table with a generated cell");
        }
        expect(await s.run(table.cell.id)).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        const relation = await forCell(s, table.cell.id);
        const generated = await selectionQuery(s, relation, { columns: [0] });
        expect(generated).toMatchObject({
          kind: "sql",
          sql: expect.stringContaining(`FROM ${table.reference} AS source`),
        });
      } finally {
        await s.close();
      }
    });

    it("compares source columns with the retained table's default collation", async () => {
      const s = await setup(engine, { readWrite: true });
      try {
        const seeded = data(
          await s.notebook.execute({
            code: `
        CREATE TABLE collated(word VARCHAR COLLATE NOCASE, position INTEGER);
        INSERT INTO collated VALUES ('B', 1), ('b', 2), ('a', 3);
      `,
          }),
        );
        await s.finish(seeded.id);
        await s.add(
          "source",
          'SELECT word, position FROM "main"."collated" ORDER BY position;',
        );
        expect(await s.run("source")).toMatchObject({ outcome: { kind: "succeeded" } });
        const relation = await forCell(s, "source");
        const selection: Relations.ExportSelection = {
          columns: [0],
          filters: [{ column: 0, op: "ne", value: "b" }],
          sort: [{ column: 0, direction: "asc" }],
        };
        const selected = await read(s, relation, {
          ...selection,
          kind: "page",
          offset: 0,
          limit: 20,
        });
        expect(selected).toMatchObject({ rows: [["B"], ["a"]] });
        const generated = await selectionQuery(s, relation, selection);
        if (generated.kind !== "sql") {
          throw new Error(generated.reason);
        }
        await s.add("transformed", generated.sql);
        expect(await s.run("transformed")).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        expect(
          await read(s, await forCell(s, "transformed"), {
            kind: "page",
            offset: 0,
            limit: 20,
          }),
        ).toEqual(selected);
      } finally {
        await s.close();
      }
    });

    it("offers the selected snapshot when a mutation returns rows", async () => {
      const s = await setup(engine, { readWrite: true });
      const duck = await DuckDB.DuckDBInstance.create();
      try {
        await s.add(
          "write",
          `
        CREATE TABLE changes(id INTEGER);
        INSERT INTO changes VALUES (2), (1) RETURNING id;
      `,
        );
        expect(await s.run("write")).toMatchObject({ outcome: { kind: "succeeded" } });
        const relation = await forCell(s, "write");
        const selection: Relations.ExportSelection = {
          filters: [{ column: 0, op: "gte", value: "2" }],
        };
        expect(await selectionQuery(s, relation, selection)).toMatchObject({
          kind: "snapshot",
        });
        const file = await parquet(s, await exportRequest(s, relation, selection));
        const db = await duck.connect();
        try {
          expect(
            await (await db.run("SELECT id FROM read_parquet(?)", [file])).getRows(),
          ).toEqual([[engine === "sqlite" ? 2n : 2]]);
        } finally {
          db.closeSync();
        }
        const verified = data(
          await s.notebook.execute({ code: "SELECT id FROM changes ORDER BY id" }),
        );
        const executed = await s.finish(verified.id);
        expect(executed?.state).toMatchObject({ outcome: { kind: "succeeded" } });
        const executions = (await snapshot(s.notebook)).executions;
        const result = (await relations(s)).find((item) =>
          executions.some(
            (execution) =>
              execution.id === item.execution_id &&
              execution.run_id === String(verified.id),
          ),
        );
        if (result === undefined) {
          throw new Error("Expected the verification query's retained rows");
        }
        expect(
          await read(s, result, { kind: "page", offset: 0, limit: 5 }),
        ).toMatchObject({
          rows: [["1"], ["2"]],
        });
      } finally {
        duck.closeSync();
        await s.close();
      }
    });

    it.each([
      ["random()", "snapshot"],
      ["2", "sql"],
    ])(
      "keeps retained rows available when the view of %s is replaced",
      async (expression, kind) => {
        const s = await setup(engine, { readWrite: true });
        try {
          async function execute(code: string) {
            const run = data(await s.notebook.execute({ code }));
            expect((await s.finish(run.id))?.state).toMatchObject({
              outcome: { kind: "succeeded" },
            });
          }

          await execute(`CREATE VIEW observed AS SELECT ${expression} AS value`);
          await s.add("source", "SELECT value FROM observed");
          expect(await s.run("source")).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          const retained = await forCell(s, "source");
          expect(await selectionQuery(s, retained, {})).toMatchObject({ kind });
          await execute(
            "DROP VIEW observed; CREATE VIEW observed AS SELECT 4 AS value;",
          );
          expect(await selectionQuery(s, retained, {})).toMatchObject({
            kind: "snapshot",
          });
        } finally {
          await s.close();
        }
      },
    );

    const calls = {
      duckdb: [
        ["SELECT now() AS at", "snapshot"],
        ["SELECT uuid() AS id", "snapshot"],
        ["SELECT today() AS day", "snapshot"],
        ["SELECT date_trunc('month', DATE '2024-03-05') AS month", "sql"],
      ],
      sqlite: [
        ["SELECT date('now') AS day", "snapshot"],
        ["SELECT strftime('%s') AS at", "snapshot"],
        ["SELECT randomblob(4) AS bytes", "snapshot"],
        ["SELECT date('2024-03-05', 'start of month') AS month", "sql"],
      ],
    }[engine];
    it.each([
      [
        "SELECT count(*) AS n, sum(x) AS total FROM (SELECT 1 AS x UNION ALL SELECT 2 AS x)",
        "sql",
      ],
      [
        "SELECT round(x / 3.0, 2) AS share, lower('A') AS label FROM (SELECT 1 AS x)",
        "sql",
      ],
      [
        "SELECT x, row_number() OVER (ORDER BY x) AS n FROM (SELECT 1 AS x UNION ALL SELECT 2 AS x)",
        "sql",
      ],
      ["SELECT random() AS value", "snapshot"],
      ...calls,
    ])("replays %s as %s", async (sql, kind) => {
      const s = await setup(engine);
      try {
        await s.add("source", sql);
        expect(await s.run("source")).toMatchObject({ outcome: { kind: "succeeded" } });
        const generated = await selectionQuery(s, await forCell(s, "source"), {});
        expect(generated).toMatchObject({ kind });
        if (generated.kind === "sql") {
          await s.add("replayed", generated.sql);
          expect(await s.run("replayed")).toMatchObject({
            outcome: { kind: "succeeded" },
          });
        }
      } finally {
        await s.close();
      }
    });

    it.runIf(engine === "duckdb")(
      "offers a snapshot when a macro shadows a deterministic function",
      async () => {
        const s = await setup(engine, { readWrite: true });
        try {
          const run = data(
            await s.notebook.execute({ code: "CREATE MACRO round(x) AS random()" }),
          );
          expect((await s.finish(run.id))?.state).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          await s.add("source", "SELECT round(1.5) AS value");
          expect(await s.run("source")).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          expect(await selectionQuery(s, await forCell(s, "source"), {})).toMatchObject(
            {
              kind: "snapshot",
            },
          );
        } finally {
          await s.close();
        }
      },
    );

    it.each(["SELECT random() AS value", 'SELECT 1 AS "label", 2 AS "LABEL"'])(
      "offers a snapshot for %s",
      async (sql) => {
        const s = await setup(engine);
        try {
          await s.add("source", sql);
          expect(await s.run("source")).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          expect(await selectionQuery(s, await forCell(s, "source"), {})).toMatchObject(
            {
              kind: "snapshot",
            },
          );
        } finally {
          await s.close();
        }
      },
    );
  },
);
