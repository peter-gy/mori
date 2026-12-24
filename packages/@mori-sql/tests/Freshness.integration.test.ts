/**
 * A result reads as current exactly while the database holds what it showed, however
 * the statements of other cells ended.
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Fiber, Schema } from "effect";
import type { Driver } from "../src/internal/driver.ts";
import { start } from "./session.ts";

const cells = {
  made: "CREATE TABLE t(x INTEGER UNIQUE)",
  reader: "SELECT count(*) AS n FROM t",
};
type Session = Effect.Success<ReturnType<typeof start>>;

/** Adds one cell to the document and runs it, without rerunning the table's cell. */
const runs = Effect.fnUntraced(function* (s: Session, id: string, code: string) {
  s.edit({ ...cells, [id]: code });
  return (yield* s.run(id)).outcome;
});

/** Runs the reader again and answers the count it shows. */
const count = Effect.fnUntraced(function* (s: Session) {
  s.edit(cells);
  expect((yield* s.run("reader")).outcome).toBe("succeeded");
  return (yield* s.read("reader"))?.first;
});

const directory = Effect.acquireRelease(
  Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-freshness-"))),
  (path) => Effect.promise(() => Fs.rm(path, { recursive: true, force: true })),
);

describe.each(["sqlite", "duckdb"] as const)("a %s reader", (engine) => {
  it.live.each([
    [
      "committed before it failed",
      "BEGIN; INSERT INTO t VALUES (1); COMMIT; SELECT no",
    ],
    ["spelled the table's schema", "INSERT INTO main.t VALUES (1)"],
  ])("is outdated by a cell that %s", ([, code]) =>
    Effect.gen(function* () {
      const s = yield* start(engine, cells);
      yield* s.run("made");
      expect(s.current("reader")).toBe(true);
      yield* runs(s, "writer", code);

      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("1");
    }).pipe(Effect.scoped),
  );

  it.live("stays current when a failed cell's changes were rolled back", () =>
    Effect.gen(function* () {
      const s = yield* start(engine, cells);
      yield* s.run("made");
      const outcome = yield* runs(
        s,
        "writer",
        "INSERT INTO t VALUES (1); INSERT INTO t VALUES (1)",
      );

      expect(outcome).toBe("failed");
      expect(s.current("reader")).toBe(true);
      expect(yield* count(s)).toBe("0");
    }).pipe(Effect.scoped),
  );

  it.live("follows its table through a transaction that is rolled back", () =>
    Effect.gen(function* () {
      const s = yield* start(engine, { ...cells, kept: "SELECT 'kept' AS tag" });
      yield* s.run("made", "kept");
      yield* runs(s, "opening", "BEGIN; INSERT INTO t VALUES (1)");
      expect(yield* count(s)).toBe("1");
      expect(s.current("reader")).toBe(true);
      yield* runs(s, "undo", "ROLLBACK");

      expect(s.current("reader")).toBe(false);
      expect(s.current("opening")).toBe(false);
      expect(yield* count(s)).toBe("0");
    }).pipe(Effect.scoped),
  );

  it.live("stays current when the transaction it read inside commits", () =>
    Effect.gen(function* () {
      const s = yield* start(engine, cells);
      yield* s.run("made");
      yield* runs(s, "opening", "BEGIN; INSERT INTO t VALUES (1)");
      expect(yield* count(s)).toBe("1");
      expect(yield* runs(s, "commit", "COMMIT")).toBe("succeeded");

      expect(s.current("reader")).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("reads a query again after the transaction that bound it rolled back", () =>
    Effect.gen(function* () {
      const codes = { query: "SELECT 7 AS x", reader: "SELECT x FROM query" };
      const s = yield* start(engine, { ...codes, open: "BEGIN", undo: "ROLLBACK" });
      yield* s.run("open");
      yield* s.run("query");
      yield* s.run("undo");
      s.edit(codes);

      expect(yield* s.run("reader")).toEqual({
        outcome: "succeeded",
        cells: ["query", "reader"],
      });
    }).pipe(Effect.scoped),
  );

  it.live("never answers from a query a rollback brought back", () =>
    Effect.gen(function* () {
      const reader = "SELECT x FROM query";
      const s = yield* start(engine, { query: "SELECT 1 AS x", reader });
      yield* s.run("query");
      const edited = { query: "SELECT 2 AS x", reader, open: "BEGIN" };
      s.edit(edited);
      yield* s.run("open");
      yield* s.run("query");
      expect((yield* s.read("reader"))?.first).toBe("2");
      s.edit({ reader, undo: "ROLLBACK" });
      yield* s.run("undo");

      expect((yield* s.run("reader")).outcome).toBe("failed");
    }).pipe(Effect.scoped),
  );

  it.live("never reads a view of a failed cell that left the document", () =>
    Effect.gen(function* () {
      const reader = "SELECT x FROM leaked";
      const s = yield* start(engine, {
        failing: "CREATE TEMP VIEW leaked AS SELECT 1 AS x; SELECT no",
        reader,
      });
      expect((yield* s.run("failing")).outcome).toBe("failed");
      s.edit({ reader });

      expect((yield* s.run("reader")).outcome).toBe("failed");
    }).pipe(Effect.scoped),
  );

  it.live.each([
    ["writes its table", "INSERT INTO t VALUES (1)"],
    ["commits and then fails", "BEGIN; INSERT INTO t VALUES (1); COMMIT; SELECT no"],
  ])("is outdated by scratch code that %s", ([, code]) =>
    Effect.gen(function* () {
      // The second reader goes through the cell's own name for its table.
      const s = yield* start(engine, { ...cells, named: "SELECT count(*) FROM made" });
      yield* s.run("made");
      expect(s.current("named")).toBe(true);
      yield* s.execute(code);

      expect(s.current("reader")).toBe(false);
      expect(s.current("named")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("is outdated by scratch code that binds the name it reads", () =>
    Effect.gen(function* () {
      const s = yield* start(engine, {
        query: "SELECT 1 AS x",
        reader: "SELECT x FROM query",
      });
      yield* s.run("query");
      const { outcome } = yield* s.execute(
        engine === "sqlite"
          ? "CREATE TEMP VIEW query AS SELECT 99 AS x"
          : "CREATE OR REPLACE TEMP VIEW query AS SELECT 99 AS x",
      );

      expect(outcome).toBe("succeeded");
      expect(s.current("reader")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("is outdated by a write that finished as its run was cancelled", () =>
    Effect.gen(function* () {
      // The cancellation arrives once the engine answered and before the cell ends.
      let cancel: Effect.Effect<void> | undefined;
      const released: Array<string> = [];
      const s = yield* start(engine, cells, {
        wrap: (driver: Driver): Driver => ({
          ...driver,
          execute: (sql, revision) =>
            driver
              .execute(sql, revision)
              .pipe(
                Effect.tap(() =>
                  sql.startsWith("INSERT") && cancel !== undefined
                    ? cancel
                    : Effect.void,
                ),
              ),
          releaseRelation: (revision) => {
            released.push(revision);
            return driver.releaseRelation(revision);
          },
        }),
      });
      yield* s.run("made");
      s.edit({ ...cells, writer: "INSERT INTO t VALUES (1)" });
      cancel = Effect.suspend(() => s.backend.cancel(s.runId()));
      expect((yield* s.run("writer")).outcome).toBe("cancelled");
      cancel = undefined;
      const writer = s.events.findLast((event) => event._tag === "Started");
      // Nobody can read the rows the engine retained for the cancelled cell.
      expect(released).toContain(writer?._tag === "Started" && writer.executionId);

      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("1");
    }).pipe(Effect.scoped),
  );
});

const shared = [
  "INSERT INTO t SELECT coalesce(max(x), 0) + 1 FROM t",
  "INSERT INTO t SELECT max(x) FROM t",
  "DELETE FROM t WHERE x = 1",
  "SELECT no",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
];
const statements = {
  duckdb: shared,
  sqlite: [
    ...shared,
    "INSERT OR FAIL INTO t SELECT max(x) + column1 FROM t, (VALUES (1), (2), (2)) GROUP BY rowid",
    "INSERT OR ROLLBACK INTO t SELECT max(x) FROM t",
    "SAVEPOINT here",
    "ROLLBACK TO here",
    "RELEASE here",
  ],
};
const below = (count: number) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: count - 1 })),
  );

/**
 * Cells of `specs/SessionFreshness.tla.ts` against the engines themselves: what a client
 * reads as current is what the session answers.
 */
describe.each(["sqlite", "duckdb"] as const)("any %s cells", (engine) => {
  const choices = statements[engine];
  const cell = Arbitrary.all({
    code: Arbitrary.array(below(choices.length), { minLength: 1, maxLength: 4 }),
    scratch: below(4),
    /** Milliseconds until the run is cancelled, or 4 and more for never. */
    patience: below(12),
  });

  it.effect.prop(
    "outdate a reader exactly when they may have changed its table",
    { cells: Arbitrary.array(cell, { minLength: 2, maxLength: 9 }) },
    ({ cells: writers }) =>
      Effect.promise(() =>
        Effect.runPromise(
          Effect.gen(function* () {
            const s = yield* start(engine, cells);
            yield* s.run("made");
            // An aborted transaction answers nothing, and no result can be compared.
            const rows = Effect.map(
              Effect.result(s.driver.execute("SELECT x FROM t ORDER BY x")),
              (result) =>
                result._tag === "Success" ? JSON.stringify(result.success.rows) : null,
            );
            let saw = yield* rows;

            for (const { code, scratch, patience } of writers) {
              const sql = code.map((i) => choices[i] ?? "SELECT 1").join("; ");
              if (scratch === 0) {
                yield* s.execute(sql);
              } else {
                s.edit({ ...cells, writer: sql });
                const run = yield* s.submit("writer");
                if (patience < 4) {
                  yield* Effect.sleep(patience);
                  yield* s.backend.cancel(run.runId);
                }
                yield* run.done;
              }
              const now = yield* rows;
              if (now === null) {
                continue;
              }
              if (s.current("reader")) {
                expect(now, sql).toBe(saw);
              }
              s.edit(cells);
              expect((yield* s.run("reader")).outcome).toBe("succeeded");
              saw = yield* rows;
              expect(s.current("reader")).toBe(true);
            }
          }).pipe(Effect.scoped),
        ),
      ),
    { timeout: 120_000, arbitrary: { runs: 15, seed: 5, maxShrinks: 30 } },
  );
});

describe("a SQLite reader", () => {
  const partial = "INSERT OR FAIL INTO t VALUES (1), (2), (2)";

  it.live("is outdated by the rows a failed statement kept", () =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", cells);
      yield* s.run("made");
      expect(yield* runs(s, "writer", partial)).toBe("failed");

      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("2");
    }).pipe(Effect.scoped),
  );

  it.live("is outdated by a statement that rolled back the open transaction", () =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", cells);
      yield* s.run("made");
      yield* runs(s, "opening", "BEGIN; INSERT INTO t VALUES (1)");
      expect(yield* count(s)).toBe("1");
      yield* runs(s, "failing", "INSERT OR ROLLBACK INTO t VALUES (1)");

      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("0");
    }).pipe(Effect.scoped),
  );

  it.live("keeps what came before the savepoint a cell returns to", () =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", {
        ...cells,
        opening: "BEGIN; INSERT INTO t VALUES (1)",
        mark: "SAVEPOINT here",
        writer: "INSERT INTO t VALUES (2)",
        back: "ROLLBACK TO here",
      });
      yield* s.run("made", "reader");
      // Running the cell that makes the table ran its writers, and here they run in turn.
      yield* s.execute("ROLLBACK; DELETE FROM t");
      for (const id of ["opening", "mark", "writer", "reader"]) {
        expect((yield* s.run(id)).outcome).toBe("succeeded");
      }
      expect((yield* s.read("reader"))?.first).toBe("2");
      const before = s.unbound().length;
      yield* s.run("back");

      expect(s.current("reader")).toBe(false);
      expect(s.unbound().slice(before)).toEqual(["mark", "writer", "reader"]);
      yield* s.run("reader");
      expect((yield* s.read("reader"))?.first).toBe("1");
    }).pipe(Effect.scoped),
  );

  it.live.each([
    [
      "trigger",
      "CREATE TRIGGER copy AFTER INSERT ON source BEGIN INSERT INTO t VALUES (new.x); END",
      "INSERT INTO source VALUES (5)",
    ],
    [
      "cascade",
      "PRAGMA foreign_keys = ON; INSERT INTO source VALUES (1); CREATE TABLE child(x REFERENCES source(x) ON DELETE CASCADE); INSERT INTO child VALUES (1)",
      "DELETE FROM source",
    ],
  ])("is outdated by a write that reaches its table by a %s", ([kind, link, write]) =>
    Effect.gen(function* () {
      const codes = {
        ...cells,
        source: "CREATE TABLE source(x INTEGER PRIMARY KEY)",
        ...(kind === "cascade" && {
          child:
            "CREATE TABLE child(x REFERENCES source(x) ON DELETE CASCADE); INSERT INTO child VALUES (1)",
          reader: "SELECT count(*) AS n FROM child",
        }),
      };
      const s = yield* start("sqlite", codes);
      yield* s.run("made");
      yield* s.run("source");
      for (const statement of link.split(/; (?=INSERT INTO source|CREATE)/)) {
        if (!statement.startsWith("CREATE TABLE")) {
          yield* s.driver.execute(statement);
        }
      }
      if (kind === "cascade") {
        yield* s.run("child");
      }
      yield* s.run("reader");
      expect(s.current("reader")).toBe(true);
      s.edit({ ...codes, writer: write });
      expect((yield* s.run("writer")).outcome).toBe("succeeded");

      expect(s.current("reader")).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("follows a table its notebook made inside a database file", () =>
    Effect.gen(function* () {
      const path = Path.join(yield* directory, "notes.db");
      new DatabaseSync(path).close();
      const s = yield* start("sqlite", cells, { path });
      yield* s.run("made");
      yield* runs(s, "writer", "INSERT INTO t VALUES (1)");
      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("1");

      using other = new DatabaseSync(path);
      other.exec("INSERT INTO t VALUES (2)");
      yield* s.checkExternalChanges();
      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("2");
    }).pipe(Effect.scoped),
  );

  it.live("sees another program's change that lands right after a cell's COMMIT", () =>
    Effect.gen(function* () {
      const path = Path.join(yield* directory, "notes.db");
      using other = new DatabaseSync(path);
      const s = yield* start("sqlite", cells, {
        path,
        wrap: (driver) => ({
          ...driver,
          execute: (sql, revision) =>
            driver.execute(sql, revision).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (sql === "COMMIT") {
                    other.exec("INSERT INTO t VALUES (2)");
                  }
                }),
              ),
            ),
        }),
      });
      yield* s.run("made");
      yield* runs(s, "opening", "BEGIN; INSERT INTO t VALUES (1)");
      expect(yield* count(s)).toBe("1");
      expect(yield* runs(s, "commit", "COMMIT")).toBe("succeeded");

      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("2");
    }).pipe(Effect.scoped),
  );

  it.live("keeps a writer outdated by another program's change to what it read", () =>
    Effect.gen(function* () {
      const path = Path.join(yield* directory, "notes.db");
      using other = new DatabaseSync(path);
      other.exec(
        "CREATE TABLE source(x); CREATE TABLE t(x); INSERT INTO source VALUES (1)",
      );
      const codes = { from: "SELECT * FROM source", to: "SELECT * FROM t" };
      const writer = "INSERT INTO t SELECT x FROM source";
      // The other program commits right after the cell read the table.
      const s = yield* start("sqlite", codes, {
        path,
        wrap: (driver) => ({
          ...driver,
          execute: (sql, revision) =>
            driver.execute(sql, revision).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (sql === writer) {
                    other.exec("UPDATE source SET x = x + 1");
                  }
                }),
              ),
            ),
        }),
      });
      const seeded = {
        "rel-main.source": "CREATE TABLE source(x)",
        "rel-main.t": "CREATE TABLE t(x)",
        writer,
      };
      s.edit(seeded);
      yield* s.run("rel-main.source", "rel-main.t");
      expect((yield* s.run("writer")).outcome).toBe("succeeded");

      expect(s.current("writer")).toBe(false);
    }).pipe(Effect.scoped),
  );
});

describe("a DuckDB transaction that an error aborted", () => {
  const aborted = Effect.gen(function* () {
    const kept = { ...cells, query: "SELECT 1 AS x" };
    const s = yield* start("duckdb", kept);
    yield* s.run("made", "query");
    s.edit({ ...kept, opening: "BEGIN; INSERT INTO t VALUES (1)" });
    yield* s.run("opening");
    s.edit({ ...kept, failing: "INSERT INTO t VALUES (1)" });
    yield* s.run("reader");
    expect((yield* s.run("failing")).outcome).toBe("failed");
    return s;
  });

  it.live("ends with a ROLLBACK after a cell left the document", () =>
    Effect.gen(function* () {
      const s = yield* aborted;
      // The query's view has to go, and the aborted transaction refuses to drop it.
      expect(yield* runs(s, "undo", "ROLLBACK")).toBe("succeeded");

      expect(yield* count(s)).toBe("0");
      s.edit({ late: "SELECT x FROM query" });
      expect((yield* s.run("late")).outcome).toBe("failed");
    }).pipe(Effect.scoped),
  );

  it.live("fails a COMMIT, which keeps none of its changes", () =>
    Effect.gen(function* () {
      const s = yield* aborted;
      expect(yield* runs(s, "commit", "COMMIT")).toBe("failed");

      expect(s.current("reader")).toBe(false);
      expect(yield* count(s)).toBe("0");
    }).pipe(Effect.scoped),
  );
});

describe("a DuckDB transaction that a cell left open", () => {
  const page = { kind: "page", offset: 0, limit: 10 } as const;
  type Read = (s: Session, name: string) => Effect.Effect<unknown, unknown>;
  const reads: ReadonlyArray<readonly [string, Read]> = [
    ["value", (s, name) => s.read(name)],
    [
      "Database pane page",
      (s, name) =>
        Effect.gen(function* () {
          const temporary = yield* s.driver.inspectTemporary;
          const relation = temporary.find((item) => item.name === name);
          if (relation === undefined) {
            throw new Error(`No relation ${name}`);
          }
          return yield* s.driver.queryCatalog(relation, page);
        }),
    ],
  ];
  const made = "CREATE TABLE t(x VARCHAR)";
  const reader = "SELECT count(*) AS n FROM t";

  it.live.each(reads)("outlives a client that leaves a %s", ([, read]) =>
    Effect.gen(function* () {
      const codes = { made, reader, sorted: "SELECT md5(x) AS m FROM t ORDER BY m" };
      const s = yield* start("duckdb", codes);
      yield* s.run("made");
      s.edit({
        ...codes,
        open: "BEGIN; INSERT INTO t SELECT i FROM range(400000) r(i)",
      });
      yield* s.run("open");
      yield* s.run("reader");

      for (const wait of [0, 5, 40]) {
        const reading = yield* Effect.forkChild(read(s, "sorted"));
        yield* Effect.sleep(wait);
        yield* Fiber.interrupt(reading);
      }
      s.edit({ ...codes, commit: "COMMIT" });
      expect((yield* s.run("commit")).outcome).toBe("succeeded");

      expect(s.current("reader")).toBe(true);
      expect((yield* s.read("reader"))?.first).toBe("400000");
    }).pipe(Effect.scoped),
  );

  it.live.each(reads)(
    "takes its readers along when a %s fails and aborts it",
    ([, read]) =>
      Effect.gen(function* () {
        const codes = { made, reader, cast: "SELECT CAST(x AS INTEGER) AS n FROM t" };
        const s = yield* start("duckdb", codes);
        yield* s.run("made");
        // The reader of `cast` sees no rows yet, so the conversion fails for the client.
        s.edit({ ...codes, open: "BEGIN; INSERT INTO t VALUES ('one')" });
        yield* s.run("open");
        yield* s.run("reader");
        expect(s.current("reader")).toBe(true);
        expect((yield* Effect.result(read(s, "cast")))._tag).toBe("Failure");

        expect(s.current("reader")).toBe(false);
        s.edit({ ...codes, commit: "COMMIT" });
        expect((yield* s.run("commit")).outcome).toBe("failed");
        s.edit(codes);
        yield* s.run("reader");
        expect((yield* s.read("reader"))?.first).toBe("0");
      }).pipe(Effect.scoped),
  );

  it.live("outlives a copy of its database file, which holds what was committed", () =>
    Effect.gen(function* () {
      const path = Path.join(yield* directory, "shop.duckdb");
      const s = yield* start("duckdb", { made, reader }, { path });
      yield* s.run("made");
      yield* s.execute("INSERT INTO t VALUES ('kept')");
      s.edit({ made, reader, open: "BEGIN; INSERT INTO t VALUES ('open')" });
      yield* s.run("open");
      yield* s.driver.copy(path + ".copy");
      s.edit({ made, reader, commit: "COMMIT" });

      expect((yield* s.run("commit")).outcome).toBe("succeeded");
      const copied = yield* start("duckdb", { reader }, { path: path + ".copy" });
      yield* copied.run("reader");
      expect((yield* copied.read("reader"))?.first).toBe("1");
    }).pipe(Effect.scoped),
  );
});
