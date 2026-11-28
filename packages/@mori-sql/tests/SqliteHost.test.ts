import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { formatSqlCell } from "../src/index.ts";
import { setup, snapshot, data, interrupted } from "./host.ts";

describe("SQLite host", () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    s = await setup("sqlite", { scratchEngine: "sqlite" });
  });
  afterEach(async () => {
    await s?.close();
  });
  it("synthesizes FK and view edges and evaluates a recursive citation chain", async () => {
    const { cells, analysis } = await snapshot(s.notebook);
    expect(cells).toHaveLength(11);
    const node = (name: string) => cells.find((c) => c.name === name)!;

    const parents = (name: string) =>
      analysis!.cells[node(name).id]
        .parents!.map((id) => cells.find((c) => c.id === id)!.name)
        .sort();

    expect(parents("papers")).toEqual(["venues"]);
    expect(parents("authorships")).toEqual(["authors", "papers"]);
    expect(parents("paper_metrics")).toEqual(["citations", "papers", "reviews"]);
    expect(parents("author_metrics")).toEqual([
      "authors",
      "authorships",
      "paper_metrics",
    ]);
    await s.add(
      "chain",
      formatSqlCell(
        "WITH RECURSIVE chain(id,depth) AS (VALUES(10,0) UNION ALL SELECT c.cited,depth+1 FROM chain JOIN citations c ON c.citing=chain.id) SELECT max(depth) AS depth FROM chain",
        "depths",
      ),
    );
    await s.add("latest", formatSqlCell("SELECT depth FROM depths", "citation_depth"));
    expect(await s.run("chain")).toMatchObject({ outcome: { kind: "succeeded" } });
    const result = await snapshot(s.notebook);

    for (const id of ["chain", "latest"]) {
      const execution = result.executions.find((e) => e.cell_id === id)!;
      expect(
        result.outputs.find((o) => o.execution_id === execution.id)?.media?.data,
      ).toContain(">9</td>");
    }
  });
  it("distinguishes a missing table and invalid syntax in the second statement", async () => {
    await s.add("bad", "SELECT 1; SELECT * FRUM authors");
    await s.add("missing", "SELECT * FROM nonexistent");
    await expect
      .poll(
        async () =>
          (await snapshot(s.notebook)).analysis?.cells.missing?.diagnostics[0]?.kind,
      )
      .toBe("missing-table");
    expect(
      (await snapshot(s.notebook)).analysis!.cells.bad.diagnostics[0],
    ).toMatchObject({ kind: "syntax", range: { start: { line: 0, character: 19 } } });
  });
  // Killing native work and starting a fresh worker takes longer on a loaded machine
  // than the default timeout allows.
  it("kills a recursive query and restores session view bindings in a fresh worker", async () => {
    await s.add("a", formatSqlCell("SELECT 7 AS n", "seed"));
    expect(await s.run("a")).toMatchObject({ outcome: { kind: "succeeded" } });
    await interrupted(
      s,
      "WITH RECURSIVE r(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM r) SELECT sum(n) FROM r",
      "cancel",
    );
    await s.add("b", "SELECT * FROM seed");
    expect(await s.run("b")).toMatchObject({ outcome: { kind: "succeeded" } });
  }, 20_000);
  it("publishes an external update to every attachment and outdates a direct consumer", async () => {
    const initial = await snapshot(s.notebook);
    const id = initial.cells.find((c) => c.name === "paper_metrics")!.id;
    expect(await s.run(id)).toMatchObject({ outcome: { kind: "succeeded" } });
    const before = await snapshot(s.notebook);
    const paper = before.variables.find((v) => v.name === "papers")!;

    const metrics = before.executions.find(
      (e) => e.cell_id === initial.cells.find((c) => c.name === "paper_metrics")!.id,
    )!;

    expect(metrics.state).toMatchObject({ depends_on: { papers: paper.revision } });
    const other = s.client.notebook(s.handle.id);

    const observers = [other, s.notebook].map((nb) => {
      const stream = nb.events({ kinds: ["variable"] });

      const seen = Promise.withResolvers<void>(),
        ready = Promise.withResolvers<void>();

      stream.subscribe(
        (e) => {
          if (e.event === "ready") {
            ready.resolve();
          }

          if (
            e.event === "variable" &&
            e.data.variable.name === "papers" &&
            e.data.variable.revision.update === 1
          ) {
            seen.resolve();
          }
        },
        (e) => {
          seen.reject(e);
          ready.reject(e);
        },
      );

      return { stream, seen, ready };
    });

    try {
      await Promise.all(observers.map((o) => o.ready.promise));
      const db = new DatabaseSync(s.path);

      try {
        db.exec("UPDATE papers SET title='Changed externally' WHERE id=1");
      } finally {
        db.close();
      }

      await Effect.runPromise(s.sql.checkExternalChanges(s.handle.id));
      await Promise.all(observers.map((o) => o.seen.promise));
      const after = await snapshot(s.notebook);
      expect(after.variables.find((v) => v.name === "papers")!.revision).toEqual({
        ...paper.revision,
        update: 1,
      });
      expect(after.variables.find((v) => v.name === "citations")!.revision.update).toBe(
        0,
      );
      expect(after.executions.find((e) => e.id === metrics.id)!.state).toMatchObject({
        depends_on: { papers: paper.revision },
      });
      await Effect.runPromise(s.sql.checkExternalChanges());
      expect(
        (await snapshot(other)).variables.find((v) => v.name === "papers")!.revision
          .update,
      ).toBe(1);
    } finally {
      for (const o of observers) {
        o.stream.close();
      }
    }
  });
  it("replaces a temporary view, composes its binding and retires a renamed query", async () => {
    await s.add(
      "source",
      formatSqlCell(
        "CREATE OR REPLACE TEMP VIEW threshold AS SELECT 11 AS n",
        "active_threshold",
      ),
    );
    await s.add(
      "consumer",
      formatSqlCell("SELECT * FROM active_threshold", "display_threshold"),
    );
    expect(await s.run("source")).toMatchObject({ outcome: { kind: "succeeded" } });
    expect(await s.run("source")).toMatchObject({ outcome: { kind: "succeeded" } });
    const current = await snapshot(s.notebook);
    expect(current.analysis!.cells.source.diagnostics).toEqual([]);
    expect(current.outputs.every((o) => o.media?.data.includes(">11</td>"))).toBe(true);
    data(
      await s.notebook.edit([
        {
          kind: "replace_cell",
          base_etag: "*",
          cell: {
            id: "source",
            code: formatSqlCell("SELECT 19 AS n", "new_threshold"),
          },
        },
      ]),
    );
    expect(await s.run("source")).toMatchObject({ outcome: { kind: "succeeded" } });
    expect(await s.run("consumer")).toMatchObject({ outcome: { kind: "failed" } });
  });
  it("rolls back a failed scratch cell and keeps completed database writes across a restart", async () => {
    const record = data(
      await s.client.createNotebook({ name: "Scratch", project_id: s.sql.projectId }),
    );

    expect(record.path).toBeNull();
    expect(record.operations).not.toContain("runtime.execute");
    const scratch = s.client.notebook(record);
    const handle = await Effect.runPromise(s.sql.host.notebook(record.id));
    const start = data(await scratch.start());
    await Effect.runPromise(handle.awaitRuntime(start.id));

    const run = async (id: string) =>
      (
        await Effect.runPromise(
          handle.awaitRun(data(await scratch.run({ cells: [{ id }] })).id),
        )
      )?.state;

    data(
      await scratch.edit([
        {
          kind: "create_cell",
          cell: {
            id: "init",
            code: "CREATE TABLE scores(n INTEGER UNIQUE); INSERT INTO scores VALUES (17)",
          },
        },
      ]),
    );
    expect(await run("init")).toMatchObject({ outcome: { kind: "succeeded" } });
    data(
      await scratch.edit([
        {
          kind: "create_cell",
          cell: {
            id: "batch",
            code: "INSERT INTO scores VALUES (18); INSERT INTO scores VALUES (17)",
          },
        },
        {
          kind: "create_cell",
          cell: {
            id: "read",
            code: "SELECT count(*) AS total,sum(n) AS sum FROM scores",
          },
        },
      ]),
    );
    expect(await run("batch")).toMatchObject({ outcome: { kind: "failed" } });
    const restarted = data(await scratch.restart());
    await Effect.runPromise(handle.awaitRuntime(restarted.id));
    expect(await run("read")).toMatchObject({ outcome: { kind: "succeeded" } });
    const state = await snapshot(scratch);
    expect(
      state.outputs.find(
        (o) =>
          o.execution_id === state.executions.find((e) => e.cell_id === "read")!.id,
      )?.media?.data,
    ).toMatch(/>1<\/td>.*>17<\/td>/);
  });
  it("isolates a writable database fork", async () => {
    const fork = await Effect.runPromise(s.sql.forkDatabase(s.handle.id));
    const peer = s.client.notebook(fork.id);
    data(await peer.start());
    data(
      await peer.edit([
        {
          kind: "create_cell",
          cell: { id: "edit", code: "UPDATE papers SET title='Fork' WHERE id=1" },
        },
      ]),
    );
    const run = data(await peer.run({ cells: [{ id: "edit" }] }));
    expect((await Effect.runPromise(fork.awaitRun(run.id)))?.state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const original = new DatabaseSync(s.path, { readOnly: true });

    try {
      expect(original.prepare("SELECT title FROM papers WHERE id=1").get()!.title).toBe(
        "Paper 1",
      );
    } finally {
      original.close();
    }
  });
});

it.live("polls SQLite for committed updates between client requests", () =>
  Effect.gen(function* () {
    const s = yield* Effect.acquireRelease(
      Effect.promise(() => setup("sqlite", { pollIntervalMs: 20 })),
      (s) => Effect.promise(() => s.close()),
    );

    const initial = yield* Effect.promise(() => snapshot(s.notebook));
    const cell = initial.cells.find((c) => c.name === "venues")!;
    yield* Effect.promise(() => s.run(cell.id));
    const writer = new DatabaseSync(s.path);

    try {
      writer.exec("UPDATE venues SET name='External' WHERE id=1");
    } finally {
      writer.close();
    }

    yield* Effect.promise(() =>
      expect
        .poll(
          async () =>
            (await snapshot(s.notebook)).variables.find((v) => v.name === "venues")
              ?.revision.update,
        )
        .toBe(1),
    );
  }),
);
