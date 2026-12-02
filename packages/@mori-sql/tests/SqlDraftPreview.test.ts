import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import { Protocol } from "@mori/core";
import { Schema } from "effect";
import { expect, it } from "vite-plus/test";
import { data, setup, snapshot } from "./host.ts";

const longQuery = "SELECT sum(a.i * b.i) FROM range(1000000) a(i), range(1000000) b(i)";

const request = (
  host: Awaited<ReturnType<typeof setup>>,
  code: string,
  signal?: AbortSignal,
) =>
  fetch(`${host.url}/notebooks/${host.handle.id}/sql/preview`, {
    method: "POST",
    headers: { authorization: "Bearer local-sql", "content-type": "application/json" },
    body: JSON.stringify({ code }),
    ...(signal && { signal }),
  });

const media = async (response: Response) => {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return Schema.decodeUnknownSync(Protocol.Schemas.Media)(body);
};

it("reads committed DuckDB data without changing the editable notebook or its database", async () => {
  const host = await setup("duckdb", { readWrite: true });
  try {
    const run = data(
      await host.notebook.execute({
        code: [
          "CREATE TABLE preview_records(id INTEGER)",
          "INSERT INTO preview_records VALUES (41)",
          "CREATE SEQUENCE preview_counter START 9",
          "CREATE TEMP VIEW session_only AS SELECT 19 AS value",
        ].join("; "),
      }),
    );
    expect((await host.finish(run.id))?.state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const before = await snapshot(host.notebook);
    const exported = Path.join(Path.dirname(host.path), "preview.csv");
    const view = (code: string) => request(host, code);

    expect(
      (
        await media(
          await view('result = mo.sql("SELECT id + 1 AS answer FROM preview_records")'),
        )
      ).data,
    ).toContain(">42<");
    expect((await media(await view("FROM range(10000)"))).data).toContain("100+ rows");
    for (const code of [
      "/* draft */ INSERT INTO preview_records VALUES (90) RETURNING *",
      "SELECT 1; UPDATE preview_records SET id = 99",
      "CREATE TABLE unexpected(id INTEGER)",
      "EXPLAIN ANALYZE DELETE FROM preview_records",
      "PRAGMA enable_profiling",
      `COPY (SELECT * FROM preview_records) TO '${exported}'`,
    ]) {
      const response = await view(code);
      expect(response.status, code).toBe(400);
      expect(await response.json()).toMatchObject({
        detail: "Live preview requires a single read-only DuckDB query.",
      });
    }
    expect(await view("SELECT nextval('preview_counter')")).toMatchObject({
      status: 400,
    });
    expect(
      await view("SELECT * FROM query('DELETE FROM preview_records RETURNING *')"),
    ).toMatchObject({ status: 400 });
    const session = await view("SELECT * FROM session_only");
    expect(session.status).toBe(400);
    expect(await session.json()).toMatchObject({
      detail: expect.stringContaining("session_only"),
    });
    const parameter = await view('result = mo.sql(f"SELECT {amount}")');
    expect(parameter.status).toBe(400);
    expect(await parameter.json()).toMatchObject({
      detail: expect.stringContaining("notebook parameters"),
    });
    expect(await Fs.readdir(Path.dirname(host.path))).not.toContain("preview.csv");
    expect((await media(await view("SELECT id FROM preview_records"))).data).toContain(
      ">41<",
    );
    expect(await view("SELECT * FROM unexpected")).toMatchObject({ status: 400 });
    expect(await snapshot(host.notebook)).toEqual(before);
    const next = data(
      await host.notebook.execute({
        code: "SELECT nextval('preview_counter') AS next_id",
      }),
    );
    await host.finish(next.id);
    expect((await snapshot(host.notebook)).outputs.at(-1)?.media?.data).toContain(
      ">9<",
    );
  } finally {
    await host.close();
  }
});

it("interrupts timed-out DuckDB drafts and frees the slot on client abort", async () => {
  const host = await setup("duckdb", { readWrite: true });
  try {
    const expired = await request(host, longQuery);
    expect(expired.status).toBe(400);
    expect(await expired.json()).toMatchObject({
      detail: "Live preview reached its two-second time limit.",
    });

    const controller = new AbortController();
    const running = request(host, longQuery, controller.signal);
    const ended = running.catch(() => undefined);
    try {
      await expect.poll(async () => (await request(host, "SELECT 1")).status).toBe(409);
    } finally {
      controller.abort();
      await ended;
    }
    await expect.poll(async () => (await request(host, "SELECT 1")).status).toBe(200);
  } finally {
    await host.close();
  }
}, 10_000);

it("refuses draft preview on a SQLite notebook", async () => {
  const host = await setup("sqlite");
  try {
    expect(await request(host, "SELECT 1")).toMatchObject({ status: 403 });
  } finally {
    await host.close();
  }
});
