/** Writes and reads DuckDB result vectors in an independent disk-backed database. @module */
import * as Fs from "node:fs/promises";
import { DuckDBInstance, DuckDBTypeId } from "@duckdb/node-api";
import type {
  DuckDBConnection,
  DuckDBDataChunk,
  DuckDBResult,
  DuckDBType,
} from "@duckdb/node-api";
import * as Relations from "@mori/protocol/Relations";
import * as Text from "@mori/relations/Text";
import { jsonColumn, plain } from "./duckdbJson.ts";
import { quote } from "@mori/sql-language/Lexer";
import { PREVIEW_LIMIT } from "../Render.ts";
import type { Result } from "../Render.ts";
import { field, query } from "./relationQuery.ts";
import type { Read } from "./relationQuery.ts";
import type { Retention } from "./relationFiles.ts";

const options = {
  enable_external_access: "false",
  memory_limit: "128MB",
  threads: "2",
};

function typeName(type: DuckDBType): string {
  if (type.alias === "JSON") {
    return "JSON";
  }
  switch (type.typeId) {
    case DuckDBTypeId.LIST:
      return typeName(type.valueType) + "[]";
    case DuckDBTypeId.ARRAY:
      return typeName(type.valueType) + "[" + String(type.length) + "]";
    case DuckDBTypeId.MAP:
      return "MAP(" + typeName(type.keyType) + ", " + typeName(type.valueType) + ")";
    case DuckDBTypeId.STRUCT:
      return (
        "STRUCT(" +
        type.entryNames
          .map((name, i) => quote(name) + " " + typeName(type.entryTypes[i]))
          .join(", ") +
        ")"
      );
    case DuckDBTypeId.UNION:
      return (
        "UNION(" +
        type.memberTags
          .map((name, i) => quote(name) + " " + typeName(type.memberTypes[i]))
          .join(", ") +
        ")"
      );
    default:
      return type.toString();
  }
}

function describe(result: DuckDBResult) {
  const types = result.columnTypes();
  const columns = result
    .columnNames()
    .map((name, i) => ({ name, type: typeName(types[i]) }));
  return { types, columns };
}

/** Appends a chunk's leading rows to the preview until it holds PREVIEW_LIMIT rows. */
function preview(
  chunk: DuckDBDataChunk,
  types: ReadonlyArray<DuckDBType>,
  rows: Array<Array<string | null>>,
) {
  const shown = Math.min(chunk.rowCount, PREVIEW_LIMIT - rows.length);
  for (let i = 0; i < shown; i++) {
    rows.push(
      chunk.getRowValues(i).map((value, index) => {
        if (value === null) {
          return null;
        }
        if (
          typeof value === "object" &&
          "bytes" in value &&
          types[index].typeId === DuckDBTypeId.BLOB
        ) {
          return Text.preview(value.bytes);
        }
        const exact = plain(value, types[index]);
        return Text.preview(typeof exact === "object" ? String(exact) : exact);
      }),
    );
  }
}

export async function consume(
  result: DuckDBResult,
  signal: AbortSignal,
): Promise<Result> {
  const { types, columns } = describe(result);
  const rows: Array<Array<string | null>> = [];
  let count = 0;

  for await (const chunk of result) {
    signal.throwIfAborted();
    preview(chunk, types, rows);
    count += chunk.rowCount;
    if (count > PREVIEW_LIMIT) {
      return { columns, count: PREVIEW_LIMIT, rows, truncated: true };
    }
  }
  signal.throwIfAborted();
  return { columns, count, rows };
}

async function stored(path: string) {
  const sizes = await Promise.all(
    [path, path + ".wal"].map((file) =>
      Fs.stat(file).then(
        (stat) => stat.size,
        () => 0,
      ),
    ),
  );
  return sizes[0] + sizes[1];
}

/**
 * Copies the leading rows of a result into a private database until the result ends
 * or passes the retention budget. Each flush commits the appended chunks, and the
 * flush interval keeps the file's growth between size checks near 1/64 of the budget.
 */
export async function capture(
  path: string,
  revision: string,
  result: DuckDBResult,
  signal: AbortSignal,
  retain: Retention,
): Promise<Result> {
  const instance = await DuckDBInstance.create(path, options);
  try {
    const db = await instance.connect();
    try {
      signal.throwIfAborted();
      const { types, columns } = describe(result);
      const fields = types.map((type, i) => field(i) + " " + typeName(type));
      await db.run("CREATE TABLE data(" + fields.join(", ") + ")");
      const appender = await db.createAppender("data");
      const rows: Array<Array<string | null>> = [];
      let count = 0;
      let size = 0;
      let pending = 0;
      let interval = 1;
      let truncated = false;
      try {
        for await (const chunk of result) {
          signal.throwIfAborted();
          if (count >= retain.rows || size >= retain.bytes) {
            truncated = true;
            break;
          }
          if (count + chunk.rowCount > retain.rows) {
            chunk.rowCount = retain.rows - count;
            truncated = true;
          }
          preview(chunk, types, rows);
          appender.appendDataChunk(chunk);
          count += chunk.rowCount;
          if (truncated) {
            break;
          }
          pending += 1;
          if (pending >= interval) {
            appender.flushSync();
            size = await stored(path);
            pending = 0;
            const chunkBytes = (size / count) * chunk.rowCount;
            interval = Math.max(
              1,
              Math.min(64, Math.floor(retain.bytes / 64 / Math.max(chunkBytes, 1))),
            );
          }
        }
      } finally {
        appender.closeSync();
      }
      signal.throwIfAborted();
      return {
        columns,
        count,
        rows,
        ...(truncated && { truncated }),
        relation: {
          revision: Relations.Revision.make(revision),
          columns,
          rows: count,
          ...(truncated && { truncated: true as const }),
        },
      };
    } finally {
      db.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

export async function read(
  path: string,
  relation: Relations.Descriptor,
  request: Relations.Query,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const instance = await DuckDBInstance.create(path, {
    ...options,
    access_mode: "READ_ONLY",
  });
  try {
    const db = await instance.connect();
    try {
      await db.run("SET TimeZone = 'UTC'");
      return await withRead(db, signal, (read) =>
        query("duckdb", relation, request, read),
      );
    } finally {
      db.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

function text(value: unknown) {
  if (value === null || typeof value === "string") {
    return value;
  }
  throw new Error("Expected SQL result text");
}

/** Runs `work` on a connection whose statement stops when the signal aborts. */
export async function interruptible<A>(
  db: DuckDBConnection,
  signal: AbortSignal,
  work: () => Promise<A>,
) {
  signal.throwIfAborted();
  const interrupt = () => db.interrupt();
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    return await work();
  } finally {
    signal.removeEventListener("abort", interrupt);
  }
}

/** Binds aggregate and page parameters and reads until the signal aborts. */
export const reader =
  (db: DuckDBConnection, signal: AbortSignal): Read =>
  async (sql, parameters, encoding, fits) => {
    signal.throwIfAborted();
    const statement = await db.prepare(sql);
    try {
      statement.bind(parameters);
      signal.throwIfAborted();
      const result = await statement.start().getResult();
      if (encoding === undefined && fits === undefined) {
        return await result.getRows();
      }
      const rows: Array<ReadonlyArray<string | null>> = [];
      const types = result.columnTypes();
      for await (const chunk of result) {
        signal.throwIfAborted();
        const readers = Array.from({ length: chunk.columnCount }, (_, i) =>
          jsonColumn(chunk.getColumnVector(i), types[i]),
        );
        for (let row = 0; row < chunk.rowCount; row++) {
          const values =
            encoding === undefined
              ? chunk.getRowValues(row).map(text)
              : readers.map((read) => read(row));
          if (fits && !fits(values)) {
            return rows;
          }
          rows.push(values);
        }
      }
      return rows;
    } finally {
      statement.destroySync();
    }
  };

/** Reads as {@link reader} does and interrupts the native read on disconnect. */
export const withRead = <A>(
  db: DuckDBConnection,
  signal: AbortSignal,
  work: (read: Read) => Promise<A>,
) => interruptible(db, signal, () => work(reader(db, signal)));
