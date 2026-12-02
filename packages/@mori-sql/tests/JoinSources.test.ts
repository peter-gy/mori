import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DuckDBInstance } from "@duckdb/node-api";
import { Protocol } from "@mori/core";
import { Catalog, Source } from "@mori/protocol/Sql";
import { Effect, Schema } from "effect";
import { expect, it } from "vite-plus/test";
import { data, setup, snapshot } from "./host.ts";

const headers = { authorization: "Bearer local-sql" };
type Engine = Source["dialect"];

async function database(engine: Engine, path: string, sql: string) {
  if (engine === "sqlite") {
    const db = new DatabaseSync(path);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  } else {
    const db = await DuckDBInstance.create(path);
    const connection = await db.connect();
    try {
      await connection.run(sql);
    } finally {
      connection.closeSync();
      db.closeSync();
    }
  }
}

it.each(["duckdb", "sqlite"] as const)(
  "joins two admitted %s databases read-only",
  async (engine) => {
    const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-join-test-"));
    const leftName = "left ' #." + engine;
    const rightName = "right." + engine;
    const left = Path.join(dir, leftName);
    const right = Path.join(dir, rightName);
    const ungranted = Path.join(dir, "ungranted." + engine);
    const table = engine === "duckdb" ? '"sales archive".entries' : "entries";
    const schema = engine === "duckdb" ? 'CREATE SCHEMA "sales archive"; ' : "";
    try {
      await database(
        engine,
        left,
        schema +
          `CREATE TABLE ${table}(id INTEGER PRIMARY KEY, item TEXT);
      INSERT INTO ${table} VALUES (7, 'paper'), (8, 'ink');`,
      );
      await database(
        engine,
        right,
        schema +
          `CREATE TABLE ${table}(id INTEGER PRIMARY KEY, stock INTEGER);
      INSERT INTO ${table} VALUES (7, 231), (9, 789);`,
      );
      await database(engine, ungranted, "CREATE TABLE private(id INTEGER)");
      const opposite = engine === "duckdb" ? "sqlite" : "duckdb";
      const incompatible = Path.join(dir, "other." + opposite);
      await database(opposite, incompatible, "CREATE TABLE different(id INTEGER)");

      const s = await setup(engine, {
        files: [left, right, incompatible],
        cellFormat: "raw",
      });
      try {
        const before = await Promise.all([Fs.readFile(left), Fs.readFile(right)]);
        const endpoint = s.url + "/projects/" + s.sql.projectId + "/sql";
        const listed = await fetch(endpoint + "/sources", { headers });
        expect(listed.status).toBe(200);
        const sources = Schema.decodeUnknownSync(Schema.Array(Source))(
          await listed.json(),
        );
        const first = sources.find((source) => source.name === leftName);
        const second = sources.find((source) => source.name === rightName);
        const other = sources.find((source) => source.name === "other." + opposite);
        expect(first).toMatchObject({ dialect: engine, mode: "database", path: null });
        if (!first || !second || !other) {
          throw new Error("Expected all admitted databases");
        }
        expect(sources.some(({ name }) => name.includes("ungranted"))).toBe(false);
        const join = (left: string, right: string, key = crypto.randomUUID()) =>
          fetch(endpoint + "/join", {
            method: "POST",
            headers: {
              ...headers,
              "content-type": "application/json",
              "idempotency-key": key,
            },
            body: JSON.stringify({ left, right }),
          });
        expect((await join(first.id, ungranted)).status).toBe(403);
        expect((await join(first.id, other.id)).status).toBe(400);
        expect((await join(first.id, first.id)).status).toBe(400);

        const key = crypto.randomUUID();
        const response = await join(first.id, second.id, key);
        const body: unknown = await response.json();
        expect(response.status, JSON.stringify(body)).toBe(201);
        const record = Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(body);
        expect(record.path).toBeNull();
        const retry = await join(first.id, second.id, key);
        expect(await retry.json()).toEqual(body);

        const catalog = await fetch(`${s.url}/notebooks/${record.id}/sql/catalog`, {
          headers,
        });
        expect(catalog.status).toBe(200);
        const relations = Schema.decodeUnknownSync(Catalog)(
          await catalog.json(),
        ).relations;
        const schemaSuffix = engine === "duckdb" ? '."sales archive"' : "";
        const leftRef = '"source_1"' + schemaSuffix + '."entries"';
        const rightRef = '"source_2"' + schemaSuffix + '."entries"';
        expect(relations).toEqual([
          expect.objectContaining({
            reference: leftRef,
            columns: [
              expect.objectContaining({ name: "id", primary: true }),
              expect.objectContaining({ name: "item" }),
            ],
          }),
          expect.objectContaining({
            reference: rightRef,
            columns: [
              expect.objectContaining({ name: "id", primary: true }),
              expect.objectContaining({ name: "stock" }),
            ],
          }),
        ]);

        const notebook = s.client.notebook(record.id);
        const handle = await Effect.runPromise(s.sql.host.notebook(record.id));
        await Effect.runPromise(handle.awaitRuntime(data(await notebook.start()).id));

        const runJoin = async () => {
          const run = data(await notebook.run({ cells: [{ id: "join" }] }));
          expect(
            (await Effect.runPromise(handle.awaitRun(run.id)))?.state,
          ).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          const state = await snapshot(notebook);
          const execution = state.executions.find(
            (item) => item.run_id === String(run.id),
          );
          return JSON.stringify(
            state.outputs.find((item) => item.execution_id === execution?.id),
          );
        };
        const rows = await runJoin();
        expect(rows).toContain("paper");
        expect(rows).toContain("231");
        expect(rows).not.toContain("ink");
        expect(rows).not.toContain("789");

        const restart = data(await notebook.restart());
        await Effect.runPromise(handle.awaitRuntime(restart.id));
        expect(await runJoin()).toContain("paper");

        for (const code of [
          "UPDATE " + leftRef + " SET item = 'changed'",
          "DETACH source_1",
          "ATTACH '" + ungranted.replaceAll("'", "''") + "' AS ungranted",
        ]) {
          const run = data(await notebook.execute({ code }));
          expect(
            (await Effect.runPromise(handle.awaitRun(run.id)))?.state,
          ).toMatchObject({
            outcome: { kind: "failed" },
          });
        }

        expect(await runJoin()).toContain("paper");
        expect(await Promise.all([Fs.readFile(left), Fs.readFile(right)])).toEqual(
          before,
        );
        if (engine === "sqlite") {
          await database(
            engine,
            left,
            "UPDATE entries SET item = 'plotted' WHERE id = 7",
          );
          expect(await runJoin()).toContain("plotted");
        } else {
          const separate = data(
            await notebook.execute({
              code: 'CREATE SCHEMA "source_1.sales archive"; CREATE TABLE "source_1.sales archive".entries(id INTEGER);',
            }),
          );
          expect(
            (await Effect.runPromise(handle.awaitRun(separate.id)))?.state,
          ).toMatchObject({
            outcome: { kind: "succeeded" },
          });
          const fresh = await fetch(`${s.url}/notebooks/${record.id}/sql/catalog`, {
            headers,
          });
          const updated = Schema.decodeUnknownSync(Catalog)(await fresh.json());
          expect(updated.schemas).toContain("memory.source_1.sales archive");
          expect(updated.relations.map((relation) => relation.reference)).toContain(
            '"memory"."source_1.sales archive"."entries"',
          );
        }

        const stopped = data(await notebook.stop());
        await Effect.runPromise(handle.awaitEnded(stopped.id));
        data(await notebook.delete());
        expect(
          (await fetch(`${s.url}/notebooks/${record.id}/sql/catalog`, { headers }))
            .status,
        ).toBe(404);
      } finally {
        await s.close();
      }
    } finally {
      await Fs.rm(dir, { recursive: true, force: true });
    }
  },
);
