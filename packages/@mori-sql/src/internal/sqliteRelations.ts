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

/** A private table whose undeclared columns keep the storage class of every value. */
export function stage(db: DatabaseSync, columns: number) {
  const fields = Array.from({ length: columns }, (_, i) => field(i));
  db.exec("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; BEGIN");
  db.exec("CREATE TABLE data(" + fields.join(", ") + ")");
  const insert = db.prepare(
    "INSERT INTO data VALUES (" + fields.map(() => "?").join(", ") + ")",
  );
  return {
    /** Stores one row and answers the bytes its values take. */
    append(values: ReadonlyArray<SQLOutputValue>) {
      insert.run(...values);
      let bytes = 0;
      for (const value of values) {
        bytes += storedBytes(value);
      }
      return bytes;
    },
    commit: () => db.exec("COMMIT"),
  };
}

/** Runs a statement, shows its first rows, and retains the leading rows at `destination`. */
export function consume(statement: StatementSync, destination?: Destination): Result {
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  const columns = statement
    .columns()
    .map((column) => ({ name: column.name, type: column.type ?? "" }));
  // Each file is private until capture completes.
  using db =
    destination && columns.length ? new DatabaseSync(destination.path) : undefined;
  const staged = db && stage(db, columns.length);
  const rows: Array<Array<unknown>> = [];
  let count = 0;
  let bytes = 0;
  let truncated = false;
  const inferred = columns.map(() => "");
  const undeclared = columns.flatMap((column, i) => (column.type ? [] : [i]));

  for (const row of statement.iterate()) {
    const values = Object.values(row);
    if (staged && destination) {
      if (count >= destination.rows || bytes >= destination.bytes) {
        truncated = true;
        break;
      }
      bytes += staged.append(values);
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
  staged?.commit();

  if (destination && staged) {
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

/** The text the viewer shows for a value. */
function text(value: SQLOutputValue) {
  if (value === null) {
    return null;
  }
  if (isUint8Array(value)) {
    return "0x" + Buffer.from(value).toString("hex");
  }
  return String(value);
}

/**
 * Registers `mori_contains`, which searches the text the viewer shows without regard to
 * case. SQLite folds the case of ASCII letters alone and spells a real differently, so
 * every connection that reads generated SQL needs the function.
 */
export function registerSearch(db: DatabaseSync) {
  db.function(
    "mori_contains",
    { deterministic: true, useBigIntArguments: true },
    (value, term) =>
      Number(text(value)?.toLowerCase().includes(String(term).toLowerCase()) ?? false),
  );
}

export function open(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA temp_store=FILE");
    registerSearch(db);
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

/** Encodes a value exactly for clients that ask for JSON, and as shown text otherwise. */
function encode(value: SQLOutputValue, encoding: "json" | undefined) {
  if (encoding === undefined) {
    return text(value);
  }
  // SQLite can store INTEGER and integral REAL values in the same column.
  if (typeof value === "number" && Number.isInteger(value)) {
    return '{"$mori":"real","value":' + jsonCell(value) + "}";
  }
  return jsonCell(value);
}

export function reader(db: DatabaseSync): Read {
  return async (sql, parameters, encoding, fits) => {
    const rows: Array<ReadonlyArray<string | null>> = [];
    for (const row of prepare(db, sql).iterate(...parameters)) {
      const values = Object.values(row).map((value) => encode(value, encoding));
      if (fits && !fits(values)) {
        break;
      }
      rows.push(values);
    }
    return rows;
  };
}
