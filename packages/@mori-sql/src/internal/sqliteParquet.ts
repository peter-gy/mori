/** Spools selected SQLite rows into native DuckDB columns for Parquet encoding. @module */
import * as DuckDB from "@duckdb/node-api";
import type * as Relations from "@mori/protocol/Relations";
import * as Path from "node:path";
import { isUint8Array } from "node:util/types";
import { alias, copy, withWriter } from "./parquet.ts";
import { field, selectRows } from "./relationQuery.ts";
import { columnKinds, convert } from "./sqliteKinds.ts";
import type { Kind } from "./sqliteKinds.ts";
import { open, prepare } from "./sqliteRelations.ts";

const mixed = DuckDB.STRUCT({
  integer: DuckDB.BIGINT,
  real: DuckDB.DOUBLE,
  text: DuckDB.VARCHAR,
  blob: DuckDB.BLOB,
});

const types: Record<Kind, DuckDB.DuckDBType> = {
  integer: DuckDB.BIGINT,
  real: DuckDB.DOUBLE,
  text: DuckDB.VARCHAR,
  blob: DuckDB.BLOB,
  mixed,
};

function append(appender: DuckDB.DuckDBAppender, value: ReturnType<typeof convert>) {
  if (value === null) {
    appender.appendNull();
  } else if (typeof value === "bigint") {
    appender.appendBigInt(value);
  } else if (typeof value === "number") {
    appender.appendDouble(value);
  } else if (typeof value === "string") {
    appender.appendVarchar(value);
  } else if (isUint8Array(value)) {
    appender.appendBlob(value);
  } else {
    appender.appendStruct(
      { ...value, blob: value.blob && DuckDB.blobValue(value.blob) },
      mixed,
    );
  }
}

export async function exportSqlite(
  path: string,
  relation: Relations.Descriptor,
  selection: Relations.ExportSelection,
  destination: string,
) {
  using sqlite = open(path);
  const { columns, where, order, values } = selectRows("sqlite", relation, selection);
  const fields = columns.map(field);
  const kinds = columnKinds(sqlite, relation.columns, columns, where, values);

  const duckPath = Path.join(Path.dirname(destination), "staging.duckdb");
  await withWriter(duckPath, destination, false, async (db) => {
    const schema = fields.map((name, i) => `${name} ${types[kinds[i]]}`).join(", ");
    await db.run(`CREATE TABLE data(${schema})`);
    const appender = await db.createAppender("data");
    try {
      const rows = prepare(
        sqlite,
        `SELECT ${fields.join(", ")} FROM data${where} ORDER BY ${order}`,
      );
      for (const row of rows.iterate(...values)) {
        Object.values(row).forEach((value, i) =>
          append(appender, convert(value, kinds[i])),
        );
        appender.endRow();
      }
    } finally {
      appender.closeSync();
    }
    const projection = columns
      .map((i) => alias(field(i), relation.columns[i], i))
      .join(", ");
    await copy(
      db,
      `SELECT ${projection} FROM data ORDER BY data.rowid`,
      [],
      destination,
    );
  });
}
