/**
 * Transactions a SQL cell opens: a cell that fails leaves no transaction it opened for
 * the next cell, whichever statement opened it.
 */
import { afterEach, describe, expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import { data, setup } from "./host.ts";

describe.each(["sqlite", "duckdb"] as const)("a failed %s cell", (engine) => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  afterEach(async () => {
    await s?.close();
  });

  const opening =
    engine === "sqlite"
      ? ["BEGIN", "SAVEPOINT my_edit", "BEGIN; SAVEPOINT inner_edit"]
      : ["BEGIN", "START TRANSACTION", "BEGIN TRANSACTION"];

  it.each(opening)("rolls back the transaction `%s` opened", async (open) => {
    s = await setup(engine, { readWrite: true });
    await s.add(
      "setup",
      "CREATE TABLE unique_values (value INTEGER PRIMARY KEY); INSERT INTO unique_values VALUES (17)",
    );
    expect(await s.run("setup")).toMatchObject({ outcome: { kind: "succeeded" } });
    await s.add(
      "failing",
      `${open}; INSERT INTO unique_values VALUES (18); INSERT INTO unique_values VALUES (17)`,
    );
    expect(await s.run("failing")).toMatchObject({ outcome: { kind: "failed" } });
    // The insert succeeds only once the failed cell's insert of 18 was rolled back.
    await s.add("independent", "BEGIN; INSERT INTO unique_values VALUES (18); COMMIT");

    expect(await s.run("independent")).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  });

  it("rolls back the transaction it opened after committing an earlier cell's", async () => {
    s = await setup(engine, { readWrite: true });
    await s.add(
      "setup",
      "CREATE TABLE unique_values (value INTEGER PRIMARY KEY); INSERT INTO unique_values VALUES (17)",
    );
    expect(await s.run("setup")).toMatchObject({ outcome: { kind: "succeeded" } });
    await s.add("opening", "BEGIN");
    expect(await s.run("opening")).toMatchObject({ outcome: { kind: "succeeded" } });
    await s.add(
      "failing",
      "COMMIT; BEGIN; INSERT INTO unique_values VALUES (18); INSERT INTO unique_values VALUES (17)",
    );
    expect(await s.run("failing")).toMatchObject({ outcome: { kind: "failed" } });
    await s.add("independent", "BEGIN; INSERT INTO unique_values VALUES (18); COMMIT");

    expect(await s.run("independent")).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  });
});

describe("a failed DuckDB cell after a macro named txid_current", () => {
  let s: Awaited<ReturnType<typeof setup>> | undefined;
  afterEach(async () => {
    await s?.close();
  });

  it("commits none of its statements", async () => {
    s = await setup("duckdb", { readWrite: true });
    await s.add(
      "setup",
      "CREATE TABLE unique_values (value INTEGER PRIMARY KEY); INSERT INTO unique_values VALUES (17); CREATE MACRO txid_current() AS 42",
    );
    expect(await s.run("setup")).toMatchObject({ outcome: { kind: "succeeded" } });
    await s.add(
      "failing",
      "INSERT INTO unique_values VALUES (18); INSERT INTO unique_values VALUES (17)",
    );
    expect(await s.run("failing")).toMatchObject({ outcome: { kind: "failed" } });
    await s.add("independent", "INSERT INTO unique_values VALUES (18)");

    expect(await s.run("independent")).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  });
});

/** A statement a generated cell runs against `t`, whose row 0 always exists. */
type Statement =
  | "BEGIN"
  | "COMMIT"
  | "ROLLBACK"
  | "SAVEPOINT a"
  | "SAVEPOINT b"
  | "RELEASE a"
  | "ROLLBACK TO a"
  | "INSERT fresh"
  | "INSERT duplicate";

const statements: ReadonlyArray<Statement> = [
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT a",
  "SAVEPOINT b",
  "RELEASE a",
  "ROLLBACK TO a",
  "INSERT fresh",
  "INSERT duplicate",
];

const sql = (statement: Statement) =>
  statement === "INSERT fresh"
    ? "INSERT INTO t SELECT max(v) + 1 FROM t"
    : statement === "INSERT duplicate"
      ? "INSERT INTO t VALUES (0)"
      : statement;

/**
 * SQLite's transaction state as the model sees it: whether BEGIN opened a transaction,
 * and the savepoints open inside it, oldest first.
 */
interface Connection {
  readonly begun: boolean;
  readonly savepoints: ReadonlyArray<string>;
}

const open = (connection: Connection) =>
  connection.begun || connection.savepoints.length > 0;

/** The next state after `statement`, or null when SQLite refuses it. */
const step = (connection: Connection, statement: Statement): Connection | null => {
  const named = statement.split(" ").at(-1) ?? "";
  switch (statement) {
    case "BEGIN":
      return open(connection) ? null : { begun: true, savepoints: [] };
    case "COMMIT":
    case "ROLLBACK":
      return open(connection) ? { begun: false, savepoints: [] } : null;
    case "SAVEPOINT a":
    case "SAVEPOINT b":
      return { ...connection, savepoints: [...connection.savepoints, named] };
    case "RELEASE a":
    case "ROLLBACK TO a": {
      const at = connection.savepoints.lastIndexOf(named);
      if (at === -1) {
        return null;
      }
      const savepoints = connection.savepoints.slice(
        0,
        statement === "RELEASE a" ? at : at + 1,
      );
      return { ...connection, savepoints };
    }
    case "INSERT fresh":
      return connection;
    case "INSERT duplicate":
      return null;
  }
};

/**
 * What a cell of `cell` does to `connection`: the outcome and the state the next cell
 * sees. A failed cell rolls back a transaction it opened and leaves one it inherited.
 * A cell that ends an inherited transaction and opens another owns the new one.
 */
const evaluate = (connection: Connection, cell: ReadonlyArray<Statement>) => {
  let current = connection;
  const implicit =
    !open(connection) &&
    cell.length > 1 &&
    cell.every((statement) => statement.startsWith("INSERT"));
  let owned = implicit;

  for (const statement of cell) {
    const next = step(current, statement);

    if (next === null) {
      return {
        outcome: "failed" as const,
        connection: owned ? { begun: false, savepoints: [] } : current,
      };
    }
    if (!implicit) {
      owned = open(next) && (owned || !open(current));
      current = next;
    }
  }

  return { outcome: "succeeded" as const, connection: current };
};

describe("SQLite transactions across cells", () => {
  const cell = Arbitrary.array(
    Arbitrary.map(
      Arbitrary.schema(
        Schema.Int.check(
          Schema.isBetween({ minimum: 0, maximum: statements.length - 1 }),
        ),
      ),
      (index) => statements[index] ?? "BEGIN",
    ),
    { minLength: 1, maxLength: 4 },
  );

  it.effect.prop(
    "leave the transaction state the model predicts after every cell",
    { cells: Arbitrary.array(cell, { minLength: 1, maxLength: 5 }) },
    ({ cells }) =>
      Effect.promise(async () => {
        const s = await setup("sqlite", { readWrite: true });
        let id = 0;
        // Each cell is deleted after its run, so no later mutation reruns it.
        const once = async (code: string) => {
          id += 1;
          await s.add(`c${id}`, code);
          const state = await s.run(`c${id}`);
          data(
            await s.notebook.edit([
              { kind: "delete_cell", id: `c${id}`, base_etag: "*" },
            ]),
          );
          return state?.status === "completed" ? state.outcome.kind : state?.status;
        };

        try {
          await once(
            "CREATE TABLE t (v INTEGER PRIMARY KEY); INSERT INTO t VALUES (0)",
          );
          let connection: Connection = { begun: false, savepoints: [] };

          for (const statements of cells) {
            const expected = evaluate(connection, statements);
            connection = expected.connection;

            expect(await once(statements.map(sql).join("; "))).toBe(expected.outcome);
            // BEGIN fails only inside a transaction, and its ROLLBACK leaves none open.
            expect(await once("BEGIN; ROLLBACK")).toBe(
              open(connection) ? "failed" : "succeeded",
            );
          }
        } finally {
          await s.close();
        }
      }),
    { timeout: 120_000, arbitrary: { runs: 20, seed: 11 } },
  );
});
