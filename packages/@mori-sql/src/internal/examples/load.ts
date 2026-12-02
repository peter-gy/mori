/** Creates an example database from its schema, generated rows, and views. @module */
import { DatabaseSync } from "node:sqlite";
import { DuckDBInstance, DuckDBTimestampValue, LIST, VARCHAR } from "@duckdb/node-api";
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

        for (const row of table.rows) {
          for (const value of row) {
            if (value === null) {
              appender.appendNull();
            } else if (Predicate.isDate(value)) {
              appender.appendValue(
                new DuckDBTimestampValue(BigInt(value.getTime()) * 1000n),
              );
            } else if (typeof value === "object") {
              appender.appendList(value, LIST(VARCHAR));
            } else {
              appender.appendValue(value);
            }
          }
          appender.endRow();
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
