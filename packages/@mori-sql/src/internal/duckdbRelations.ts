/**
 * Writes and reads DuckDB result vectors in a disk-backed database apart from the notebook's.
 *
 * A session keeps all its results behind one such database, each under the name of its
 * revision, so reading a page opens no database of its own. A result starts as a schema of
 * that database, which costs no file. A large one moves to a file attached to it, which
 * gives its room back when the result goes. Only a few files are attached at once, since
 * each holds two open. The results beyond them stay, and the shared file reuses their room.
 *
 * @module
 */
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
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
import type { Files, Retention } from "./relationFiles.ts";

/** The name DuckDB gives the shared database, after its file. */
const SHARED = "results";

/**
 * The bytes on disk from which a result, or the room of deleted ones, counts as large.
 *
 * Freeing room takes a checkpoint of the shared file, so a lower bound would slow down the
 * deletion of small results.
 */
const LARGE = 4 * 1024 * 1024;

/**
 * The most results a session keeps in files of their own.
 *
 * Each holds two files open, and a process may be allowed no more than 1,024.
 */
export const MOST_ATTACHED = 16;

/** The database a session keeps its results in. */
export interface Store {
  readonly connect: () => Promise<DuckDBConnection>;
  /** Makes room for the files of large results. */
  readonly files: Files;
  /** The revisions with a file of their own. */
  readonly attached: Set<string>;
  /** The bytes that results of several chunks take in the shared file. */
  readonly shared: Map<string, number>;
  /** The bytes deleted from the shared file since it last made their room free. */
  deleted: number;
  /** The bytes the shared file takes, which grow by what a capture writes to it. */
  readonly size: () => Promise<number>;
  /** Where {@link exportDuckDb} may write. */
  readonly exports: string;
  readonly close: () => void;
}

const string = (value: string) => "'" + value.replaceAll("'", "''") + "'";

/** The bytes a database takes on disk, with those its log still holds. */
async function sizeOf(path: string) {
  const sizes = await Promise.all(
    [path, path + ".wal"].map((file) =>
      Fs.stat(file).then(
        ({ size }) => size,
        () => 0,
      ),
    ),
  );

  return sizes[0] + sizes[1];
}

/** Opens the database in the directory of `files`, the one directory it reaches. */
export async function openStore(files: Files): Promise<Store> {
  const exports = Path.join(files.root, "exports");
  const path = Path.join(files.root, SHARED + ".db");
  await Fs.mkdir(exports, { recursive: true });
  const instance = await DuckDBInstance.create(path, {
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
    memory_limit: "256MB",
    threads: "2",
  });
  try {
    const own = await instance.connect();
    await own.run("SET allowed_directories = [" + string(files.root) + "]");
    await own.run("SET enable_external_access = false");
    await own.run("SET GLOBAL TimeZone = 'UTC'");
    // The files go with the session, so nothing has to be written back for a next one.
    await own.run("PRAGMA disable_checkpoint_on_shutdown");

    return {
      connect: () => instance.connect(),
      files,
      attached: new Set(),
      shared: new Map(),
      deleted: 0,
      size: async () => {
        const reader = await own.runAndReadAll(
          "SELECT used_blocks * block_size FROM pragma_database_size() WHERE database_name = " +
            string(SHARED),
        );
        const log = await Fs.stat(path + ".wal").then(
          (stat) => stat.size,
          () => 0,
        );

        return Number(reader.getRows()[0]?.[0] ?? 0) + log;
      },
      exports,
      close: () => {
        own.closeSync();
        instance.closeSync();
      },
    };
  } catch (error) {
    instance.closeSync();
    throw error;
  }
}

/** Runs `work` on a connection whose `data` is the table of `revision`. */
export async function within<A>(
  store: Store,
  revision: string,
  work: (db: DuckDBConnection) => Promise<A>,
): Promise<A> {
  const db = await store.connect();
  try {
    await db.run("USE " + quote(revision));

    return await work(db);
  } finally {
    db.closeSync();
  }
}

/** The schema of a result in the shared database, apart from a file of the same name. */
const schemaOf = (revision: string) => SHARED + "." + quote(revision);

/** Deletes a result from the shared file and frees its room once that is worth it. */
async function dropShared(store: Store, db: DuckDBConnection, revision: string) {
  await db.run("DROP SCHEMA IF EXISTS " + schemaOf(revision) + " CASCADE");
  store.deleted += store.shared.get(revision) ?? 0;
  store.shared.delete(revision);

  if (store.deleted >= LARGE) {
    const { deleted } = store;
    store.deleted = 0;
    // DuckDB refuses while another transaction writes, and the next deletion asks again.
    await db.run("CHECKPOINT " + SHARED).catch(() => {
      store.deleted += deleted;
    });
  }
}

/** Deletes the file of a result. */
async function dropAttached(store: Store, db: DuckDBConnection, revision: string) {
  await db.run("DETACH DATABASE IF EXISTS " + quote(revision));
  store.attached.delete(revision);
  await store.files.release(revision);
}

/** Deletes a result, if the store holds it. */
export async function drop(store: Store, revision: string) {
  const db = await store.connect();
  try {
    if (store.attached.has(revision)) {
      await dropAttached(store, db, revision);
    }
    await dropShared(store, db, revision);
  } finally {
    db.closeSync();
  }
}

/**
 * Moves the rows of a large result to a file of their own and answers its path.
 *
 * The result stays where it is, and nothing is answered, when enough files are attached
 * or this one cannot be opened or written.
 */
async function separate(
  store: Store,
  db: DuckDBConnection,
  revision: string,
  fields: string,
) {
  if (store.attached.size >= MOST_ATTACHED) {
    return undefined;
  }
  store.attached.add(revision);
  const table = quote(revision) + ".main.data";
  let path: string;
  try {
    path = await store.files.create(revision);
    await db.run("ATTACH " + string(path) + " AS " + quote(revision));
    await db.run("CREATE TABLE " + table + "(" + fields + ")");
    await db.run(
      "INSERT INTO " + table + " SELECT * FROM " + schemaOf(revision) + ".data",
    );
  } catch {
    // A process out of open files cannot delete the directory either. It goes with the session.
    await dropAttached(store, db, revision).catch(() => undefined);

    return undefined;
  }
  await dropShared(store, db, revision);

  return path;
}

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

/**
 * Copies the leading rows of a result into the store until the result ends or passes the
 * retention budget.
 *
 * A result of one chunk is written in one transaction. A longer one commits the chunks
 * appended so far before it reads on, at intervals that keep the store's growth between
 * two size checks near 1/64 of the budget. The caller {@link drop}s what a failed capture
 * leaves.
 */
export async function capture(
  store: Store,
  revision: string,
  result: DuckDBResult,
  signal: AbortSignal,
  retain: Retention,
): Promise<Result> {
  signal.throwIfAborted();
  const db = await store.connect();
  try {
    const { types, columns } = describe(result);
    const fields = types.map((type, i) => field(i) + " " + typeName(type)).join(", ");
    let open = true;
    await db.run("BEGIN TRANSACTION");
    await db.run("CREATE SCHEMA " + schemaOf(revision));
    await db.run("CREATE TABLE " + schemaOf(revision) + ".data(" + fields + ")");
    let appender = await db.createAppender("data", revision, SHARED);
    let path: string | undefined;
    let settled = false;
    const rows: Array<Array<string | null>> = [];
    let count = 0;
    let before = 0;
    let size = 0;
    let pending = 0;
    let interval = 1;
    let truncated = false;
    try {
      for await (const chunk of result) {
        signal.throwIfAborted();
        if (pending >= interval) {
          if (open) {
            before = await store.size();
          }
          appender.flushSync();
          if (open) {
            await db.run("COMMIT");
            open = false;
          }
          if (path === undefined) {
            size = (await store.size()) - before;
            store.shared.set(revision, size);
          } else {
            size = await sizeOf(path);
          }
          if (!settled && size >= LARGE) {
            settled = true;
            appender.closeSync();
            path = await separate(store, db, revision, fields);
            appender =
              path === undefined
                ? await db.createAppender("data", revision, SHARED)
                : await db.createAppender("data", "main", revision);
          }
          pending = 0;
          const chunkBytes = (size / count) * chunk.rowCount;
          interval = Math.max(
            1,
            Math.min(64, Math.floor(retain.bytes / 64 / Math.max(chunkBytes, 1))),
          );
        }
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
        pending += 1;
        if (truncated) {
          break;
        }
      }
    } finally {
      appender.closeSync();
    }
    signal.throwIfAborted();
    if (open) {
      await db.run("COMMIT");
    }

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
}

export const read = (
  store: Store,
  relation: Relations.Descriptor,
  request: Relations.Query,
  signal: AbortSignal,
) => {
  signal.throwIfAborted();

  return within(store, relation.revision, (db) =>
    withRead(db, signal, (read) => query("duckdb", relation, request, read)),
  );
};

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
