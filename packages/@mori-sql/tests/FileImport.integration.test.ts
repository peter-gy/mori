import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import * as Os from "node:os";
import { Effect, Layer, Schema, Stream } from "effect";
import { expect, it } from "@effect/vitest";
import { Host, Http, Protocol } from "@mori/core";
import { maxUploadBytes } from "@mori/protocol/Files";
import { Workspace } from "../src/host.ts";
import { createResearchGraphSqlite } from "./fixtures.ts";
import { data, setup, snapshot } from "./host.ts";

type Sql = Awaited<ReturnType<typeof setup>>;
const csv = "city,population\nVienna,2000000\nBudapest,1700000\n";

function upload(
  host: Sql,
  filename: string,
  body: BodyInit,
  key: string = crypto.randomUUID(),
  token = "local-sql",
) {
  const route = `${host.url}/extensions/mori.files/projects/${host.sql.projectId}?${new URLSearchParams({ filename })}`;
  return fetch(route, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/octet-stream",
      "idempotency-key": key,
    },
    body,
  });
}

const notebookRecord = Schema.decodeUnknownSync(Protocol.Schemas.Notebook);
async function imported(response: Response) {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(201);
  return notebookRecord(body);
}

it("publishes one notebook for concurrent retransmits and refuses conflicting uploads", async () => {
  const s = await setup("duckdb", { allowImport: true });
  const root = Path.dirname(s.path);
  try {
    const events = s.client.events({ kinds: ["notebook"] });
    const published = Promise.withResolvers<string | null>();
    events.subscribe((event) => {
      if (
        event.event === "notebook" &&
        event.data.notebook.name === "cities.csv" &&
        event.id !== undefined
      ) {
        published.resolve(event.data.request_id ?? null);
      }
    }, published.reject);
    try {
      const [first, retry] = await Promise.all([
        upload(s, "cities.csv", csv, "same"),
        upload(s, "cities.csv", csv, "same"),
      ]);
      const record = await imported(first);
      expect(await imported(retry)).toEqual(record);
      expect(record.path).toBe(".mori-imports/cities.csv");
      expect(record.operations).not.toContain("mori.files.import");
      expect(await published.promise).toBe("same");
      expect((await upload(s, "cities.csv", csv, "new-key")).status).toBe(409);
      expect(
        (await upload(s, "cities.csv", csv + "Linz,210000\n", "same")).status,
      ).toBe(409);
      expect(await Fs.readdir(Path.join(root, ".mori-imports"))).toEqual([
        "cities.csv",
      ]);
      expect(
        await Fs.readFile(Path.join(root, ".mori-imports", "cities.csv"), "utf8"),
      ).toBe(csv);
    } finally {
      events.close();
    }
  } finally {
    await s.close();
  }
});

it("marks the retry of an import whose document left", async () => {
  const s = await setup("duckdb", { allowImport: true });
  try {
    const send = () => upload(s, "cities.csv", csv, "same");
    const { id } = await imported(await send());

    expect((await send()).headers.get("mori-replay")).toBeNull();
    await Effect.runPromise(s.sql.host.removeNotebook(id));
    expect((await send()).headers.get("mori-replay")).toBe("superseded");
  } finally {
    await s.close();
  }
});

it("rejects unauthorized, malformed, oversized, and escaping uploads", async () => {
  const s = await setup("duckdb", { allowImport: true });
  try {
    const dir = Path.join(Path.dirname(s.path), ".mori-imports");
    expect(
      (await upload(s, "cities.csv", csv, "unauthorized", "wrong-token")).status,
    ).toBe(401);
    expect((await upload(s, "../cities.csv", csv)).status).toBe(400);
    expect((await upload(s, String.raw`C:\cities.csv`, csv)).status).toBe(400);
    expect((await upload(s, "cities.parquet", csv)).status).toBe(400);
    expect((await upload(s, "cities.duckdb", csv, "fixable")).status).toBe(400);
    expect(await Fs.readdir(dir)).toEqual([]);
    expect((await imported(await upload(s, "cities.csv", csv, "fixable"))).name).toBe(
      "cities.csv",
    );
  } finally {
    await s.close();
  }
});

it("caps upload bodies delivered through the fetch handler", async () => {
  const s = await setup("duckdb", { allowImport: true });
  const app = Http.toWebHandler(Layer.succeed(Host.Service, s.sql.host), {
    token: "local-sql",
  });
  const url = new URL(s.url);
  try {
    const response = await app.handler(
      new Request(
        `${s.url}/extensions/mori.files/projects/${s.sql.projectId}?filename=large.csv`,
        {
          method: "POST",
          headers: {
            host: url.host,
            authorization: "Bearer local-sql",
            "content-type": "application/octet-stream",
            "idempotency-key": "oversized",
          },
          body: new Uint8Array(maxUploadBytes + 1),
        },
      ),
      { remoteAddress: "127.0.0.1", localPort: Number(url.port) },
    );
    expect(response.status).toBe(413);
    expect(await Fs.readdir(Path.dirname(s.path))).toEqual([Path.basename(s.path)]);
  } finally {
    await app.dispose();
    await s.close();
  }
});

it("keeps file import opt-in on rooted SQL projects", async () => {
  const s = await setup("duckdb");
  try {
    expect((await upload(s, "cities.csv", csv)).status).toBe(501);
    expect(await Fs.readdir(Path.dirname(s.path))).toEqual([Path.basename(s.path)]);
  } finally {
    await s.close();
  }
});

it.each(["duckdb", "sqlite"] as const)(
  "queries imported rows in the %s notebook runtime",
  async (engine) => {
    const s = await setup("duckdb", {
      allowImport: true,
      dataEngine: engine,
      cellFormat: "raw",
    });
    try {
      const record = await imported(await upload(s, "cities.csv", csv));
      const notebook = s.client.notebook(record.id);
      const handle = await Effect.runPromise(s.sql.host.notebook(record.id));
      const started = data(await notebook.start());
      await Effect.runPromise(handle.awaitRuntime(started.id));
      const id = "cities";
      data(
        await notebook.edit([
          {
            kind: "create_cell",
            cell: { id, code: "SELECT city FROM data WHERE population > 1800000" },
          },
        ]),
      );
      const run = data(await notebook.run({ cells: [{ id }] }));
      expect((await Effect.runPromise(handle.awaitRun(run.id)))?.state).toMatchObject({
        status: "completed",
        outcome: { kind: "succeeded" },
      });
      expect(JSON.stringify((await snapshot(notebook)).outputs)).toContain("Vienna");
      data(await notebook.save());

      const root = Path.dirname(s.path);
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const { host } = yield* Workspace.make({
              directory: root,
              cellFormat: "raw",
              dataEngine: engine,
            });
            const events = yield* host.events({ kinds: "notebook" });
            const matching = yield* events.pipe(
              Stream.filter(
                (entry) =>
                  entry.event === "notebook" && entry.data.notebook !== undefined,
              ),
              Stream.map((entry) => notebookRecord(entry.data.notebook)),
              Stream.filter(({ path }) => path === record.path),
              Stream.runHead,
            );
            if (matching._tag !== "Some") {
              throw new Error("The imported notebook was not reindexed");
            }
            const reopened = yield* host.notebook(matching.value.id);
            expect((yield* reopened.document).cells.get(id)?.code).toContain(
              "SELECT city",
            );
          }),
        ),
      );
    } finally {
      await s.close();
    }
  },
);

it("opens an uploaded SQLite database in its native engine", async () => {
  const s = await setup("duckdb", { allowImport: true, dataEngine: "duckdb" });
  const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-upload-sqlite-"));
  try {
    const path = Path.join(dir, "research.sqlite");
    await createResearchGraphSqlite(path);
    const record = await imported(
      await upload(s, "research.sqlite", await Fs.readFile(path)),
    );
    const { cells } = await snapshot(s.client.notebook(record.id));
    expect(cells.map(({ id }) => id)).toContain("rel-main.papers");
  } finally {
    await Fs.rm(dir, { recursive: true, force: true });
    await s.close();
  }
});

it("opens an uploaded DuckDB database in its native engine", async () => {
  const s = await setup("duckdb", { allowImport: true, dataEngine: "sqlite" });
  try {
    const record = await imported(
      await upload(s, "retail.duckdb", await Fs.readFile(s.path)),
    );
    const { cells } = await snapshot(s.client.notebook(record.id));
    expect(cells.map(({ id }) => id)).toContain("rel-analytics.customer_ltv_segments");
  } finally {
    await s.close();
  }
});

it("keeps the file readers disabled inside imported notebook sessions", async () => {
  const s = await setup("duckdb", { allowImport: true, cellFormat: "raw" });
  try {
    const record = await imported(await upload(s, "cities.csv", csv));
    const notebook = s.client.notebook(record.id);
    const handle = await Effect.runPromise(s.sql.host.notebook(record.id));
    const started = data(await notebook.start());
    await Effect.runPromise(handle.awaitRuntime(started.id));
    const file = Path.join(Path.dirname(s.path), record.path ?? "").replaceAll(
      "'",
      "''",
    );
    const run = data(
      await notebook.execute({ code: `SELECT * FROM read_csv('${file}')` }),
    );
    expect((await Effect.runPromise(handle.awaitRun(run.id)))?.state).toMatchObject({
      outcome: { kind: "failed" },
    });
  } finally {
    await s.close();
  }
});

it("lists the file types the project imports", async () => {
  const s = await setup("duckdb", { allowImport: true });
  try {
    const response = await fetch(
      `${s.url}/extensions/mori.files/projects/${s.sql.projectId}/formats`,
      {
        headers: { authorization: "Bearer local-sql" },
      },
    );
    const formats: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(formats).toMatchObject({
      max_bytes: maxUploadBytes,
      formats: expect.arrayContaining([
        { extension: ".csv", label: "CSV" },
        { extension: ".parquet", label: "Parquet" },
        { extension: ".sqlite", label: "SQLite" },
      ]),
    });
  } finally {
    await s.close();
  }
});
