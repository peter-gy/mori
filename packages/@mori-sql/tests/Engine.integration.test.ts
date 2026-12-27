import * as Child from "node:child_process";
import * as Fs2 from "node:fs";
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import * as Os from "node:os";
import { DuckDBPendingResult } from "@duckdb/node-api";
import { DatabaseSync } from "node:sqlite";
import * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Exit, Fiber, Option, Scope } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import type * as Relations from "@mori/protocol/Relations";
import * as DuckDb from "../src/DuckDbBackend.ts";
import * as Sqlite from "../src/SqliteBackend.ts";
import { makeRuntime, seed } from "../src/internal/runtime.ts";
import { settled } from "../src/internal/driver.ts";
import type { Driver } from "../src/internal/driver.ts";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

it("retains a lower-bound count for large DuckDB queries and an exact count at the preview limit", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const db = yield* DuckDb.open(":memory:");

        const large = yield* Effect.promise(() =>
          run(db.execute("SELECT i FROM range(10000000) t(i)")),
        );

        expect(large.rows).toHaveLength(100);
        expect(large.rows.at(-1)).toEqual(["99"]);
        expect(large.truncated).toBe(true);

        const exact = yield* Effect.promise(() =>
          run(db.execute("SELECT * FROM range(100)")),
        );

        expect(exact.count).toBe(100);
        expect(exact.truncated).toBeFalsy();
      }),
    ),
  );
});

it.live("cancels a DuckDB write before its native worker executes it", () =>
  Effect.gen(function* () {
    const db = yield* DuckDb.open(":memory:");
    yield* db.execute("SET threads = 1");
    yield* db.execute("CREATE TABLE writes(n INTEGER)");
    const getResult = DuckDBPendingResult.prototype.getResult;
    const queued = Promise.withResolvers<void>();
    using pending = vi.spyOn(DuckDBPendingResult.prototype, "getResult");
    pending.mockImplementationOnce(async function (this: DuckDBPendingResult) {
      queued.resolve();
      // The query is registered but its native worker starts only after the cancellation.
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      return getResult.call(this);
    });

    const write = yield* Effect.forkChild(db.execute("INSERT INTO writes VALUES (1)"));
    yield* Effect.promise(() => queued.promise);
    yield* Fiber.interrupt(write);

    expect((yield* db.execute("SELECT count(*) FROM writes")).rows).toEqual([["0"]]);
  }).pipe(Effect.scoped),
);

it.each(["sqlite", "duckdb"] as const)(
  "%s bounds string and blob previews",
  async (engine) => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const db = yield* (engine === "duckdb" ? DuckDb.open : Sqlite.open)(
            ":memory:",
          );

          const sql =
            engine === "duckdb"
              ? "SELECT repeat('x',10000), from_hex(repeat('ff',10000))"
              : "SELECT printf('%.*c',10000,'x'), zeroblob(10000)";

          const result = yield* Effect.promise(() => run(db.execute(sql)));
          expect(result.rows[0]).toEqual([
            "x".repeat(256) + "…",
            "0x" + (engine === "duckdb" ? "ff" : "00").repeat(127) + "…",
          ]);
        }),
      ),
    );
  },
);

it("restores SQLite execution after a failed worker open", async () => {
  const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-worker-"));
  const path = Path.join(dir, "scores.db");

  try {
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE scores(n); INSERT INTO scores VALUES(7)");
    db.close();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* Sqlite.open(path);
          yield* Effect.promise(async () => {
            await Fs.rename(path, path + ".bak");
            await expect(run(driver.execute("SELECT n FROM scores"))).rejects.toThrow();
            await Fs.rename(path + ".bak", path);
            expect((await run(driver.execute("SELECT n FROM scores"))).rows).toEqual([
              ["7"],
            ]);
          });
        }),
      ),
    );
  } finally {
    await Fs.rm(dir, { recursive: true, force: true });
  }
});

it("permits SQLite schema changes after a temporary view loses its source", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const db = yield* Sqlite.open(":memory:");
        yield* Effect.promise(async () => {
          await run(db.execute("CREATE TABLE src(n)"));
          await run(db.execute("CREATE TABLE other(n)"));
          await run(db.bind("preview", "SELECT n FROM src"));
          await run(db.execute("DROP TABLE src"));
          await run(db.execute("ALTER TABLE other RENAME TO renamed"));
          await run(db.execute("INSERT INTO renamed VALUES (4)"));
          expect(
            (await run(db.execute("WITH x AS (SELECT n FROM renamed) SELECT n FROM x")))
              .rows,
          ).toEqual([["4"]]);
        });
      }),
    ),
  );
});

it("runs the next SQLite statement on a fresh worker right after an interrupt", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const db = yield* Sqlite.open(":memory:");
        yield* Effect.promise(async () => {
          await run(db.execute("SELECT 1"));
          // A cancellation that lands before the run reaches the worker stops the idle
          // worker, and the run finishes before that process has closed.
          Effect.runSync(db.interrupt);
          expect((await run(db.execute("SELECT 42"))).rows).toEqual([["42"]]);
        });
      }),
    ),
  );
});

it("stops a cancelled in-memory SQLite catalog read and keeps the session's temporary tables", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const db = yield* Sqlite.open(":memory:");
        yield* Effect.promise(async () => {
          await run(db.execute("CREATE TEMP TABLE kept(n)"));
          await run(db.execute("INSERT INTO kept VALUES (1)"));
          await run(
            db.execute(
              "CREATE VIEW endless AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT i FROM n",
            ),
          );
          const endless = (await run(db.inspect)).relations.find(
            ({ name }) => name === "endless",
          );
          if (!endless) {
            throw new Error("Expected an in-memory SQLite catalog view");
          }
          await expect(
            run(
              db
                .queryCatalog(endless, { kind: "profile", column: 0 })
                .pipe(Effect.timeout(200)),
            ),
          ).rejects.toThrow();
          // A read left on the session worker would hold it for as long as the view runs.
          expect((await run(db.execute("SELECT n FROM kept"))).rows).toEqual([["1"]]);
        });
      }),
    ),
  );
});

it("reads the in-memory SQLite session's committed rows through the catalog", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const db = yield* Sqlite.open(":memory:");
        yield* Effect.promise(async () => {
          await run(db.execute("CREATE TABLE items(n)"));
          await run(db.execute("INSERT INTO items VALUES (1), (2)"));
          const items = (await run(db.inspect)).relations.find(
            ({ name }) => name === "items",
          );
          if (!items) {
            throw new Error("Expected an in-memory SQLite catalog table");
          }
          const total = async () => {
            const result = await run(
              db.queryCatalog(items, { kind: "page", offset: 0, limit: 10 }),
            );
            return result.total;
          };
          expect(await total()).toBe(2);
          await run(db.execute("BEGIN"));
          await run(db.execute("INSERT INTO items VALUES (3)"));
          expect(await total()).toBe(2);
          await run(db.execute("COMMIT"));
          expect(await total()).toBe(3);
          await run(db.execute("BEGIN"));
          await run(db.execute("INSERT INTO items VALUES (4)"));
          await run(db.execute("ROLLBACK"));
          expect(await total()).toBe(3);
          await run(db.execute("DELETE FROM items WHERE n = 1"));
          expect(await total()).toBe(2);
        });
      }),
    ),
  );
});

it("closes a runtime whose driver never settles the interrupted query", async () => {
  const started = Promise.withResolvers<void>();

  const idle = Effect.void;
  const unused = Effect.die(new Error("The run never gets this far"));
  const driver: Driver = {
    catalog: { engine: "duckdb", version: "test", path: ":memory:", relations: [] },
    inspect: Effect.succeed({ relations: [], schemas: [] }),
    inspectTemporary: Effect.succeed([]),
    selectionSources: () => Effect.succeed([]),
    stableFunctions: () => Effect.succeed([]),
    readTable: () => unused,
    execute: () =>
      settled(() => {
        started.resolve();

        return new Promise(() => {});
      }),
    queryCatalog: () => unused,
    queryRelation: () => unused,
    exportRelation: () => unused,
    releaseRelation: () => idle,
    bind: () => idle,
    materialize: () => idle,
    discard: () => idle,
    interrupt: idle,
    reset: idle,
    watchSession: () => idle,
    validate: () => Effect.succeed(undefined),
    copy: () => idle,
  };

  const doc = Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("db"),
    cells: [{ id: Protocol.Schemas.CellId.make("a"), code: "SELECT 1" }],
  });

  const ctx: Backend.Context = {
    notebookId: doc.notebookId,
    document: doc,
    report: () => Effect.void,
  };

  const scope = Scope.makeUnsafe();

  try {
    const { backend } = await Effect.runPromise(
      makeRuntime(driver, ctx, new Map(), {}, undefined).pipe(Scope.provide(scope)),
    );

    await Effect.runPromise(
      backend.runCells({
        runId: Protocol.Schemas.RunId.make("r"),
        document: doc,
        cellIds: [Protocol.Schemas.CellId.make("a")],
      }),
    );
    await started.promise;
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

it("invalidates a large SQLite table after an update beyond the sample budget", async () => {
  const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-watch-"));
  const path = Path.join(dir, "large.db");
  const writer = new DatabaseSync(path);

  try {
    writer.exec(
      "CREATE TABLE readings(n); WITH RECURSIVE nums(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM nums WHERE i<10000) INSERT INTO readings SELECT i FROM nums",
    );
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* Sqlite.open(path);
          yield* Effect.promise(async () => {
            const external = driver.external;
            if (!external) {
              throw new Error("Expected change detection for a database file");
            }
            expect(await run(external.changes(Effect.map(Option.some)))).toEqual([]);
            await run(external.observe("readings"));
            writer.exec("UPDATE readings SET n=-1 WHERE rowid=10000");
            expect(await run(external.changes(Effect.map(Option.some)))).toEqual([
              { table: "readings", certain: false },
            ]);
            expect(await run(external.changes(Effect.map(Option.some)))).toEqual([]);
          });
        }),
      ),
    );
  } finally {
    writer.close();
    await Fs.rm(dir, { recursive: true, force: true });
  }
});

it.live("starts nothing of a run cancelled as soon as the notebook hands it over", () =>
  Effect.gen(function* () {
    const reports: Array<Backend.Event> = [];
    const driver = yield* DuckDb.open(":memory:");
    const doc = Document.make({
      notebookId: Protocol.Schemas.NotebookId.make("db"),
      cells: [{ id: Protocol.Schemas.CellId.make("a"), code: "SELECT 1" }],
    });
    const { backend } = yield* makeRuntime(
      driver,
      {
        notebookId: doc.notebookId,
        document: doc,
        report: (event) =>
          Effect.sync(() => {
            reports.push(event);
          }),
      },
      new Map(),
      {},
      undefined,
    );
    const runId = Protocol.Schemas.RunId.make("r");

    yield* backend.runCells({
      runId,
      document: doc,
      cellIds: [Protocol.Schemas.CellId.make("a")],
    });
    yield* backend.cancel(runId);

    for (let attempt = 0; attempt < 400; attempt++) {
      if (reports.some((event) => event._tag === "RunDone")) {
        break;
      }

      yield* Effect.sleep(10);
    }

    expect(reports.some((event) => Backend.Event.$is("Started")(event))).toBe(false);
    expect(reports.find((event) => event._tag === "RunDone")).toMatchObject({
      outcome: "cancelled",
    });
  }).pipe(Effect.scoped),
);

it.live("skips nothing of a run cancelled as soon as the notebook hands it over", () =>
  Effect.gen(function* () {
    const reports: Array<Backend.Event> = [];
    const driver = yield* DuckDb.open(":memory:");
    const doc = Document.make({
      notebookId: Protocol.Schemas.NotebookId.make("db"),
      cells: [
        {
          id: Protocol.Schemas.CellId.make("off"),
          code: "SELECT 1",
          config: {
            column: null,
            disabled: true,
            hide_code: false,
            expand_output: false,
          },
        },
        { id: Protocol.Schemas.CellId.make("a"), code: "SELECT 2" },
      ],
    });
    const { backend } = yield* makeRuntime(
      driver,
      {
        notebookId: doc.notebookId,
        document: doc,
        report: (event) =>
          Effect.sync(() => {
            reports.push(event);
          }),
      },
      new Map(),
      {},
      undefined,
    );
    const runId = Protocol.Schemas.RunId.make("r");

    yield* backend.runCells({
      runId,
      document: doc,
      cellIds: [Protocol.Schemas.CellId.make("off"), Protocol.Schemas.CellId.make("a")],
    });
    yield* backend.cancel(runId);

    for (let attempt = 0; attempt < 400; attempt++) {
      if (reports.some((event) => event._tag === "RunDone")) {
        break;
      }

      yield* Effect.sleep(10);
    }

    // The run's remaining executions end cancelled with it, the disabled one included.
    expect(reports.some((event) => Backend.Event.$is("Completed")(event))).toBe(false);
    expect(reports.find((event) => event._tag === "RunDone")).toMatchObject({
      outcome: "cancelled",
    });
  }).pipe(Effect.scoped),
);

it.live(
  "reports nothing from a change sample that finishes after its runtime stopped",
  () =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-sample-"))),
        (path) => Effect.promise(() => Fs.rm(path, { recursive: true, force: true })),
      );
      const path = Path.join(directory, "papers.db");
      const write = (sql: string) => {
        const writer = new DatabaseSync(path);

        try {
          writer.exec(sql);
        } finally {
          writer.close();
        }
      };

      write(
        "CREATE TABLE papers(id INTEGER PRIMARY KEY, title TEXT); INSERT INTO papers VALUES (1, 'first')",
      );

      const driver = yield* Sqlite.open(path);
      const external = driver.external;

      if (external === undefined) {
        return yield* Effect.die(new Error("The SQLite driver reports no changes"));
      }

      // The next change check waits for the gate before it reads.
      let held: Promise<void> | null = null;
      const gate = Promise.withResolvers<void>();
      const gated: Driver = {
        ...driver,
        external: {
          ...external,
          changes: (borrow) =>
            Effect.suspend(() => {
              const waiting = held;

              held = null;
              return Effect.promise(async () => waiting).pipe(
                Effect.andThen(external.changes(borrow)),
              );
            }),
        },
      };
      const { cells, relations } = seed(driver.catalog);
      const document = Document.make({
        notebookId: Protocol.Schemas.NotebookId.make("db"),
        cells,
      });
      const reports: Array<Backend.Event> = [];
      const runtime = yield* makeRuntime(
        gated,
        {
          notebookId: document.notebookId,
          document,
          report: (event) =>
            Effect.sync(() => {
              reports.push(event);
            }),
        },
        relations,
        { pollIntervalMs: 0 },
        undefined,
      );
      const reported = (tag: Backend.Event["_tag"]) =>
        Effect.gen(function* () {
          for (let attempt = 0; attempt < 400; attempt++) {
            if (reports.some((event) => event._tag === tag)) {
              return;
            }
            yield* Effect.sleep(10);
          }
          expect.fail(`The engine reported no ${tag}`);
        });
      const runtimeId = Protocol.Schemas.RuntimeId.make("rt");

      yield* runtime.backend.start(runtimeId);
      yield* runtime.backend.runCells({
        runId: Protocol.Schemas.RunId.make("r"),
        document,
        cellIds: cells.map((cell) => cell.id),
      });
      yield* reported("RunDone");
      // A sample taken while the runtime lives reports the write.
      write("UPDATE papers SET title = 'second' WHERE id = 1");
      yield* runtime.checkExternalChanges();
      expect(reports.some((event) => event._tag === "VariableUpdated")).toBe(true);

      write("UPDATE papers SET title = 'third' WHERE id = 1");
      held = gate.promise;

      const sampling = yield* Effect.forkChild(
        Effect.ignore(runtime.checkExternalChanges()),
      );

      yield* Effect.sleep(20);
      yield* runtime.backend.stop(runtimeId);
      yield* reported("Stopped");
      gate.resolve();
      yield* Fiber.join(sampling);

      const end = reports.findIndex((event) => event._tag === "Stopped");

      expect(
        reports.slice(end + 1).filter((event) => event._tag === "VariableUpdated"),
      ).toEqual([]);
    }).pipe(Effect.scoped),
);

async function total(db: Driver, relation: Relations.Descriptor) {
  const page = await run(
    db.queryRelation(relation, { kind: "page", offset: 0, limit: 1 }),
  );
  return page.total;
}

describe.each([
  {
    engine: "duckdb",
    open: DuckDb.open,
    endless: "SELECT i FROM range(10000000000) AS items(i)",
    wide: "SELECT i, md5(i::VARCHAR) || repeat('x', 4000) AS cell FROM range(10000000000) AS items(i)",
    exact: "SELECT i FROM range(5000) AS items(i)",
  },
  {
    engine: "sqlite",
    open: Sqlite.open,
    endless:
      "WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items) SELECT i FROM items",
    wide: "WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items) SELECT i, hex(randomblob(2000)) AS cell FROM items",
    exact:
      "WITH RECURSIVE items(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM items WHERE i<4999) SELECT i FROM items",
  },
] as const)("$engine retained result budget", ({ open, endless, wide, exact }) => {
  const retained = (
    sql: string,
    retain: { rows: number; bytes: number },
    check: (
      result: Effect.Success<ReturnType<Driver["execute"]>>,
      db: Driver,
    ) => Promise<void>,
  ) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const db = yield* open(":memory:", true, [], retain);
          yield* Effect.promise(async () => {
            const result = await run(db.execute(sql, "budget"));
            try {
              await check(result, db);
            } finally {
              await run(db.releaseRelation("budget"));
            }
          });
        }),
      ),
    );

  it("keeps the first rows of an endless result and marks it truncated", async () => {
    await retained(
      endless,
      { rows: 5000, bytes: 64 * 1024 * 1024 },
      async (result, db) => {
        expect(result.relation).toMatchObject({ rows: 5000, truncated: true });
        expect(result.truncated).toBe(true);
        expect(result.rows[0]).toEqual(["0"]);
        if (!result.relation) {
          throw new Error("Expected a retained relation");
        }
        expect(await total(db, result.relation)).toBe(5000);
      },
    );
  });

  it("stops an endless wide result near the byte budget", async () => {
    const bytes = 8 * 1024 * 1024;
    await retained(wide, { rows: 1_000_000, bytes }, async (result, db) => {
      const relation = result.relation;
      if (!relation) {
        throw new Error("Expected a retained relation");
      }
      expect(relation.truncated).toBe(true);
      // Each row holds about 4 KB, so the budget admits a few thousand rows.
      expect(relation.rows).toBeGreaterThan(1000);
      expect(relation.rows).toBeLessThan(10_000);
      expect(await total(db, relation)).toBe(relation.rows);
    });
  });

  it("retains a result that ends exactly at the row budget in full", async () => {
    await retained(exact, { rows: 5000, bytes: 64 * 1024 * 1024 }, async (result) => {
      expect(result.relation).toEqual({
        revision: "budget",
        columns: [expect.objectContaining({ name: "i" })],
        rows: 5000,
      });
      expect(result.truncated).toBeUndefined();
    });
  });
});

describe.each([
  { engine: "duckdb", open: DuckDb.open },
  { engine: "sqlite", open: Sqlite.open },
] as const)("$engine retained reads", ({ open }) => {
  it("pages retained results while another export is still writing", async () => {
    const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-export-"));
    // Opening a FIFO for writing blocks until a reader opens it, so the export stays in flight.
    const fifo = Path.join(dir, "held.parquet");
    Child.execFileSync("mkfifo", [fifo]);
    const scope = Scope.makeUnsafe();
    let drained: Promise<Buffer> | undefined;
    const drain = () => {
      drained ??= new Promise<Buffer>((resolve, reject) => {
        const chunks: Array<Buffer> = [];
        Fs2.createReadStream(fifo)
          .on("data", (chunk) => chunks.push(Buffer.from(chunk)))
          .on("error", reject)
          .on("close", () => resolve(Buffer.concat(chunks)));
      });
      return drained;
    };
    try {
      const driver = await Effect.runPromise(
        open(":memory:", true).pipe(Scope.provide(scope)),
      );
      const held: Driver = {
        ...driver,
        exportRelation: (relation, selection) => {
          const file = Path.join(dir, "written.parquet");
          return Effect.andThen(
            driver.exportRelation(relation, selection, file),
            Effect.promise(async () => Fs.writeFile(fifo, await Fs.readFile(file))),
          );
        },
      };
      const doc = Document.make({
        notebookId: Protocol.Schemas.NotebookId.make("db"),
        cells: [
          { id: Protocol.Schemas.CellId.make("a"), code: "SELECT 1 AS n" },
          { id: Protocol.Schemas.CellId.make("b"), code: "SELECT 2 AS n" },
        ],
      });
      const shown: Array<{ executionId: Protocol.ExecutionId; revision: string }> = [];
      const done = Promise.withResolvers<void>();
      const { backend } = await Effect.runPromise(
        makeRuntime(
          held,
          {
            notebookId: doc.notebookId,
            document: doc,
            report: (event) =>
              Effect.sync(() => {
                if (event._tag === "OutputDisplayed" && event.relation) {
                  shown.push({
                    executionId: event.executionId,
                    revision: event.relation.revision,
                  });
                }
                if (event._tag === "RunDone") {
                  done.resolve();
                }
              }),
          },
          new Map(),
          {},
          undefined,
        ).pipe(Scope.provide(scope)),
      );
      const runId = Protocol.Schemas.RunId.make("r");
      await Effect.runPromise(
        backend.runCells({
          runId,
          document: doc,
          cellIds: [
            Protocol.Schemas.CellId.make("a"),
            Protocol.Schemas.CellId.make("b"),
          ],
        }),
      );
      await done.promise;
      const [first, second] = shown;
      const page = { kind: "page", offset: 0, limit: 10 } as const;
      if (!first || !second) {
        throw new Error("Expected two retained results");
      }

      let exported = false;
      const exporting = Effect.runPromise(
        backend.exportRelation(
          first.executionId,
          first.revision,
          "parquet",
          {},
          "unused",
        ),
      ).then((written) => {
        exported = true;
        return written;
      });
      expect(
        await Effect.runPromise(
          backend.queryRelation(second.executionId, second.revision, page),
        ),
      ).toMatchObject({ total: 1, rows: [["2"]] });
      expect(
        await Effect.runPromise(
          backend.queryRelation(first.executionId, first.revision, page),
        ),
      ).toMatchObject({ total: 1, rows: [["1"]] });
      expect(exported).toBe(false);

      let forgotten = false;
      const forgetting = Effect.runPromise(backend.forget(runId)).then(() => {
        forgotten = true;
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      // The export still reads the retained file, so forgetting it waits.
      expect(forgotten).toBe(false);

      expect((await drain()).subarray(0, 4).toString()).toBe("PAR1");
      expect(await exporting).toBe(true);
      await forgetting;
      expect(
        await Effect.runPromise(
          backend.queryRelation(second.executionId, second.revision, page),
        ),
      ).toBeNull();
    } finally {
      void drain();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await Fs.rm(dir, { recursive: true, force: true });
    }
  });
});
