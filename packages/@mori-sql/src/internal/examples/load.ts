/** Creates an example database from its schema, generated rows, and views. @module */
import { DatabaseSync } from "node:sqlite";
import {
  BIGINT,
  BOOLEAN,
  DOUBLE,
  DuckDBDataChunk,
  DuckDBInstance,
  DuckDBTimestampValue,
  LIST,
  TIMESTAMP,
  VARCHAR,
  listValue,
} from "@duckdb/node-api";
import type { DuckDBType, DuckDBValue } from "@duckdb/node-api";
import { Predicate } from "effect";

/** A column value. A `Date` is a DuckDB timestamp or date, and a string array a list. */
export type Value = number | string | boolean | null | Date | ReadonlyArray<string>;

/** The rows of one table, in column order. */
interface Table {
  readonly name: string;
  readonly rows: ReadonlyArray<ReadonlyArray<Value>>;
}

/** A database: DDL that creates its tables, their rows, and DDL that runs after loading. */
export interface Database {
  readonly schema: string;
  readonly tables: ReadonlyArray<Table>;
  readonly views: string;
}

/** Orders rows by the `Date` in `column`. */
export const byTime =
  (column: number) => (a: ReadonlyArray<Value>, b: ReadonlyArray<Value>) =>
    time(a[column]) - time(b[column]);

const time = (value: Value | undefined) =>
  Predicate.isDate(value) ? value.getTime() : 0;

/** How many rows a DuckDB vector holds. */
const vectorSize = 2048;

/** The type that holds every value of a column. */
function columnType(rows: Table["rows"], column: number): DuckDBType {
  const present = rows.map((row) => row[column]).filter((value) => value !== null);

  if (present.every(Predicate.isDate)) {
    return TIMESTAMP;
  }
  if (present.every(Predicate.isBoolean)) {
    return BOOLEAN;
  }
  if (present.every((value) => Array.isArray(value))) {
    return LIST(VARCHAR);
  }

  return !present.every(Predicate.isNumber)
    ? VARCHAR
    : present.every((value) => Number.isInteger(value))
      ? BIGINT
      : DOUBLE;
}

const duckdbValue = (value: Value, type: DuckDBType): DuckDBValue =>
  Predicate.isDate(value)
    ? new DuckDBTimestampValue(BigInt(value.getTime()) * 1000n)
    : typeof value === "number"
      ? type === BIGINT
        ? BigInt(value)
        : value
      : typeof value === "object" && value !== null
        ? listValue(value)
        : value;

/** Writes `database` to a new DuckDB file at `path`. */
export async function duckdb(path: string, database: Database) {
  const instance = await DuckDBInstance.create(path);

  try {
    const connection = await instance.connect();

    try {
      await connection.run(database.schema);

      for (const table of database.tables) {
        const [schema, name] = table.name.includes(".")
          ? table.name.split(".")
          : [undefined, table.name];
        const appender = await connection.createAppender(name, schema);

        const types = (table.rows[0] ?? []).map((_, column) =>
          columnType(table.rows, column),
        );

        // DuckDB casts whole vectors to the table's types, many times faster than values.
        for (let start = 0; start < table.rows.length; start += vectorSize) {
          const rows = table.rows.slice(start, start + vectorSize);
          const chunk = DuckDBDataChunk.create(types, rows.length);

          chunk.setRows(
            rows.map((row) => row.map((value, i) => duckdbValue(value, types[i]))),
          );
          appender.appendDataChunk(chunk);
        }
        appender.closeSync();
      }

      await connection.run(database.views);
      await connection.run("CHECKPOINT");
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

/** Writes `database` to a new SQLite file at `path`, with dates as ISO text. */
export function sqlite(path: string, database: Database) {
  const db = new DatabaseSync(path);

  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN;");
    db.exec(database.schema);

    for (const table of database.tables) {
      const width = table.rows[0]?.length ?? 0;
      const insert = db.prepare(
        "INSERT INTO " +
          table.name +
          " VALUES (" +
          Array(width).fill("?").join(",") +
          ")",
      );

      for (const row of table.rows) {
        insert.run(
          ...row.map((value) =>
            Predicate.isDate(value)
              ? value.toISOString().slice(0, 10)
              : typeof value === "boolean"
                ? Number(value)
                : typeof value === "object" && value !== null
                  ? JSON.stringify(value)
                  : value,
          ),
        );
      }
    }

    db.exec(database.views);
    db.exec("COMMIT; ANALYZE;");
  } finally {
    db.close();
  }
}
