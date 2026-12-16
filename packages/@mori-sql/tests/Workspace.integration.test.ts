import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import * as Os from "node:os";
import { DuckDBInstance } from "@duckdb/node-api";
import { expect, it } from "@effect/vitest";
import { Effect, Schema, Stream } from "effect";
import { Protocol } from "@mori/core";
import { Workspace } from "../src/host.ts";
import { createEcommerceDuckDb, createResearchGraphSqlite } from "./fixtures.ts";
import { data, setup } from "./host.ts";

const catalog = (options: Workspace.Options) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { host } = yield* Workspace.make(options);
        const events = yield* host.events({ kinds: "project,notebook" });
        const notebooks: Array<Protocol.NotebookRecord> = [];
        let project: Protocol.Project | undefined;
        yield* events.pipe(
          Stream.takeWhile((ev) => ev.event !== "ready"),
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ev.event === "notebook") {
                notebooks.push(
                  Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(ev.data.notebook),
                );
              }

              if (ev.event === "project") {
                project = Schema.decodeUnknownSync(Protocol.Schemas.Project)(
                  ev.data.project,
                );
              }
            }),
          ),
        );

        return { notebooks, project };
      }),
    ),
  );

it("creates a rooted notebook exclusively, saves its cells, reopens it, and deletes its file", async () => {
  const s = await setup("duckdb");

  const root = Path.dirname(s.path),
    path = "scratch.py";
  const moved = Path.join("reports", "report.sql");

  try {
    const create = () => s.client.createNotebook({ project_id: s.sql.projectId, path });
    const [a, b] = await Promise.all([create(), create()]);
    const record = data(a.ok ? a : b);
    expect(a.ok ? b : a).toMatchObject({ ok: false, status: 409 });
    expect(record).toMatchObject({ name: path, path });
    const notebook = s.client.notebook(record);
    expect(data(await notebook.update({ name: "Report" }))).toMatchObject({
      name: "Report",
      path,
    });
    expect(await notebook.update({ path: Path.basename(s.path) })).toMatchObject({
      ok: false,
      status: 409,
    });
    await Fs.mkdir(Path.join(root, "reports"));
    expect(data(await notebook.update({ path: moved }))).toMatchObject({ path: moved });
    expect(await Fs.readdir(root)).not.toContain(path);
    data(
      await notebook.edit([
        { kind: "create_cell", cell: { id: "limit", code: "limit = 5" } },
      ]),
    );
    const { document: saved } = data(await notebook.save());
    expect(saved.saved_etag).toBe(saved.etag);
    expect(await Fs.readFile(Path.join(root, moved), "utf8")).toContain("limit = 5");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const other = yield* Workspace.make({ directory: root });
          const events = yield* other.host.events({ kinds: "notebook" });

          const entry = yield* events.pipe(
            Stream.filter((ev) => ev.event === "notebook"),
            Stream.map((ev) =>
              Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(ev.data.notebook),
            ),
            Stream.filter((notebook) => notebook.path === moved),
            Stream.runHead,
          );

          if (entry._tag !== "Some") {
            throw new Error("Missing scratch notebook");
          }
          const reopened = yield* other.host.notebook(entry.value.id);

          const doc = yield* reopened.document;
          expect(doc.cells.get("limit")?.code).toBe("limit = 5");
        }),
      ),
    );
    data(await notebook.delete());
    expect(await Fs.readdir(Path.join(root, "reports"))).toEqual([]);
    expect(await Fs.readdir(root)).toEqual(
      [Path.basename(s.path), "reports"].toSorted(),
    );
  } finally {
    await s.close();
  }
});

it("rejects empty, absolute, escaping, and symlink-escaping paths", async () => {
  const s = await setup("sqlite");
  const root = Path.dirname(s.path);

  try {
    await Fs.symlink(Path.dirname(root), Path.join(root, "outside"));

    for (const path of [
      "",
      Path.join(root, "absolute.py"),
      "../escape.py",
      "outside/escape.py",
    ]) {
      expect(
        await s.client.createNotebook({ project_id: s.sql.projectId, path }),
      ).toMatchObject({ ok: false, status: 400 });
    }
  } finally {
    await s.close();
  }
});

it("identifies databases by header and lists readable notebooks when other files fail", async () => {
  const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-index-"));

  try {
    const duck = Path.join(dir, "legacy.db"),
      sqlite = Path.join(dir, "other.duckdb");

    await createEcommerceDuckDb(duck);
    await createResearchGraphSqlite(sqlite);
    await Fs.writeFile(Path.join(dir, "unrelated.db"), "not a database");
    await Fs.copyFile(sqlite, Path.join(dir, "broken.sqlite"));
    await Fs.writeFile(Path.join(dir, "broken.sqlite.mori.json"), "bad sidecar");
    const directory = await catalog({ directory: dir });
    expect(
      directory.notebooks
        .map((n) => n.path)
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["legacy.db", "other.duckdb"]);
    expect(directory.project?.status).toBe("partial");
    expect(directory.project?.message).toContain("unrelated.db");
    expect(directory.project?.message).toContain("broken.sqlite");
    expect(
      (await catalog({ files: [duck, sqlite] })).notebooks.map((n) => n.path),
    ).toEqual([null, null]);
  } finally {
    await Fs.rm(dir, { recursive: true, force: true });
  }
});

it("opens tabular paths and indexes supported files in a directory", async () => {
  const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-data-index-"));
  const inputs = {
    "a[1].csv": "city,population\nVienna,2000000\n",
    "b.tsv": "city\tpopulation\nBudapest\t1700000\n",
    "c.json": '[{"city":"Zurich","population":430000}]',
    "d.ndjson": '{"city":"Linz","population":210000}\n',
  };
  try {
    await Promise.all(
      Object.entries(inputs).map(([name, bytes]) =>
        Fs.writeFile(Path.join(dir, name), bytes),
      ),
    );
    const database = await DuckDBInstance.create(":memory:");
    try {
      const connection = await database.connect();
      try {
        await connection.run(
          "COPY (SELECT 'Salzburg' AS city, 159000 AS population) TO '" +
            Path.join(dir, "e.parquet").replaceAll("'", "''") +
            "'",
        );
      } finally {
        connection.closeSync();
      }
    } finally {
      database.closeSync();
    }
    await Fs.writeFile(Path.join(dir, "broken.ndjson"), "{broken json");
    await Fs.writeFile(Path.join(dir, "README.txt"), "Project notes");

    const opened = await catalog({ files: [Path.join(dir, "a[1].csv")] });
    expect(opened.notebooks.map(({ name, path }) => ({ name, path }))).toEqual([
      { name: "a[1].csv", path: null },
    ]);

    const discovered = await catalog({ directory: dir });
    expect(discovered.notebooks.map(({ path }) => path)).toEqual([
      ...Object.keys(inputs),
      "e.parquet",
    ]);
    expect(discovered.project).toMatchObject({
      status: "partial",
      message: expect.stringContaining("broken.ndjson"),
    });
  } finally {
    await Fs.rm(dir, { recursive: true, force: true });
  }
});
