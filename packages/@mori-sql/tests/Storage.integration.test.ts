/**
 * Values SQLite stores under a declared type it does not enforce. Pages, value reads,
 * Parquet exports, and transfers must all carry what a plain SQLite connection reads.
 */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isUint8Array } from "node:util/types";
import * as DuckDB from "@duckdb/node-api";
import * as Arrow from "apache-arrow";
import * as Table from "@mori/core/Table";
import { quote } from "@mori/sql-language/Lexer";
import { Effect } from "effect";
import { expect, it } from "@effect/vitest";
import * as DuckDb from "../src/DuckDbBackend.ts";
import * as Sqlite from "../src/SqliteBackend.ts";

const declarations = [
  "",
  "INTEGER",
  "BIGINT",
  "REAL",
  "DOUBLE PRECISION",
  "TEXT",
  "VARCHAR(20)",
  "BLOB",
  "DATE",
  "TIMESTAMP",
  "DECIMAL(10,2)",
  "BOOLEAN",
];

/** Rows of each storage class, and mixtures, spelled as SQL. */
const contents = {
  integer: ["1", "-7"],
  "wide integer": ["9223372036854775807", "-9223372036854775808"],
  real: ["0.1 + 0.2", "1e21", "2.5"],
  text: ["'2024-03-05'", "'2024-03-05 10:00:00'", "''"],
  "numeric text": ["'12.34'", "'007'"],
  blob: ["X'00FF'", "X''"],
  null: ["NULL"],
  "integer and real": ["3", "0.5", "NULL"],
  "wide integer and real": ["9007199254740993", "0.5"],
  "number and text": ["1", "'n/a'", "NULL"],
  everything: ["1", "0.5", "'x'", "X'01'", "NULL"],
};

const height = Math.max(...Object.values(contents).map((rows) => rows.length));
/** One column per declaration and content, padded with nulls to one height. */
const columns = declarations.flatMap((declaration) =>
  Object.entries(contents).map(([content, rows]) => ({
    name: `${declaration || "undeclared"} with ${content}`,
    declaration,
    rows: Array.from({ length: height }, (_, i) => rows[i] ?? "NULL"),
  })),
);

/** The one field that holds a mixed value, or null for a null. */
function only(fields: ReadonlyArray<string | null>) {
  const held = fields.filter((field) => field !== null);
  expect(held.length).toBeLessThanOrEqual(1);
  return held[0] ?? null;
}

/** Spells a value as the viewer shows it. */
const shown = (value: unknown) =>
  value === null
    ? null
    : isUint8Array(value)
      ? "0x" + Buffer.from(value).toString("hex")
      : String(value);

/** Each column's values by name, with mixed values out of their tagged fields. */
function fromArrow(chunks: ReadonlyArray<Uint8Array>) {
  const table = Arrow.tableFromIPC([...chunks]);
  return Object.fromEntries(
    table.schema.fields.map(({ name, type }) => {
      const vector = table.getChild(name);
      const fields = Arrow.DataType.isStruct(type)
        ? type.children.map((field) => vector?.getChild(field.name))
        : [vector];
      return [
        name,
        Array.from({ length: table.numRows }, (_, i) =>
          only(fields.map((field) => shown(field?.get(i) ?? null))),
        ),
      ];
    }),
  );
}

function fromDuckDb(value: DuckDB.DuckDBValue): string | null {
  if (value !== null && typeof value === "object") {
    if ("bytes" in value) {
      return shown(value.bytes);
    }
    if ("entries" in value) {
      return only(Object.values(value.entries).map(fromDuckDb));
    }
  }
  return shown(value);
}

it.live("carries every storage class of every declared type unchanged", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-storage-"))),
      (path) => Effect.promise(() => Fs.rm(path, { recursive: true, force: true })),
    );
    const driver = yield* Sqlite.open(":memory:", true);
    using plain = new DatabaseSync(":memory:");
    const fields = columns.map(
      ({ name, declaration }) => `${quote(name)} ${declaration}`,
    );
    for (const sql of [
      `CREATE TABLE held(${fields.join(", ")})`,
      ...Array.from(
        { length: height },
        (_, i) =>
          `INSERT INTO held VALUES (${columns.map(({ rows }) => rows[i]).join(", ")})`,
      ),
    ]) {
      plain.exec(sql);
      yield* driver.execute(sql);
    }
    const statement = plain.prepare("SELECT * FROM held");
    statement.setReadBigInts(true);
    const stored = statement.all();
    const expected = Object.fromEntries(
      columns.map(({ name }) => [name, stored.map((row) => shown(row[name]))]),
    );

    const { relation } = yield* driver.execute("SELECT * FROM held", "held");
    if (!relation) {
      return yield* Effect.die(new Error("Expected a retained relation"));
    }
    expect(
      yield* driver.queryRelation(relation, { kind: "page", offset: 0, limit: 10 }),
    ).toMatchObject({
      rows: stored.map((row) => columns.map(({ name }) => shown(row[name]))),
    });

    yield* driver.bind("bound", "SELECT * FROM held");
    const { chunks } = yield* driver.readTable("bound");
    expect(fromArrow(chunks)).toEqual(expected);

    const file = Path.join(directory, "rows.parquet");
    yield* driver.exportRelation(relation, {}, file);
    const instance = yield* Effect.acquireRelease(
      Effect.promise(() => DuckDB.DuckDBInstance.create()),
      (instance) => Effect.sync(() => instance.closeSync()),
    );
    const rows = yield* Effect.promise(async () => {
      const reader = await instance.connect();
      return (await reader.runAndReadAll("SELECT * FROM read_parquet(?)", [file]))
        .getRows()
        .map((row) => row.map(fromDuckDb));
    });
    expect(
      Object.fromEntries(
        columns.map(({ name }, i) => [name, rows.map((row) => row[i])]),
      ),
    ).toEqual(expected);

    // A mixture keeps its classes apart, which a SQL column of one type cannot.
    const { fields: types } = Arrow.tableFromIPC([...chunks]).schema;
    const mixed = types.filter(({ type }) => Arrow.DataType.isStruct(type));
    expect(mixed.map(({ name }) => name)).toContain("DATE with number and text");
    yield* driver.bind("mixed", `SELECT ${quote(mixed[0].name)} AS c FROM held`);
    const refused = yield* driver.readTable("mixed");
    expect(() => Table.sqlRelation(refused.chunks, 1 << 20, "duckdb")).toThrow(
      "Cast c to a SQL scalar",
    );

    const single = types.filter(({ type }) => !Arrow.DataType.isStruct(type));
    yield* driver.bind(
      "single",
      `SELECT ${single.map(({ name }) => quote(name)).join(", ")} FROM held`,
    );
    const moving = yield* driver.readTable("single");
    const duckdb = yield* DuckDb.open(":memory:", true);
    for (const [dialect, target] of [
      ["duckdb", duckdb],
      ["sqlite", driver],
    ] as const) {
      const { sql, count } = Table.sqlRelation(moving.chunks, 1 << 20, dialect);
      expect(count).toBe(height);
      yield* target.materialize("moved", sql);
      const moved = yield* target.readTable("moved");
      expect(fromArrow(moved.chunks), dialect).toEqual(
        Object.fromEntries(single.map(({ name }) => [name, expected[name]])),
      );
    }

    // Without a value to read, a column has the class its declaration asks for.
    yield* driver.bind("nothing", "SELECT * FROM held WHERE 0");
    const { chunks: none } = yield* driver.readTable("nothing");
    const empty = Arrow.tableFromIPC([...none]);
    const text = String(new Arrow.Utf8());
    expect(empty.numRows).toBe(0);
    expect(
      Object.fromEntries(
        empty.schema.fields.map(({ name, type }) => [
          name.split(" with ")[0],
          String(type),
        ]),
      ),
    ).toEqual({
      undeclared: text,
      INTEGER: "Int64",
      BIGINT: "Int64",
      REAL: "Float64",
      "DOUBLE PRECISION": "Float64",
      TEXT: text,
      "VARCHAR(20)": text,
      BLOB: "Binary",
      DATE: text,
      TIMESTAMP: text,
      "DECIMAL(10,2)": text,
      BOOLEAN: text,
    });
  }).pipe(Effect.scoped),
);

it.live(
  "types a column of SQLite numbers as reals only while each integer is exact",
  () =>
    Effect.gen(function* () {
      const driver = yield* Sqlite.open(":memory:");
      const type = Effect.fnUntraced(function* (sql: string) {
        yield* driver.bind("bound", sql);
        const { chunks } = yield* driver.readTable("bound");
        return Arrow.tableFromIPC([...chunks]).schema.fields.map((field) =>
          String(field.type),
        );
      });
      const mixed = "Struct<{integer:Int64, real:Float64, text:Utf8, blob:Binary}>";

      expect(yield* type("SELECT 9007199254740992 AS n UNION ALL SELECT 0.5")).toEqual([
        "Float64",
      ]);
      expect(yield* type("SELECT 9007199254740993 AS n UNION ALL SELECT 0.5")).toEqual([
        mixed,
      ]);
      expect(yield* type("SELECT 9007199254740993 AS n")).toEqual(["Int64"]);
      expect(yield* type("SELECT 1 AS n UNION ALL SELECT 'one'")).toEqual([mixed]);
    }).pipe(Effect.scoped),
);

it.live(
  "loads staged dates, times, decimals, and wide integers into SQLite as text",
  () =>
    Effect.gen(function* () {
      const duckdb = yield* DuckDb.open(":memory:", true);
      const sqlite = yield* Sqlite.open(":memory:", true);
      yield* duckdb.bind(
        "source",
        "SELECT DATE '2024-03-05' AS day, TIMESTAMP '2024-03-05 10:00:00.5' AS at, 12345678901234567890.12::DECIMAL(38,2) AS amount, 18446744073709551615::UBIGINT AS wide, true AS paid, 2.0::DOUBLE AS size, from_hex('00FF') AS bytes",
      );
      const { chunks } = yield* duckdb.readTable("source");
      const { sql } = Table.sqlRelation(chunks, 1 << 20, "sqlite");
      yield* sqlite.materialize("moved", sql);

      expect(
        (yield* sqlite.execute(
          "SELECT day, at, amount, wide, paid, typeof(size) AS size, bytes FROM moved",
        )).rows,
      ).toEqual([
        [
          "2024-03-05",
          "2024-03-05 10:00:00.5",
          "12345678901234567890.12",
          "18446744073709551615",
          "1",
          "real",
          "0x00ff",
        ],
      ]);
    }).pipe(Effect.scoped),
);
