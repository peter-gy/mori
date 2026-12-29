import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Judgments from "@mori/clients/Judgments";
import * as Session from "@mori/clients/Session";
import type * as Engine from "@mori/core/Engine";
import * as Protocol from "@mori/core/Protocol";
import { Effect } from "effect";
import { Engines } from "../src/index.ts";
import { clock, controlled } from "./faults.ts";
import { data, document, follow, freshness, latest, open, until } from "./host.ts";

/** Opens `text` as `doc.mori`, starts its runtime, and follows its stream. */
async function setup(text: string, engines?: ReadonlyArray<Engine.Engine>) {
  const s = await open({ "doc.mori": text }, engines === undefined ? {} : { engines });
  const notebook = await s.notebook("doc.mori");
  const stream = follow(notebook.client);

  await until(() => stream.state.ready);
  await notebook.start();

  return { s, notebook, stream };
}

const tier = document({
  threshold: "%%sql\nthreshold = 500",
  tier: '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
});

/**
 * Runs `cells` and waits until the stream shows the run completed, so every record the
 * run produced has arrived before it.
 */
async function ran(
  { notebook, stream }: Awaited<ReturnType<typeof setup>>,
  ...cells: Array<string>
) {
  const run = await notebook.run(...cells);

  await until(() => stream.state.runs.get(run.id)?.state.status === "completed");

  return run;
}

const diagnostics = (stream: ReturnType<typeof follow>, cell: string) =>
  (stream.state.analysis?.cells[cell]?.diagnostics ?? []).map(
    (item) => `${item.source}:${item.kind}`,
  );

/** The cells that a client would run, once it knows the document as it is. */
const stale = async (session: Session.NotebookSession) =>
  Judgments.of(
    await session.waitFor(
      (state) =>
        Session.analysis(state) !== null &&
        [...state.runs.values()].every((run) => run.state.status === "completed"),
    ),
  ).needs.stale;

const attached = async ({ s, notebook }: Awaited<ReturnType<typeof setup>>) => {
  const session = new Session.NotebookSession(
    Session.connect({ url: String(s.client.url), token: "compose" }).notebook(
      notebook.id,
    ),
  );

  await session.ready;

  return session;
};

describe("composite runs", () => {
  it("runs a cell again whose engine could not start", async () => {
    const lua = controlled(Engines.lua, clock());

    const opened = await setup(document({ first: "%%js\nconst first = 1;" }), [
      Engines.js,
      lua.engine,
    ]);
    const session = await attached(opened);

    try {
      await ran(opened, "first");
      lua.inject({ operation: "start", kind: "refuse" });
      data(
        await opened.notebook.client.edit([
          { kind: "create_cell", cell: { id: "a", code: "%%lua\nlocal a = 1" } },
          { kind: "create_cell", cell: { id: "b", code: "%%lua\nlocal b = a + 1" } },
        ]),
      );
      await ran(opened, "a", "b");
      const { execution } = latest(opened.stream.state, "a");

      expect(execution?.state).toMatchObject({
        started_at: null,
        outcome: { kind: "failed", error: { kind: "engine" } },
      });
      const cells = await stale(session);

      expect(cells).toEqual(["a", "b"]);
      await ran(opened, ...cells);
      expect(latest(opened.stream.state, "b").outcome?.kind).toBe("succeeded");
      expect(await stale(session)).toEqual([]);
    } finally {
      session.close();
      opened.stream.close();
      await opened.s.close();
    }
  });

  it("runs a cell again once a value can cross to it", async () => {
    const opened = await setup(
      document({ a: "%%js\nconst a = () => 1;", b: "%%lua\nlocal b = a" }),
      [Engines.js, Engines.lua],
    );
    const session = await attached(opened);

    try {
      await ran(opened, "a", "b");
      expect(latest(opened.stream.state, "b").outcome).toMatchObject({
        kind: "failed",
        error: { kind: "transfer" },
      });
      expect(await stale(session)).toEqual([]);
      await opened.notebook.replace("a", "%%js\nconst a = 7;");
      await until(() => Judgments.of(session.state).needs.stale.length > 0);
      expect(await stale(session)).toEqual(["a", "b"]);
      await ran(opened, "a", "b");
      expect(latest(opened.stream.state, "b").outcome?.kind).toBe("succeeded");
    } finally {
      session.close();
      opened.stream.close();
      await opened.s.close();
    }
  });

  it("shows a mistake that needs a value of another engine while the runtime has it", async () => {
    const opened = await setup(
      document({
        size: '%%js\nconst size = "wide";',
        area: "%%cpp\nauto area = 2.0 * size;",
        other: "%%js\nconst other = 1;",
      }),
      [Engines.js, Engines.cpp],
    );
    const { notebook, stream } = opened;
    const session = await attached(opened);

    try {
      await until(() => stream.state.analysis !== null);
      expect(diagnostics(stream, "area")).toEqual([]);
      await ran(opened, "size", "area", "other");
      expect(diagnostics(stream, "area")).toEqual(["cpp:compile-error"]);
      expect(await stale(session)).toEqual([]);

      const edited = await notebook.replace("other", "%%js\nconst other = 2;");
      await until(() => stream.state.analysis?.document_etag === edited.document.etag);
      expect(diagnostics(stream, "area")).toEqual(["cpp:compile-error"]);

      await notebook.restart();
      await until(() => diagnostics(stream, "area").length === 0);
      expect(await stale(session)).toEqual(["size", "area", "other"]);

      await ran(opened, "area");
      expect(diagnostics(stream, "area")).toEqual(["cpp:compile-error"]);
      await notebook.replace("size", "%%js\nconst size = 3;");
      await ran(opened, "size");
      expect(diagnostics(stream, "area")).toEqual([]);
      expect(latest(stream.state, "area").outcome).toEqual({ kind: "succeeded" });
    } finally {
      session.close();
      stream.close();
      await opened.s.close();
    }
  });

  it("fails the cells of a cycle at once, beside a cell that takes long", async () => {
    const opened = await setup(
      document({
        x: "%%js\nconst x = y + 1;",
        y: "%%js\nconst y = x + 1;",
        slow: "%%js\nconst slow = await new Promise((done) => setTimeout(() => done(1), 1500));",
      }),
    );
    const { notebook, stream, s } = opened;

    try {
      const run = data(
        await notebook.client.run({
          cells: ["x", "y", "slow"].map((id) => ({ id })),
        }),
      );

      await until(() => latest(stream.state, "x").outcome?.kind === "failed");
      expect(latest(stream.state, "y").outcome?.kind).toBe("failed");
      expect(latest(stream.state, "slow").outcome).toBeUndefined();
      await notebook.finish(run.id);
    } finally {
      stream.close();
      await s.close();
    }
  });

  it("records what a skipped cell would have read once the cells above it ended", async () => {
    const { s, notebook, stream } = await setup(
      document({
        a: "%%js\nconst a = 1;",
        d: '%%js\nconst d = (() => { throw new Error("broken"); })();',
        b: "%%js\nconst b = a + d;",
      }),
    );

    try {
      await ran({ s, notebook, stream }, "a", "d", "b");
      const { outcome, dependsOn } = latest(stream.state, "b");
      const a = [...stream.state.variables.values()].find(({ name }) => name === "a");

      expect(outcome).toMatchObject({ kind: "skipped", reason: "upstream-failed" });
      expect(dependsOn).toEqual({ a: a?.revision, d: null });
      expect(freshness(stream.state).get("b")).toBe("current");
    } finally {
      stream.close();
      await s.close();
    }
  });

  it("executes a queued run behind an edit against the document it was accepted in", async () => {
    const { s, notebook, stream } = await setup(
      document({
        hold: "%%js\nconst hold = await new Promise((resolve) => setTimeout(() => resolve(1), 1500));",
        threshold: "%%sql\nthreshold = 500",
        tier: '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
      }),
    );

    try {
      const etag = (cell: string) => stream.state.cells.get(cell)?.etag ?? "";
      const busy = data(
        await notebook.client.run({ cells: [{ id: "hold", etag: etag("hold") }] }),
      );
      const queued = data(
        await notebook.client.run({
          cells: [{ id: "threshold", etag: etag("threshold") }],
        }),
      );

      await notebook.replace("threshold", "%%sql\nthreshold = 300");
      await notebook.finish(busy.id);
      expect((await notebook.finish(queued.id)).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await until(() => latest(stream.state, "tier").outcome !== undefined);
      // The run was accepted while threshold was 500, so its tier is premium.
      expect(latest(stream.state, "tier").variables[0]?.preview).toBe("'premium'");
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("keeps the notebook answering edits while a composite run works", async () => {
    const { s, notebook, stream } = await setup(
      document({
        threshold: "%%sql\nthreshold = 500",
        hold: "%%js\nconst hold = await new Promise((resolve) => setTimeout(() => resolve(threshold), 2000));",
      }),
    );

    try {
      const etag = stream.state.cells.get("threshold")?.etag ?? "";
      const run = data(
        await notebook.client.run({ cells: [{ id: "threshold", etag }] }),
      );

      await until(
        () => latest(stream.state, "hold").execution?.state.status === "running",
      );
      const started = Date.now();

      await notebook.replace("threshold", "%%sql\nthreshold = 600");
      expect(Date.now() - started).toBeLessThan(1000);
      expect(stream.state.runs.get(run.id)?.state.status).toBe("running");
      await notebook.finish(run.id);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("runs an independent segment after another segment fails", async () => {
    const { s, notebook, stream } = await setup(
      document({
        broken: '%%sql\nbroken = mo.sql(f"""SELECT * FROM missing_table""")',
        reader: "%%js\nconst reader = broken.length;",
        free: "%%js\nconst free = 1;",
      }),
    );

    try {
      const etag = (cell: string) => stream.state.cells.get(cell)?.etag ?? "";
      const run = data(
        await notebook.client.run({
          cells: [
            { id: "broken", etag: etag("broken") },
            { id: "free", etag: etag("free") },
          ],
        }),
      );

      await notebook.finish(run.id);
      await until(() => stream.state.runs.get(run.id)?.state.status === "completed");
      expect(latest(stream.state, "broken").outcome?.kind).toBe("failed");
      expect(latest(stream.state, "reader").outcome).toMatchObject({
        kind: "skipped",
        reason: "upstream-failed",
        related: [{ cell_id: "broken" }, { cell_id: "reader" }],
      });
      expect(latest(stream.state, "free").outcome).toEqual({ kind: "succeeded" });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("publishes only public ids in analyses, executions, and dependencies", async () => {
    const { s, notebook, stream } = await setup(
      document({
        threshold: "%%sql\nthreshold = 500",
        tier: '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
      }),
    );

    try {
      await notebook.run("threshold");
      await until(() => latest(stream.state, "tier").outcome !== undefined);

      const cells = new Set(stream.state.cells.keys());
      const executions = new Set(stream.state.executions.keys());
      const analysis = Object.entries(stream.state.analysis?.cells ?? {});

      expect(analysis.every(([cell]) => cells.has(cell))).toBe(true);
      expect(
        analysis.every(([, item]) =>
          (item.parents ?? []).every((parent) => cells.has(parent)),
        ),
      ).toBe(true);

      for (const execution of stream.state.executions.values()) {
        expect(cells.has(execution.cell_id ?? "")).toBe(true);

        if (execution.state.status === "completed") {
          for (const revision of Object.values(execution.state.depends_on)) {
            expect(revision === null || executions.has(revision.execution_id)).toBe(
              true,
            );
          }
        }
      }
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("leaves a run that is cancelled before its first execution unstarted", async () => {
    const sql = controlled(Engines.sql, clock());
    const { s, notebook, stream } = await setup(
      document({
        threshold: "%%sql\nthreshold = 500",
        tier: '%%js\nconst tier = threshold > 400 ? "premium" : "standard";',
      }),
      [sql.engine, Engines.js],
    );

    const analysis = Promise.withResolvers<void>();

    try {
      // The run waits for the analysis of the edit, which SQL has to read first.
      let reads = false;
      sql.inject({
        operation: "edit",
        kind: "hold",
        until: analysis.promise,
        before: () => {
          reads = true;
        },
      });
      const edited = await notebook.replace("threshold", "%%sql\nthreshold = 300");
      const run = data(
        await notebook.client.run({
          cells: [{ id: "threshold", etag: edited.cells["threshold"]?.etag ?? "" }],
        }),
      );

      await until(() => reads);
      data(await notebook.client.cancel({ runId: run.id }));
      analysis.resolve();
      const completed = await notebook.finish(run.id);

      expect(completed.state).toMatchObject({
        status: "completed",
        started_at: null,
        outcome: { kind: "cancelled" },
      });
    } finally {
      analysis.resolve();
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("fails a run whose Markdown cannot render, and goes on to the next one", async () => {
    const { s, notebook, stream } = await setup(
      document({ deep: `%%md\n${">".repeat(20_000)} x`, note: "%%md\n# Note" }),
    );

    try {
      expect((await notebook.run("deep")).state).toMatchObject({
        outcome: { kind: "failed", message: expect.stringMatching(/call stack/i) },
      });
      expect((await notebook.run("note")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    } finally {
      stream.close();
      await s.close();
    }
  });

  it("reports cross-engine conflicts, cycles, and cells no engine runs", async () => {
    const { s, notebook, stream } = await setup(
      document({
        sqlName: "%%sql\nshared = 1",
        jsName: "%%js\nconst shared = 2;",
        left: '%%sql\nleft = mo.sql(f"""SELECT {right} AS v""")',
        right: "%%js\nconst right = left;",
        python: "x = 1",
        unknown: "%%rust\nlet x = 1;",
        form: "%%js\nconst taken = await mori.load(null);",
        north: "%%link ./north.mori\nrate = rate",
        south: "%%link ./south.mori\nrate = rate\nlevel = level",
        level: "%%js\nconst level = 1;",
        east: "%%link ./east.mori\nlevel = level\nalone = alone",
      }),
    );

    try {
      await until(() => stream.state.analysis !== null);
      expect(diagnostics(stream, "sqlName")).toContain("mori:multiple-definitions");
      expect(diagnostics(stream, "jsName")).toContain("mori:multiple-definitions");
      expect(diagnostics(stream, "left")).toContain("mori:cycle-dependencies");
      expect(diagnostics(stream, "right")).toContain("mori:cycle-dependencies");
      expect(diagnostics(stream, "python")).toEqual(["mori:engine-unavailable"]);
      expect(diagnostics(stream, "unknown")).toEqual(["mori:unknown-engine"]);
      expect(diagnostics(stream, "form")).toEqual(["mori:private-form"]);
      for (const cell of ["north", "south", "level", "east"]) {
        expect([cell, diagnostics(stream, cell)]).toEqual([
          cell,
          cell === "south"
            ? ["mori:multiple-definitions", "mori:multiple-definitions"]
            : ["mori:multiple-definitions"],
        ]);
      }
      expect(stream.state.analysis?.cells["right"]?.parents).toEqual(["left"]);

      // The conformance suite's `x = 1` cell runs this way on a host without Python.
      const run = await notebook.run("python");

      expect(run.state).toMatchObject({ outcome: { kind: "failed" } });
      await until(() => latest(stream.state, "python").outcome !== undefined);
      expect(latest(stream.state, "python").outcome).toMatchObject({
        kind: "failed",
        error: { source: "mori", kind: "engine-unavailable" },
      });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);
  it("fails a reader whose staged value was damaged, and makes the value again on the next run", async () => {
    const opened = await setup(tier, [Engines.sql, Engines.js, Engines.lua]);
    const { s, notebook, stream } = opened;

    try {
      await ran(opened, "threshold");

      const captured = latest(stream.state, "threshold").execution?.id;
      const state = NodePath.join(s.root, ".state");
      const blobs = (await NodeFs.readdir(state, { recursive: true })).filter(
        (path) =>
          path.includes(NodePath.join("spool", "sha256") + NodePath.sep) &&
          path.endsWith(".json"),
      );

      expect(blobs).toHaveLength(1);
      // The same length as `500`, so only the digest tells the bytes apart.
      await NodeFs.writeFile(NodePath.join(state, blobs[0] ?? ""), "501");

      // The JavaScript engine already holds the value, so a reader in another engine
      // is the one that loads the staged bytes.
      data(
        await notebook.client.edit([
          {
            kind: "create_cell",
            cell: {
              id: "doubled",
              name: "doubled",
              code: "%%lua\nlocal doubled = threshold * 2",
            },
          },
        ]),
      );
      await until(() => stream.state.cells.has("doubled"));

      expect((await ran(opened, "doubled")).state).toMatchObject({
        outcome: { kind: "failed" },
      });
      expect(latest(stream.state, "doubled").outcome).toMatchObject({
        kind: "failed",
        error: {
          source: "mori",
          kind: "transfer",
          message: expect.stringContaining("do not match its digest"),
          related: [{ cell_id: "threshold" }],
        },
      });

      expect((await ran(opened, "doubled")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });

      const producer = latest(stream.state, "threshold").execution?.id;

      expect(producer).not.toBe(captured);
      expect(latest(stream.state, "doubled").dependsOn).toEqual({
        threshold: { execution_id: producer, update: 0 },
      });
      expect(
        latest(stream.state, "doubled").variables.map((item) => item.preview),
      ).toEqual(["1000"]);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("fails a SQL reader of a list with the engine's conversion message", async () => {
    const opened = await setup(
      document({
        data: "%%js\nconst data = [1, 2];",
        query: '%%sql\nrow = mo.sql(f"""SELECT {data} AS v""")',
      }),
    );
    const { s, stream } = opened;

    try {
      expect((await ran(opened, "data", "query")).state).toMatchObject({
        outcome: { kind: "failed" },
      });
      expect(latest(stream.state, "data").outcome).toEqual({ kind: "succeeded" });
      expect(latest(stream.state, "query").outcome).toMatchObject({
        kind: "failed",
        error: {
          source: "mori",
          kind: "transfer",
          message: "data is a list or an object, and SQL cells read scalars",
          related: [{ cell_id: "data" }],
        },
      });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("fails the cells of a name two engines define without running them, and skips their readers", async () => {
    const opened = await setup(
      document({
        a: "%%sql\nshared = 1",
        b: "%%js\nconst shared = 2;",
        reader: "%%js\nconst read = shared;",
      }),
    );
    const { s, stream } = opened;

    try {
      await until(() => diagnostics(stream, "a").includes("mori:multiple-definitions"));
      expect((await ran(opened, "a", "b", "reader")).state).toMatchObject({
        outcome: { kind: "failed" },
      });

      for (const cell of ["a", "b"]) {
        expect(latest(stream.state, cell).outcome).toMatchObject({
          kind: "failed",
          error: { source: "mori", kind: "multiple-definitions" },
        });
        expect(latest(stream.state, cell).execution?.state).toMatchObject({
          started_at: null,
        });
      }

      expect(latest(stream.state, "reader").outcome).toMatchObject({
        kind: "skipped",
        reason: "upstream-failed",
      });
      expect([...stream.state.variables.values()].map((item) => item.name)).toEqual([]);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("skips the reader of a name that two cells of another engine define", async () => {
    const opened = await setup(
      document({
        a: "%%lua\nlocal shared = 1",
        b: "%%lua\nlocal other = 2",
        reader: "%%js\nconst read = shared;",
      }),
      [Engines.js, Engines.lua],
    );
    const session = await attached(opened);

    try {
      await ran(opened, "a", "b");
      await opened.notebook.replace("b", "%%lua\nlocal shared = 2");
      await ran(opened, "b", "reader");
      expect(latest(opened.stream.state, "reader").outcome).toMatchObject({
        kind: "skipped",
        reason: "upstream-failed",
      });
      expect(await stale(session)).toEqual([]);
    } finally {
      session.close();
      opened.stream.close();
      await opened.s.close();
    }
  });

  it("refuses to hand over an object with a symbol key instead of dropping its field", async () => {
    const opened = await setup(
      document({
        plan: '%%js\nconst plan = { [Symbol("hidden")]: 1, keep: 3 };',
        size: '%%sql\nsize = mo.sql(f"""SELECT {plan} AS v""")',
      }),
    );
    const { s, stream } = opened;

    try {
      await ran(opened, "plan", "size");
      expect(latest(stream.state, "size").outcome).toMatchObject({
        kind: "failed",
        error: {
          kind: "transfer",
          message:
            "plan cannot cross to another engine: $ has the symbol key Symbol(hidden), which JSON cannot hold",
        },
      });
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("keeps an engine's earlier results current when a later segment or run reads the same table", async () => {
    const opened = await setup(
      document({
        rows: "%%sql\nSELECT * FROM (VALUES (1), (2), (3)) AS t(n)",
        total: "%%js\nconst total = rows.reduce((sum, row) => sum + row.n, 0);",
        doubled: "%%lua\nlocal doubled = total * 2",
        summary:
          "%%js\nconst summary = `${doubled} is twice ${total} from ${rows.length} rows`;\nsummary",
      }),
      [Engines.sql, Engines.js, Engines.lua],
    );
    const { s, stream } = opened;

    try {
      const run = await ran(opened, "rows", "total", "doubled", "summary");

      expect(stream.state.runs.get(run.id)?.state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(latest(stream.state, "summary").output?.data).toBe(
        "12 is twice 6 from 3 rows",
      );
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["rows", "current"],
          ["total", "current"],
          ["doubled", "current"],
          ["summary", "current"],
        ]),
      );

      // A later run of the reader alone finds the table still loaded.
      await ran(opened, "summary");
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["rows", "current"],
          ["total", "current"],
          ["doubled", "current"],
          ["summary", "current"],
        ]),
      );
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);

  it("keeps a producer current when only its presentation changes", async () => {
    const opened = await setup(tier);
    const { s, notebook, stream } = opened;

    try {
      await ran(opened, "threshold");

      const producer = latest(stream.state, "threshold").execution?.id;
      const cell = stream.state.cells.get("threshold");
      const edited = data(
        await notebook.client.edit([
          {
            kind: "replace_cell",
            base_etag: cell?.etag ?? "*",
            cell: {
              id: "threshold",
              name: "threshold",
              code: cell?.code ?? "",
              config: { ...cell?.config, column: 2 },
            },
          },
        ]),
      );

      await until(
        () =>
          stream.state.cells.get("threshold")?.etag === edited.cells["threshold"]?.etag,
      );
      expect((await ran(opened, "tier")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(latest(stream.state, "threshold").execution?.id).toBe(producer);
      expect(latest(stream.state, "tier").dependsOn).toEqual({
        threshold: { execution_id: producer, update: 0 },
      });
      expect(freshness(stream.state)).toEqual(
        new Map([
          ["threshold", "current"],
          ["tier", "current"],
        ]),
      );
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);
  it("refuses an oversized value after reading only the field that passed the limit", async () => {
    const opened = await setup(
      document({
        wide: [
          "%%js",
          "globalThis.visits = 0;",
          "const fields = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`k${index}`, index === 0 ? 'x'.repeat(17 * 1024 * 1024) : 'x']));",
          "const wide = new Proxy(fields, { getOwnPropertyDescriptor(target, key) { globalThis.visits += 1; return Reflect.getOwnPropertyDescriptor(target, key); } });",
        ].join("\n"),
        size: '%%sql\nsize = mo.sql(f"""SELECT {wide} AS v""")',
        visits: "%%js\nconst visits = globalThis.visits;",
      }),
    );
    const { s, stream } = opened;

    try {
      await ran(opened, "wide", "size");
      expect(latest(stream.state, "size").outcome).toMatchObject({
        kind: "failed",
        error: { kind: "transfer", message: expect.stringContaining("transfer limit") },
      });

      await ran(opened, "visits");
      expect(
        latest(stream.state, "visits").variables.map((item) => item.preview),
      ).toEqual(["1"]);
    } finally {
      stream.close();
      await s.close();
    }
  }, 60_000);
});

it("runs a cell an undo brought back again for the cells that read it", async () => {
  const { s, notebook, stream } = await setup(
    document({ a: "%%js\nconst x = 1;", b: "%%js\nconst y = x + 1;" }),
  );
  const id = Protocol.Schemas.CellId.make("a");
  const edit = (change: Protocol.Change) =>
    s.host.edit({ key: null, notebookId: notebook.id, body: { changes: [change] } });

  try {
    await ran({ s, notebook, stream }, "a");
    // Both edits land before the host analyzes either.
    await Effect.runPromise(
      Effect.andThen(
        edit({ kind: "delete_cell", id, base_etag: "*" }),
        edit({
          kind: "create_cell",
          cell: { id, name: "a", code: "%%js\nconst x = 1;" },
        }),
      ),
    );
    await ran({ s, notebook, stream }, "b");

    // The deletion took the result of `a`, so what `b` read must be a new one.
    const x = [...stream.state.variables.values()].find((item) => item.name === "x");
    const read = [...stream.state.executions.values()].findLast(
      (item) => item.cell_id === "b",
    );

    expect(x).toBeDefined();
    expect(read?.state).toMatchObject({ depends_on: { x: x?.revision } });
  } finally {
    await s.close();
  }
});
