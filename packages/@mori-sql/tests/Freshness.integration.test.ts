/**
 * A result reads as current exactly while the database holds what it showed, however
 * the statements of other cells ended.
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "@effect/vitest";
import type * as Relations from "@mori/protocol/Relations";
import * as Sql from "@mori/protocol/Sql";
import { Arbitrary, Effect, Fiber, Option, Schema } from "effect";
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

/** A driver that never learns what became of a COMMIT. */
const unanswered = (driver: Driver): Driver => ({
  ...driver,
  watchSession: (listener) =>
    driver.watchSession((event) =>
      listener(
        event.kind === "settled" && event.control?.kind === "commit"
          ? { ...event, outcome: "unknown" }
          : event,
      ),
    ),
});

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

  const made = "CREATE TABLE t AS SELECT 1 AS x";
  /** What the table of cell `made` says of its rows after each cell ran. */
  const since = Effect.fnUntraced(function* (
    codes: Readonly<Record<string, string>>,
    ...ids: ReadonlyArray<string>
  ) {
    const s = yield* start(engine, { made }, { onCellChange: "lazy" });
    yield* s.run("made");
    const first = s.events.find((event) => event._tag === "Planned");
    const execution = first?._tag === "Planned" ? first.executions[0]?.id : undefined;
    s.edit({ made, ...codes });
    const said: Array<string | undefined> = [];
    for (const id of ids) {
      expect((yield* s.run(id)).outcome, id).toBe("succeeded");
      const output = s.events.findLast(
        (event) => event._tag === "OutputDisplayed" && event.executionId === execution,
      );
      if (output?._tag !== "OutputDisplayed" || !output.relation) {
        throw new Error("The cell shows no table");
      }
      const { since_run } = output.relation;
      // A client that draws no tables reads the same in the HTML.
      expect(output.media?.data.includes("changed since this run")).toBe(
        since_run !== undefined,
      );
      said.push(since_run);
    }
    return { s, said };
  });

  it.live("says beside the rows of a table that it changed, until that is undone", () =>
    Effect.gen(function* () {
      const { s, said } = yield* since(
        {
          open: "BEGIN",
          writer: "INSERT INTO t VALUES (2)",
          undo: "ROLLBACK",
          again: "INSERT INTO t VALUES (3)",
        },
        "open",
        "writer",
        "undo",
        "again",
      );

      expect(said).toEqual([undefined, "changed", undefined, "changed"]);
      // The cell that defines the table is not wrong, so its readers can be current.
      expect(s.current("made")).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("says it again for a cell that rolls back and writes once more", () =>
    Effect.gen(function* () {
      const { said } = yield* since(
        {
          open: "BEGIN; INSERT INTO t VALUES (2)",
          again: "ROLLBACK; BEGIN; INSERT INTO t VALUES (3)",
          undo: "ROLLBACK",
        },
        "open",
        "again",
        "undo",
      );
      expect(said).toEqual(["changed", "changed", undefined]);
    }).pipe(Effect.scoped),
  );

  it.live("keeps what it said before a transaction that is rolled back", () =>
    Effect.gen(function* () {
      const { said } = yield* since(
        {
          writer: "INSERT INTO t VALUES (2)",
          open: "BEGIN; INSERT INTO t VALUES (3)",
          undo: "ROLLBACK",
        },
        "writer",
        "open",
        "undo",
      );
      expect(said).toEqual(["changed", "changed", "changed"]);
    }).pipe(Effect.scoped),
  );

  it.live.each([
    ["a statement", "INSERT INTO t VALUES (2); BEGIN; INSERT INTO t VALUES (3)"],
    [
      "a transaction",
      "BEGIN; INSERT INTO t VALUES (2); COMMIT; BEGIN; INSERT INTO t VALUES (3)",
    ],
  ])(
    "keeps saying so for %s its cell committed before the one it left open",
    ([, code]) =>
      Effect.gen(function* () {
        const { s, said } = yield* since(
          { writer: code, undo: "ROLLBACK", rows: "SELECT count(*) AS n FROM t" },
          "writer",
          "undo",
          "rows",
        );
        expect(said).toEqual(["changed", "changed", "changed"]);
        expect((yield* s.read("rows"))?.first).toBe("2");
      }).pipe(Effect.scoped),
  );

  it.live("says less once nobody answers for the COMMIT of a change", () =>
    Effect.gen(function* () {
      const s = yield* start(
        engine,
        { made, open: "BEGIN; INSERT INTO t VALUES (2)", commit: "COMMIT" },
        { onCellChange: "lazy", wrap: unanswered },
      );
      yield* s.run("made");
      yield* s.run("open");
      yield* s.run("commit");
      const said = s.events.flatMap((event) =>
        event._tag === "OutputDisplayed" && event.relation
          ? [event.relation.since_run]
          : [],
      );
      expect(said).toEqual([undefined, "changed", "may-have-changed"]);
    }).pipe(Effect.scoped),
  );

  it.live("says nothing of a table for a statement that leaves it alone", () =>
    Effect.gen(function* () {
      const { said } = yield* since(
        {
          none: "DELETE FROM t WHERE x = 99",
          elsewhere:
            engine === "duckdb"
              ? "CREATE SCHEMA o; CREATE TABLE o.t AS SELECT 1 AS x"
              : "CREATE TABLE o AS SELECT 1 AS x",
        },
        "none",
        "elsewhere",
      );
      expect(said).toEqual([undefined, undefined]);
    }).pipe(Effect.scoped),
  );

  it.live("never answers a run from a query its own ROLLBACK brought back", () =>
    Effect.gen(function* () {
      const s = yield* start(engine, { query: "SELECT 1 AS x" });
      yield* s.run("query");
      s.edit({ query: "SELECT 2 AS x", open: "BEGIN" });
      yield* s.run("open");
      yield* s.run("query");
      s.edit({ undo: "ROLLBACK", late: "SELECT x FROM query" });
      yield* s.run("undo", "late");

      const late = s.events.findLast((event) => event._tag === "Completed");
      expect(late).toMatchObject({ outcome: { kind: "failed" } });
    }).pipe(Effect.scoped),
  );

  it.live("runs beside a table that scratch code made under an old name", () =>
    Effect.gen(function* () {
      const s = yield* start(engine, { query: "SELECT 1 AS x" });
      yield* s.run("query");
      yield* s.execute("DROP VIEW query");
      yield* s.execute("CREATE TEMP TABLE query AS SELECT 5 AS x");
      s.edit({ late: "SELECT x FROM query" });

      expect((yield* s.run("late")).outcome).toBe("succeeded");
      expect((yield* s.read("late"))?.first).toBe("5");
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
describe.each([
  ["sqlite", "memory"],
  ["sqlite", "file"],
  ["duckdb", "memory"],
  ["duckdb", "file"],
] as const)("any %s cells over a %s", (engine, storage) => {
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
            const path = Path.join(yield* directory, "cells.db");
            if (engine === "sqlite") {
              new DatabaseSync(path).close();
            }
            const s = yield* start(engine, cells, storage === "file" ? { path } : {});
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
    { timeout: 120_000, arbitrary: { runs: 10, seed: 5, maxShrinks: 30 } },
  );
});

/** Cells to run first, and one more statement, as a cell or as scratch code. */
interface Change {
  readonly codes?: Readonly<Record<string, string>>;
  readonly reader?: string;
  readonly cell?: string;
  readonly scratch?: string;
}
const table = { made: "CREATE TABLE t(x INTEGER)" };
const counted = "SELECT count(*) AS n FROM t";
const everywhere = {
  "names its CTE like the table it fills": {
    cell: "WITH t AS (SELECT 7 AS x) INSERT INTO t SELECT x FROM t",
  },
  "hides the table behind a temporary one": {
    scratch: "CREATE TEMP TABLE t AS SELECT 99 AS x",
  },
  "fills a table read inside a join in parentheses": {
    reader: "SELECT count(*) AS n FROM (t CROSS JOIN (SELECT 1 AS one))",
    cell: "INSERT INTO t VALUES (1)",
  },
  "fills a table read last inside a join in parentheses": {
    reader: "SELECT count(*) AS n FROM ((SELECT 1 AS one) AS a CROSS JOIN t)",
    cell: "INSERT INTO t VALUES (1)",
  },
} satisfies Readonly<Record<string, Change>>;
const shop = {
  schema: "CREATE SCHEMA shop",
  made: "CREATE TABLE shop.t AS SELECT 1 AS x",
};
const changing: Readonly<
  Record<"sqlite" | "duckdb", Readonly<Record<string, Change>>>
> = {
  duckdb: {
    ...everywhere,
    "drops the schema around the table": {
      codes: shop,
      reader: "SELECT count(*) AS n FROM shop.t",
      cell: "DROP SCHEMA shop CASCADE",
    },
    "fills a table through its search path": {
      codes: shop,
      reader: "SELECT count(*) AS n FROM shop.t",
      cell: "USE shop; INSERT INTO t VALUES (1)",
    },
    "fills a table of an attached database": {
      codes: {
        attached: "ATTACH ':memory:' AS other",
        made: "CREATE TABLE other.t(x INTEGER)",
      },
      reader: "SELECT count(*) AS n FROM other.t",
      cell: "INSERT INTO other.main.t VALUES (1)",
    },
    "detaches the database of the table": {
      codes: {
        attached: "ATTACH ':memory:' AS other",
        made: "CREATE TABLE other.main.t(x INTEGER)",
      },
      reader: "SELECT count(*) AS n FROM other.t",
      cell: "DETACH other",
    },
    "replaces a macro": {
      codes: { macro: "CREATE MACRO f(a) AS a + 1" },
      reader: "SELECT f(1) AS y",
      cell: "CREATE OR REPLACE MACRO f(a) AS a + 2",
    },
    "replaces a macro from outside the cells": {
      codes: { macro: "CREATE MACRO f(a) AS a + 1" },
      reader: "SELECT f(1) AS y",
      scratch: "CREATE OR REPLACE MACRO f(a) AS a + 2",
    },
    "drops a macro": {
      codes: { macro: "CREATE MACRO f(a) AS a + 1" },
      reader: "SELECT f(1) AS y",
      cell: "DROP MACRO f",
    },
    "fills a table a prepared query reads": {
      codes: { ...table, prepared: "PREPARE held AS SELECT count(*) AS n FROM t" },
      reader: "EXECUTE held",
      cell: "INSERT INTO t VALUES (1)",
    },
    "fills a table named in a string": {
      reader: "SELECT count(*) AS n FROM query_table('t')",
      cell: "INSERT INTO t VALUES (1)",
    },
    "sets a variable": {
      codes: { variable: "SET VARIABLE k = 1" },
      reader: "SELECT getvariable('k') AS k",
      cell: "SET VARIABLE k = 2",
    },
    "sets a time zone": {
      codes: { zone: "SET TimeZone = 'UTC'" },
      reader: "SELECT CAST(TIMESTAMPTZ '2026-01-01 00:00:00+00' AS VARCHAR) AS z",
      cell: "SET TimeZone = 'Asia/Tokyo'",
    },
    "searches another schema first": {
      codes: { ...table, other: "CREATE SCHEMA b; CREATE TABLE b.t AS SELECT 5 AS x" },
      cell: "SET search_path = 'b,main'",
    },
    "replaces a stored view": {
      codes: { view: "CREATE VIEW v AS SELECT 1 AS x" },
      reader: "SELECT x FROM v",
      scratch: "CREATE OR REPLACE VIEW v AS SELECT 2 AS x",
    },
    "executes a prepared statement": {
      cell: "PREPARE p AS INSERT INTO t VALUES (1); EXECUTE p",
    },
    "fills a table read through macros": {
      codes: {
        ...table,
        inner: "CREATE MACRO held() AS TABLE SELECT * FROM t",
        outer: "CREATE MACRO total() AS (SELECT count(*) FROM held())",
      },
      reader: "SELECT total() AS n",
      cell: "INSERT INTO t VALUES (1)",
    },
  },
  sqlite: {
    ...everywhere,
    "tells letters of both cases apart": {
      codes: { made: "CREATE TABLE t AS SELECT 'A' AS x" },
      reader: "SELECT count(*) AS n FROM t WHERE x LIKE 'a'",
      cell: "PRAGMA case_sensitive_like = ON",
    },
    "fills a full-text table": {
      codes: { made: "CREATE VIRTUAL TABLE t USING fts5(x)" },
      cell: "INSERT INTO t VALUES ('a')",
    },
    "fills a table behind a view": {
      codes: {
        ...table,
        view: "CREATE VIEW v AS SELECT 1 AS x",
        into: "CREATE TRIGGER into_t INSTEAD OF INSERT ON v BEGIN INSERT INTO t VALUES (new.x); END",
      },
      cell: "INSERT INTO v VALUES (4)",
    },
    "turns on the cascade it uses": {
      codes: {
        parent: "CREATE TABLE p(x INTEGER PRIMARY KEY); INSERT INTO p VALUES (1)",
        made: "CREATE TABLE t(x REFERENCES p(x) ON DELETE CASCADE); INSERT INTO t VALUES (1)",
      },
      cell: "PRAGMA foreign_keys = ON; DELETE FROM p",
    },
  },
};
const harmless = {
  "asks for a table that is there": {
    scratch: "CREATE TABLE IF NOT EXISTS t(x INTEGER)",
  },
  "matches none of its rows": {
    cell: "DELETE FROM t WHERE x = 55",
  },
  "fills another table": {
    codes: { ...table, other: "CREATE TABLE o(x INTEGER)" },
    cell: "INSERT INTO o VALUES (1)",
  },
} satisfies Readonly<Record<string, Change>>;

/** Runs the cells and the change, and answers what the reader would show before and after. */
const applied = Effect.fnUntraced(function* (
  engine: "sqlite" | "duckdb",
  { codes = table, reader = counted, cell, scratch }: Change,
) {
  const s = yield* start(engine, codes);
  // One at a time, since a cell that makes a table takes its readers along.
  for (const id of Object.keys(codes)) {
    s.edit(
      Object.fromEntries(
        Object.entries(codes).slice(0, Object.keys(codes).indexOf(id) + 1),
      ),
    );
    expect((yield* s.run(id)).outcome, id).toBe("succeeded");
  }
  s.edit({ ...codes, reader });
  expect((yield* s.run("reader")).outcome).toBe("succeeded");
  expect(s.current("reader")).toBe(true);
  const shows = Effect.map(Effect.result(s.driver.execute(reader)), (result) =>
    result._tag === "Success" ? result.success.rows : null,
  );
  const before = yield* shows;
  if (cell === undefined) {
    expect((yield* s.execute(scratch ?? "")).outcome).toBe("succeeded");
  } else {
    s.edit({ ...codes, reader, writer: cell });
    expect((yield* s.run("writer")).outcome).toBe("succeeded");
  }
  return { before, after: yield* shows, current: s.current("reader") };
});

describe.each(["sqlite", "duckdb"] as const)("a %s statement", (engine) => {
  it.live.each(Object.entries(changing[engine]))(
    "outdates a reader when it %s",
    ([, change]) =>
      Effect.gen(function* () {
        const { before, after, current } = yield* applied(engine, change);
        expect(after).not.toEqual(before);
        expect(current).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.live.each(Object.entries(harmless))(
    "leaves a reader current when it %s",
    ([, change]) =>
      Effect.gen(function* () {
        const { before, after, current } = yield* applied(engine, change);
        expect(after).toEqual(before);
        expect(current).toBe(true);
      }).pipe(Effect.scoped),
  );
});

describe("a SQLite reader", () => {
  it.live("stays current when a statement matches none of its rows", () =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", cells);
      yield* s.run("made");
      yield* runs(s, "writer", "DELETE FROM t WHERE x = 55");

      expect(s.current("reader")).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("says that a table may have changed after an INSERT was stopped", () =>
    Effect.gen(function* () {
      const s = yield* start(
        "sqlite",
        {
          made: "CREATE TABLE t AS SELECT 1 AS x",
          endless:
            "INSERT INTO t WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT i FROM n",
        },
        { onCellChange: "lazy" },
      );
      yield* s.run("made");
      const endless = yield* s.submit("endless");
      yield* endless.started;
      yield* Effect.sleep(100);
      yield* s.backend.interrupt;
      expect(yield* endless.done).toBe("cancelled");
      const last = s.events.findLast((event) => event._tag === "OutputDisplayed");
      expect(last).toMatchObject({ relation: { since_run: "may-have-changed" } });
    }).pipe(Effect.scoped),
  );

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

  it.live(
    "stays current while its notebook commits to other tables of a large file",
    () =>
      Effect.gen(function* () {
        const path = Path.join(yield* directory, "notes.db");
        using other = new DatabaseSync(path);
        other.exec(
          "CREATE TABLE t(x); CREATE TABLE small(x); INSERT INTO t WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 5000) SELECT i FROM r",
        );
        const codes = {
          "rel-main.t": "CREATE TABLE t(x)",
          "rel-main.small": "CREATE TABLE small(x)",
          reader: cells.reader,
        };
        const s = yield* start("sqlite", codes, { path });
        yield* s.run("rel-main.t", "rel-main.small");
        const writes = Effect.fnUntraced(function* (code: string) {
          s.edit({ ...codes, writer: code });
          expect((yield* s.run("writer")).outcome).toBe("succeeded");
        });
        yield* writes("INSERT INTO small VALUES (1)");
        yield* writes("BEGIN; INSERT INTO small VALUES (2)");
        yield* writes("COMMIT");
        yield* s.checkExternalChanges();
        expect(s.current("reader")).toBe(true);

        yield* writes("INSERT INTO t VALUES (1)");
        expect(s.current("reader")).toBe(false);
        yield* s.run("reader");
        other.exec("INSERT INTO t VALUES (2)");
        yield* s.checkExternalChanges();
        expect(s.current("reader")).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.live("stays current when the transaction it read inside commits to a file", () =>
    Effect.gen(function* () {
      const path = Path.join(yield* directory, "notes.db");
      new DatabaseSync(path).close();
      const s = yield* start("sqlite", cells, { path });
      yield* s.run("made");
      yield* runs(s, "opening", "BEGIN; INSERT INTO t VALUES (1)");
      expect(yield* count(s)).toBe("1");
      expect(yield* runs(s, "commit", "COMMIT")).toBe("succeeded");

      expect(s.current("reader")).toBe(true);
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

  it.live.each(reads)(
    "leaves what was committed before it told when a %s fails and aborts it",
    ([, read]) =>
      Effect.gen(function* () {
        const codes = {
          made: "CREATE TABLE t AS SELECT '1' AS x",
          cast: "SELECT CAST(x AS INTEGER) AS n FROM t",
        };
        const s = yield* start("duckdb", codes, { onCellChange: "lazy" });
        yield* s.run("made");
        yield* s.run("cast");
        s.edit({
          ...codes,
          open: "INSERT INTO t VALUES ('2'); BEGIN; INSERT INTO t VALUES ('one')",
        });
        yield* s.run("open");
        expect((yield* Effect.result(read(s, "cast")))._tag).toBe("Failure");

        // Only the cell that makes the table shows a column `x`.
        const said = s.events.flatMap((event) =>
          event._tag === "OutputDisplayed" && event.relation?.columns[0]?.name === "x"
            ? [event.relation.since_run]
            : [],
        );
        expect(said).toEqual([undefined, "changed"]);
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

  it.live("shows a temporary table and nothing that has to be stopped", () =>
    Effect.gen(function* () {
      const codes = {
        held: "CREATE TEMP TABLE held AS SELECT 1 AS x",
        view: "CREATE TEMP VIEW wide AS SELECT 1 AS x",
        open: "BEGIN",
      };
      const s = yield* start("duckdb", codes, { onCellChange: "lazy" });
      yield* s.run("held", "view");
      const asks = Effect.fnUntraced(function* (name: string, query: Relations.Query) {
        const relation = yield* s.relation(name);
        const { reference, revision = Sql.Revision.make("none") } = relation;
        const answer = yield* Effect.result(
          s.sql.queryCatalog({ reference, revision, query }),
        );
        return answer._tag === "Success" ? "answered" : answer.failure;
      });
      const sorted: Relations.Query = {
        ...page,
        sort: [{ column: 0, direction: "asc" }],
      };
      expect(yield* asks("held", sorted)).toBe("answered");
      yield* s.run("open");

      expect(yield* asks("held", page)).toBe("answered");
      for (const refused of [
        yield* asks("held", sorted),
        yield* asks("held", { kind: "profile", column: 0 }),
        yield* asks("wide", page),
      ]) {
        expect(refused).toMatchObject({
          detail: expect.stringContaining("A transaction is open"),
        });
      }
    }).pipe(Effect.scoped),
  );

  it.live("says on a waiting run which read it waits for, and how to end it", () =>
    Effect.gen(function* () {
      const codes = {
        size: "CREATE TABLE size(x BIGINT)",
        // Nothing to sort until the table has a row, and then far too much.
        big: "SELECT hash(a.x + b.range) AS h FROM size a, range(40000000000) b ORDER BY h",
        open: "BEGIN; INSERT INTO size VALUES (1)",
        next: "SELECT 1 AS one",
        undo: "ROLLBACK",
      };
      const s = yield* start("duckdb", codes, { onCellChange: "lazy" });
      yield* s.run("size");
      yield* s.run("big");
      yield* s.run("open");
      const reading = yield* Effect.forkChild(Effect.result(s.read("big")));
      yield* Effect.sleep(100);
      yield* Effect.forkChild(Fiber.interrupt(reading));
      const next = yield* s.submit("next");
      const console = yield* s.awaited((event) =>
        event._tag === "ConsoleAppended" && event.content.kind === "text"
          ? event.content.text
          : undefined,
      );
      expect(console).toContain("waits for someone's read");
      expect(console).toContain("Interrupt stops the read");
      yield* s.backend.interrupt;

      expect(yield* next.done).toBe("cancelled");
      expect((yield* s.run("undo")).outcome).toBe("succeeded");
      expect((yield* s.run("next")).outcome).toBe("succeeded");
    }).pipe(Effect.scoped),
  );
});

describe("a scratch SQLite database", () => {
  it.live.each([
    ["journal_mode", "DELETE"],
    ["journal_mode", "MEMORY"],
    ["locking_mode", "EXCLUSIVE"],
  ])("goes on after PRAGMA %s = %s", ([name, value]) =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", {
        mode: `PRAGMA ${name} = ${value}`,
        table: "CREATE TABLE t AS SELECT 1 AS x",
        spelled: `PRAGMA main.${name}(${value})`,
      });
      expect((yield* s.run("mode")).outcome).toBe("succeeded");
      expect((yield* s.run("table")).outcome).toBe("succeeded");
      expect((yield* s.run("spelled")).outcome).toBe("succeeded");
      // The other processes still read beside the session.
      const { relations } = yield* s.driver.inspect;
      expect(relations.map((relation) => relation.name)).toEqual(["t"]);
    }).pipe(Effect.scoped),
  );

  it.live("lists its tables while a cell writes more than memory holds", () =>
    Effect.gen(function* () {
      const fill =
        "INSERT INTO t WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 60000) SELECT randomblob(1000) FROM r";
      const s = yield* start("sqlite", { made: "CREATE TABLE t(x)" });
      yield* s.run("made");
      yield* s.driver.execute("BEGIN");
      yield* s.driver.execute(fill);
      const { relations } = yield* s.driver.inspect;
      yield* s.driver.execute("COMMIT");

      expect(relations.map((relation) => relation.name)).toEqual(["t"]);
    }).pipe(Effect.scoped),
  );

  it.live("gives back the space of a table that is dropped", () =>
    Effect.gen(function* () {
      const s = yield* start("sqlite", {});
      const pages = Effect.map(
        s.driver.execute("SELECT page_count AS n FROM pragma_page_count"),
        ({ rows }) => Number(rows[0]?.[0]),
      );
      yield* s.driver.execute(
        "CREATE TABLE t AS WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 2000) SELECT randomblob(1000) AS x FROM r",
      );
      expect(yield* pages).toBeGreaterThan(400);
      yield* s.driver.execute("DROP TABLE t");

      expect(yield* pages).toBeLessThan(10);
    }).pipe(Effect.scoped),
  );
});

it.live("keeps a cell's commit beside a check for the next check", () =>
  Effect.gen(function* () {
    const path = Path.join(yield* directory, "notes.db");
    using other = new DatabaseSync(path);
    // With a log the check and the cell do not wait for each other.
    other.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE t(x); CREATE TABLE o(x); INSERT INTO t WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r WHERE i < 5000) SELECT i FROM r",
    );
    const s = yield* start("sqlite", {}, { path });
    const external = s.driver.external;
    if (external === undefined) {
      throw new Error("Expected change detection for a database file");
    }
    const check = external.changes(Effect.map(Option.some));
    yield* s.driver.execute("INSERT INTO o VALUES (0)");
    yield* check;
    yield* s.driver.execute("INSERT INTO o VALUES (1)");
    // Another cell commits once the check has asked the session and before it ends.
    let committed = false;
    yield* external.changes((call) =>
      Effect.map(call, Option.some).pipe(
        Effect.tap(() => {
          committed = true;
          return Effect.orDie(s.driver.execute("INSERT INTO o VALUES (2)"));
        }),
      ),
    );
    expect(committed).toBe(true);

    expect(yield* check).toEqual([]);
  }).pipe(Effect.scoped),
);
