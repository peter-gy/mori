import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import * as Os from "node:os";
import { expect, it } from "@effect/vitest";
import { Effect, Schema, Stream } from "effect";
import { Protocol } from "@mori/core";
import {
  createSqlHost,
  createEcommerceDuckDb,
  createResearchGraphSqlite,
} from "../src/index.ts";
import type { Options } from "../src/index.ts";
import { data, setup } from "./host.ts";

const catalog = (options: Options) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { host } = yield* createSqlHost(options);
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
    expect(await notebook.update({ path: "moved.py" })).toMatchObject({
      ok: false,
      status: 409,
    });
    data(
      await notebook.edit([
        { kind: "create_cell", cell: { id: "limit", code: "limit = 5" } },
      ]),
    );
    const { document: saved } = data(await notebook.save());
    expect(saved.saved_etag).toBe(saved.etag);
    expect(await Fs.readFile(Path.join(root, path), "utf8")).toContain("limit = 5");
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const other = yield* createSqlHost({ directory: root });
          const events = yield* other.host.events({ kinds: "notebook" });

          const entry = yield* events.pipe(
            Stream.filter((ev) => ev.event === "notebook"),
            Stream.map((ev) =>
              Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(ev.data.notebook),
            ),
            Stream.filter((notebook) => notebook.path === path),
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
    expect(await Fs.readdir(root)).toEqual([Path.basename(s.path)]);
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
