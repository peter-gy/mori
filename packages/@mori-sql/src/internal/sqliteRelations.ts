/** Stores SQLite result rows with their original storage classes in a private database. @module */
import { DatabaseSync } from "node:sqlite";
import { isUint8Array } from "node:util/types";
import type { StatementSync, SQLOutputValue } from "node:sqlite";
import * as Relations from "@mori/protocol/Relations";
import { jsonCell } from "@mori/relations";
import { PREVIEW_LIMIT, previewValue } from "../Render.ts";
import type { Result } from "../Render.ts";
import { field, query } from "./relationQuery.ts";
import type { Read } from "./relationQuery.ts";
import type { Retention } from "./relationFiles.ts";

/** Where a retained result goes, and the rows and stored bytes it may keep. */
export interface Destination extends Retention {
  path: string;
  revision: string;
}

function storedBytes(value: SQLOutputValue) {
  if (typeof value === "string") {
    return Buffer.byteLength(value);
  }
  return isUint8Array(value) ? value.byteLength : 8;
}

function typeOf(value: SQLOutputValue) {
  switch (typeof value) {
    case "bigint":
      return "INTEGER";
    case "number":
      return "REAL";
    case "string":
      return "TEXT";
    default:
      return "BLOB";
  }
}

export function consume(statement: StatementSync, destination?: Destination): Result {
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  const columns = statement
    .columns()
    .map((column) => ({ name: column.name, type: column.type ?? "" }));
  const db =
    destination && columns.length ? new DatabaseSync(destination.path) : undefined;
  const rows: Array<Array<unknown>> = [];
  let count = 0;
  let bytes = 0;
  let truncated = false;

  try {
    let insert: StatementSync | undefined;
    if (db) {
      // Each file is private until capture completes. Empty declarations preserve SQLite storage classes.
      db.exec("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; BEGIN");
      db.exec("CREATE TABLE data(" + columns.map((_, i) => field(i)).join(", ") + ")");
      insert = db.prepare(
        "INSERT INTO data VALUES (" + columns.map(() => "?").join(", ") + ")",
      );
    }
    const inferred = columns.map(() => "");
    const undeclared = columns.flatMap((column, i) => (column.type ? [] : [i]));
    for (const row of statement.iterate()) {
      const values = Object.values(row);
      if (insert && destination) {
        if (count >= destination.rows || bytes >= destination.bytes) {
          truncated = true;
          break;
        }
        insert.run(...values);
        for (const value of values) {
          bytes += storedBytes(value);
        }
      }
      if (rows.length < PREVIEW_LIMIT) {
        rows.push(values.map((value) => (value === null ? null : previewValue(value))));
      }
      for (const i of undeclared) {
        if (values[i] !== null && inferred[i] !== "MIXED") {
          const type = typeOf(values[i]);
          inferred[i] = inferred[i] && inferred[i] !== type ? "MIXED" : type;
        }
      }
      count++;
    }
    for (const i of undeclared) {
      columns[i].type = inferred[i];
    }
    db?.exec("COMMIT");
  } finally {
    db?.close();
  }

  if (destination && db) {
    return {
      columns,
      rows,
      count,
      ...(truncated && { truncated }),
      relation: {
        revision: Relations.Revision.make(destination.revision),
        columns,
        rows: count,
        ...(truncated && { truncated: true as const }),
      },
    };
  }
  return { columns, rows, count };
}

function text(value: SQLOutputValue) {
  if (value === null) {
    return null;
  }
  if (isUint8Array(value)) {
    return "0x" + Buffer.from(value).toString("hex");
  }
  return String(value);
}

export function registerSelectionFunctions(db: DatabaseSync) {
  const options = { deterministic: true, useBigIntArguments: true };
  db.function("mori_text", options, text);
  db.function("mori_contains", options, (value, term) =>
    Number(text(value)?.toLowerCase().includes(String(term).toLowerCase()) ?? false),
  );
}

export function open(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA temp_store=FILE");
    registerSelectionFunctions(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function prepare(db: DatabaseSync, sql: string) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  return statement;
}

export async function read(
  path: string,
  relation: Relations.Descriptor,
  request: Relations.Query,
) {
  using db = open(path);
  return await query("sqlite", relation, request, reader(db));
}

function encode(value: SQLOutputValue, encoding: "json" | undefined) {
  // SQLite can store INTEGER and integral REAL values in the same column.
  if (encoding === "json" && typeof value === "number" && Number.isInteger(value)) {
    return '{"$mori":"real","value":' + jsonCell(value) + "}";
  }
  return encoding === "json" ? jsonCell(value) : value;
}

export function reader(db: DatabaseSync): Read {
  return async (sql, parameters, encoding, fits) => {
    const rows: Array<ReadonlyArray<unknown>> = [];
    for (const row of prepare(db, sql).iterate(...parameters)) {
      const values = Object.values(row).map((value) => encode(value, encoding));
      if (fits && !fits(values.map(cell))) {
        break;
      }
      rows.push(values);
    }
    return rows;
  };
}

function cell(value: unknown) {
  if (value === null || typeof value === "string") {
    return value;
  }
  throw new Error("Expected SQL result text");
}
