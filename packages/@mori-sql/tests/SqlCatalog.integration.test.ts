import * as MockBackend from "../../@mori-core/tests/MockBackend.ts";
import * as Relations from "@mori/protocol/Relations";
import { Catalog, Revision } from "@mori/protocol/Sql";
import { Context, Effect, Schema } from "effect";
import * as Features from "../src/Features.ts";
import { describe, expect, it } from "vite-plus/test";
import { data, setup, snapshot } from "./host.ts";

type Host = Awaited<ReturnType<typeof setup>>;

const endpoint = (s: Host, id: string = s.handle.id) =>
  `${s.url}/extensions/mori.sql/notebooks/${id}/catalog`;
const headers = { authorization: "Bearer local-sql" };
const ran = () => Effect.die("A SQL read ran before permission was checked");

async function catalog(s: Host) {
  const response = await fetch(endpoint(s), { headers });
  const result: unknown = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(200);
  return Schema.decodeUnknownSync(Catalog)(result);
}

describe.each(["duckdb", "sqlite"] as const)("%s SQL catalog", (engine) => {
  it("exposes schemas, definitions and key columns before any cell runs", async () => {
    const s = await setup(engine);
    try {
      const value = await catalog(s);
      expect(value.dialect).toBe(engine);
      expect(value.schemas).toContain("main");
      expect(value.schemas).toContain(engine === "duckdb" ? "raw" : "main");
      const relation = value.relations.find(
        (item) => item.name === (engine === "duckdb" ? "orders" : "papers"),
      );
      expect(relation).toMatchObject({
        kind: "table",
        definition: expect.stringContaining("CREATE TABLE"),
        columns: expect.arrayContaining([
          expect.objectContaining({ name: "id", type: "INTEGER", primary: true }),
          expect.objectContaining({
            required: true,
            foreign: engine === "duckdb" ? "raw.customers.id" : "main.venues.id",
          }),
        ]),
        cell: { id: expect.any(String), etag: expect.any(String) },
      });
      expect(value.relations.find((item) => item.kind === "view")).toMatchObject({
        definition: expect.stringContaining("CREATE VIEW"),
        columns: expect.arrayContaining([
          expect.objectContaining({ type: expect.any(String) }),
        ]),
      });
      expect(await fetch(endpoint(s))).toMatchObject({ status: 401 });
      expect(await fetch(endpoint(s, "missing"), { headers })).toMatchObject({
        status: 404,
      });
    } finally {
      await s.close();
    }
  });

  it("counts and profiles the full catalog table and view beyond the preview", async () => {
    const s = await setup(engine, { readWrite: true });
    const execute = async (code: string) => {
      const run = data(await s.notebook.execute({ code }));
      expect((await s.finish(run.id))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    };
    try {
      await execute(`
        CREATE TABLE "skewed metrics"(id INTEGER PRIMARY KEY, metric INTEGER, label VARCHAR);
        INSERT INTO "skewed metrics"
        WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i < 149)
        SELECT i, CASE WHEN i < 100 THEN i WHEN i < 120 THEN -500 ELSE 1000 END,
          CASE WHEN i < 100 THEN 'head' WHEN i < 120 THEN NULL ELSE 'tail' END
        FROM seq;
        CREATE VIEW "skewed view" AS SELECT * FROM "skewed metrics";
      `);
      const relations = (await catalog(s)).relations;
      for (const name of ["skewed metrics", "skewed view"]) {
        const relation = relations.find((item) => item.name === name);
        expect(relation?.revision).toEqual(expect.any(String));
        const request = (query: Relations.Query, revision = relation?.revision) =>
          fetch(endpoint(s) + "/query", {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ reference: relation?.reference, revision, query }),
          });
        const read = async (query: Relations.Query) => {
          const response = await request(query);
          const result: unknown = await response.json();
          expect(response.status, JSON.stringify(result)).toBe(200);
          return Schema.decodeUnknownSync(Relations.Result)(result);
        };
        const firstPage = await read({ kind: "page", offset: 0, limit: 100 });
        expect(firstPage).toMatchObject({ total: 150, rows: expect.any(Array) });
        if (firstPage.kind !== "page") {
          throw new Error("Expected catalog rows");
        }
        expect(firstPage.rows).toHaveLength(100);
        expect(firstPage.rows.at(-1)).toEqual(["99", "99", "head"]);

        const profile = await read({ kind: "profile", column: 1 });
        expect(profile).toMatchObject({
          total: 150,
          min: "-500",
          max: "1000",
          nulls: 0,
          distinct: 102,
          top: [
            { value: "1000", count: 30 },
            { value: "-500", count: 20 },
            ...Array.from({ length: 8 }, (_, value) => ({
              value: String(value),
              count: 1,
            })),
          ],
        });
        if (profile.kind !== "profile") {
          throw new Error("Expected a catalog column profile");
        }
        expect(profile.bins?.[0]).toEqual({ low: "-500", high: "-350", count: 20 });
        expect(profile.bins?.at(-1)).toEqual({ low: "850", high: "1000", count: 30 });
        expect(await read({ kind: "profile", column: 2 })).toMatchObject({
          total: 150,
          nulls: 20,
          distinct: 2,
          top: [
            { value: "head", count: 100 },
            { value: "tail", count: 30 },
          ],
        });

        const filters = [{ column: 1, op: "gte", value: "850" }] as const;
        expect(await read({ kind: "profile", column: 1, filters })).toMatchObject({
          total: 30,
          min: "1000",
          max: "1000",
          distinct: 1,
        });
        expect(
          await read({
            kind: "page",
            offset: 28,
            limit: 5,
            filters,
            columns: [0, 1],
            sort: [{ column: 0, direction: "asc" }],
          }),
        ).toEqual({
          kind: "page",
          total: 30,
          offset: 28,
          rows: [
            ["148", "1000"],
            ["149", "1000"],
          ],
        });
        expect((await request({ kind: "profile", column: 3 })).status).toBe(400);
        expect(
          (await request({ kind: "profile", column: 1 }, Revision.make("stale")))
            .status,
        ).toBe(412);
      }
      const original = relations.find((item) => item.name === "skewed metrics");
      await execute('ALTER TABLE "skewed metrics" ADD COLUMN extra INTEGER;');
      const revised = (await catalog(s)).relations.find(
        (item) => item.name === "skewed metrics",
      );
      expect(revised?.revision).not.toBe(original?.revision);
      const stale = await fetch(endpoint(s) + "/query", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          reference: original?.reference,
          revision: original?.revision,
          query: { kind: "profile", column: 1 },
        }),
      });
      expect(stale.status).toBe(412);
      expect(await stale.json()).toMatchObject({ revision: revised?.revision });
    } finally {
      await s.close();
    }
  });

  it("checks the notebook's permission before any read, however its id is encoded", async () => {
    const s = await setup(engine);
    try {
      const { backend } = MockBackend.make();
      const restricted = await Effect.runPromise(
        s.sql.host.registerNotebook({
          projectId: s.sql.projectId,
          name: "Restricted",
          operations: [],
          backend: (context) =>
            backend(context).pipe(
              Effect.map((base) => ({
                ...base,
                services: Context.make(Features.SqlEngine, {
                  catalog: ran,
                  queryCatalog: ran,
                  preview: ran,
                  selection: ran,
                }),
              })),
            ),
        }),
      );
      const encoded = Buffer.from(restricted.id)
        .toString("hex")
        .replaceAll(/../g, "%$&");
      const send = (body: unknown) => ({
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const reads: ReadonlyArray<readonly [string, RequestInit]> = [
        ["catalog", { headers }],
        [
          "catalog/query",
          send({
            reference: '"main"."t"',
            revision: "r1",
            query: { kind: "page", offset: 0, limit: 1 },
          }),
        ],
        ["preview", send({ code: "SELECT 1" })],
        ["executions/e1/selection", send({ revision: "r1", selection: {} })],
      ];
      for (const id of [restricted.id, encoded]) {
        for (const [read, init] of reads) {
          const response = await fetch(
            `${s.url}/extensions/mori.sql/notebooks/${id}/${read}`,
            init,
          );
          expect(response.status, `${read} of ${id}`).toBe(403);
        }
      }
    } finally {
      await s.close();
    }
  });

  it("reads committed DDL and returns scratch results without changing the notebook", async () => {
    const s = await setup(engine, { readWrite: true });
    try {
      const before = await snapshot(s.notebook);
      const setupRun = data(
        await s.notebook.execute({
          code: 'CREATE TABLE "new relation"(id INTEGER PRIMARY KEY); INSERT INTO "new relation" VALUES (41); CREATE VIEW extra AS SELECT id + 1 AS answer FROM "new relation";',
        }),
      );
      expect((await s.finish(setupRun.id))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect((await catalog(s)).relations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "new relation",
            reference: '"main"."new relation"',
            cell: null,
          }),
          expect.objectContaining({
            name: "extra",
            kind: "view",
            columns: [expect.objectContaining({ name: "answer" })],
          }),
        ]),
      );

      const selected = data(
        await s.notebook.execute({ code: "SELECT 0; SELECT answer FROM extra;" }),
      );
      expect((await s.finish(selected.id))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const after = await snapshot(s.notebook);
      expect(after.cells).toEqual(before.cells);
      expect(
        after.executions.find((execution) => String(execution.run_id) === selected.id),
      ).toMatchObject({ cell_id: null, state: { outcome: { kind: "succeeded" } } });

      const dropped = data(
        await s.notebook.execute({
          code: 'DROP VIEW extra; DROP TABLE "new relation";',
        }),
      );
      expect((await s.finish(dropped.id))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect((await catalog(s)).relations.map((item) => item.name)).not.toContain(
        "new relation",
      );
    } finally {
      await s.close();
    }
  });

  it("rejects persistent writes from a selection in a read-only database", async () => {
    const s = await setup(engine);
    try {
      const run = data(
        await s.notebook.execute({ code: "CREATE TABLE denied(i INTEGER);" }),
      );
      expect((await s.finish(run.id))?.state).toMatchObject({
        outcome: { kind: "failed" },
      });
      expect((await catalog(s)).relations.map((item) => item.name)).not.toContain(
        "denied",
      );
    } finally {
      await s.close();
    }
  });

  it("publishes temporary view columns after a run and clears them on restart", async () => {
    const s = await setup(engine);
    try {
      expect((await catalog(s)).schemas).not.toContain("temp");
      const name = engine === "duckdb" ? "orders" : "papers";
      const run = data(
        await s.notebook.execute({
          code: `CREATE TEMP VIEW "${name}" AS SELECT 41 AS "net sales";`,
        }),
      );
      expect((await s.finish(run.id))?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const current = await catalog(s);
      expect(current.schemas).toContain("temp");
      expect(current.relations.filter((item) => item.name === name)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "table",
            schema: engine === "duckdb" ? "raw" : "main",
          }),
          expect.objectContaining({
            kind: "view",
            schema: "temp",
            reference: `"temp"."${name}"`,
            columns: [expect.objectContaining({ name: "net sales" })],
            cell: null,
          }),
        ]),
      );
      const restarted = data(await s.notebook.restart());
      await Effect.runPromise(s.handle.awaitRuntime(restarted.id));
      const after = await catalog(s);
      expect(after.schemas).not.toContain("temp");
      expect(after.relations.some((item) => item.schema === "temp")).toBe(false);
    } finally {
      await s.close();
    }
  });
});
