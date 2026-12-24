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
        const endpoint = s.url + "/extensions/mori.sql/projects/" + s.sql.projectId;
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
        const goneKey = crypto.randomUUID();
        const gone = await join(first.id, second.id, goneKey);
        const { id } = Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(
          await gone.json(),
        );
        expect(gone.headers.get("mori-replay")).toBeNull();
        await Effect.runPromise(s.sql.host.removeNotebook(id));
        const replayed = await join(first.id, second.id, goneKey);
        expect(replayed.headers.get("mori-replay")).toBe("superseded");
        await replayed.body?.cancel();

        const retry = await join(first.id, second.id, key);
        expect(await retry.json()).toEqual(body);

        const catalog = await fetch(
          `${s.url}/extensions/mori.sql/notebooks/${record.id}/catalog`,
          {
            headers,
          },
        );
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
          return (
            state.outputs.find((item) => item.execution_id === execution?.id)?.media
              ?.data ?? ""
          );
        };
        // Match whole table cells: the output's timing line can also hold these digits.
        const rows = await runJoin();
        expect(rows).toMatch(/>\s*paper\s*</);
        expect(rows).toMatch(/>\s*231\s*</);
        expect(rows).not.toMatch(/>\s*ink\s*</);
        expect(rows).not.toMatch(/>\s*789\s*</);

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
          const fresh = await fetch(
            `${s.url}/extensions/mori.sql/notebooks/${record.id}/catalog`,
            {
              headers,
            },
          );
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
          (
            await fetch(`${s.url}/extensions/mori.sql/notebooks/${record.id}/catalog`, {
              headers,
            })
          ).status,
        ).toBe(404);
      } finally {
        await s.close();
      }
    } finally {
      await Fs.rm(dir, { recursive: true, force: true });
    }
  },
);

it.each(["duckdb", "sqlite"] as const)(
  "joins a %s database that its own notebook writes",
  async (engine) => {
    const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-join-test-"));
    const left = Path.join(dir, "ledger." + engine);
    const right = Path.join(dir, "stock." + engine);
    try {
      await database(
        engine,
        left,
        "CREATE TABLE entries(id INTEGER PRIMARY KEY, item TEXT); INSERT INTO entries VALUES (7, 'paper');",
      );
      await database(
        engine,
        right,
        "CREATE TABLE entries(id INTEGER PRIMARY KEY, stock INTEGER); INSERT INTO entries VALUES (7, 231);",
      );
      const s = await setup(engine, {
        files: [left, right],
        readWrite: true,
        cellFormat: "raw",
      });
      try {
        const endpoint = s.url + "/extensions/mori.sql/projects/" + s.sql.projectId;
        const sources = Schema.decodeUnknownSync(Schema.Array(Source))(
          await (await fetch(endpoint + "/sources", { headers })).json(),
        );
        const records: Array<{ id: string; name: string }> = [];
        for await (const event of s.client.events()) {
          if (event.event === "notebook") {
            records.push(event.data.notebook);
          }
          if (event.event === "ready") {
            break;
          }
        }
        const writer = records.find(({ name }) => name === "ledger." + engine);
        const reader = records.find(({ name }) => name === "stock." + engine);
        if (!writer || !reader) {
          throw new Error("Expected both database notebooks");
        }
        const join = await fetch(endpoint + "/join", {
          method: "POST",
          headers: {
            ...headers,
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          body: JSON.stringify({ left: writer.id, right: reader.id }),
        });
        if (engine === "duckdb") {
          // A second DuckDB instance that attaches the file never sees the writer's commits.
          expect(sources.map(({ id }) => id)).not.toContain(writer.id);
          expect(join.status).toBe(403);
          await join.body?.cancel();
          return;
        }
        expect(sources.map(({ id }) => id)).toContain(writer.id);
        const body: unknown = await join.json();
        expect(join.status, JSON.stringify(body)).toBe(201);
        const joined = Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(body);

        const started = new Set<string>();
        const execute = async (id: string, code: string) => {
          const notebook = s.client.notebook(id);
          const handle = await Effect.runPromise(s.sql.host.notebook(id));
          if (!started.has(id)) {
            started.add(id);
            await Effect.runPromise(
              handle.awaitRuntime(data(await notebook.start()).id),
            );
          }
          const run = data(await notebook.execute({ code }));
          expect(
            (await Effect.runPromise(handle.awaitRun(run.id)))?.state,
          ).toMatchObject({ outcome: { kind: "succeeded" } });
          const state = await snapshot(notebook);
          const execution = state.executions.find(
            (item) => item.run_id === String(run.id),
          );
          return JSON.stringify(
            state.outputs.find((item) => item.execution_id === execution?.id),
          );
        };
        expect(await execute(joined.id, "SELECT item FROM source_1.entries")).toContain(
          "paper",
        );
        await execute(writer.id, "INSERT INTO entries VALUES (8, 'quill')");
        expect(
          await execute(joined.id, "SELECT item FROM source_1.entries ORDER BY id"),
        ).toContain("quill");
      } finally {
        await s.close();
      }
    } finally {
      await Fs.rm(dir, { recursive: true, force: true });
    }
  },
  20_000,
);
