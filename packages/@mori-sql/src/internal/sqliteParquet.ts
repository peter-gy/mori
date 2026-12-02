/** Spools selected SQLite rows into native DuckDB columns for Parquet encoding. @module */
import * as DuckDB from "@duckdb/node-api";
import type * as Relations from "@mori/protocol/Relations";
import * as Path from "node:path";
import type { SQLOutputValue } from "node:sqlite";
import { alias, copy, withWriter } from "./parquet.ts";
import { field, selectRows } from "./relationQuery.ts";
import { open, prepare } from "./sqliteRelations.ts";

const mixed = DuckDB.STRUCT({
  integer: DuckDB.BIGINT,
  real: DuckDB.DOUBLE,
  text: DuckDB.VARCHAR,
  blob: DuckDB.BLOB,
});

function emptyType(declaration: string) {
  const type = declaration.toUpperCase();
  if (type.includes("INT")) {
    return DuckDB.BIGINT;
  }
  if (/CHAR|CLOB|TEXT/.test(type)) {
    return DuckDB.VARCHAR;
  }
  if (type.includes("BLOB")) {
    return DuckDB.BLOB;
  }
  if (/REAL|FLOA|DOUB/.test(type)) {
    return DuckDB.DOUBLE;
  }
  return DuckDB.VARCHAR;
}

function columnType(observed: SQLOutputValue, declared: string) {
  switch (observed) {
    case null:
      return emptyType(declared);
    case "integer:integer":
      return DuckDB.BIGINT;
    case "real:real":
      return DuckDB.DOUBLE;
    case "blob:blob":
      return DuckDB.BLOB;
    case "text:text":
      return DuckDB.VARCHAR;
    default:
      return mixed;
  }
}

function append(
  appender: DuckDB.DuckDBAppender,
  type: DuckDB.DuckDBType,
  value: SQLOutputValue,
) {
  if (value === null) {
    appender.appendNull();
  } else if (type === mixed) {
    appender.appendStruct(
      {
        integer: typeof value === "bigint" ? value : null,
        real: typeof value === "number" ? value : null,
        text: typeof value === "string" ? value : null,
        blob: typeof value === "object" ? DuckDB.blobValue(value) : null,
      },
      mixed,
    );
  } else if (typeof value === "bigint") {
    appender.appendBigInt(value);
  } else if (typeof value === "number") {
    appender.appendDouble(value);
  } else if (typeof value === "string") {
    appender.appendVarchar(value);
  } else {
    appender.appendBlob(value);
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
  const kinds = fields
    .map((name) => {
      const kind = `nullif(typeof(${name}), 'null')`;
      return `min(${kind}) || ':' || max(${kind})`;
    })
    .join(", ");
  const statistics = prepare(sqlite, `SELECT ${kinds} FROM data${where}`).get(
    ...values,
  );
  if (!statistics) {
    throw new Error("Could not determine SQLite column types");
  }
  const types = Object.values(statistics);

  const duckPath = Path.join(Path.dirname(destination), "staging.duckdb");
  await withWriter(duckPath, destination, false, async (db) => {
    const projectedTypes = columns.map((i, index) =>
      columnType(types[index], relation.columns[i].type),
    );
    const schema = fields.map((name, i) => `${name} ${projectedTypes[i]}`).join(", ");
    await db.run(`CREATE TABLE data(${schema})`);
    const appender = await db.createAppender("data");
    try {
      const rows = prepare(
        sqlite,
        `SELECT ${fields.join(", ")} FROM data${where} ORDER BY ${order}`,
      );
      for (const row of rows.iterate(...values)) {
        Object.values(row).forEach((value, i) =>
          append(appender, projectedTypes[i], value),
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
