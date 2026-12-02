/** Encodes retained native values using DuckDB's Parquet writer. @module */
import * as DuckDB from "@duckdb/node-api";
import type * as Relations from "@mori/protocol/Relations";
import * as Path from "node:path";
import { quote } from "@mori/sql-language/Lexer";
import { field, selectRows } from "./relationQuery.ts";
import type { Parameter } from "./relationQuery.ts";

const string = (value: string) => "'" + value.replaceAll("'", "''") + "'";

export async function withWriter<A>(
  path: string,
  destination: string,
  readOnly: boolean,
  write: (db: DuckDB.DuckDBConnection) => Promise<A>,
): Promise<A> {
  const directory = Path.dirname(destination);
  const instance = await DuckDB.DuckDBInstance.create(path, {
    access_mode: readOnly ? "READ_ONLY" : "READ_WRITE",
    autoload_known_extensions: "false",
    autoinstall_known_extensions: "false",
    memory_limit: "128MB",
    temp_directory: directory,
    threads: "1",
  });
  try {
    const db = await instance.connect();
    try {
      await db.run(`SET allowed_directories = [${string(directory)}]`);
      await db.run("SET enable_external_access = false");
      return await write(db);
    } finally {
      db.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

export function alias(value: string, column: Relations.Column, ordinal: number) {
  return `${value} AS ${quote(column.name || `column_${ordinal + 1}`)}`;
}

export async function copy(
  db: DuckDB.DuckDBConnection,
  rows: string,
  values: Array<Parameter>,
  destination: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const statement = await db.prepare(
    `COPY (${rows}) TO ${string(destination)} (FORMAT PARQUET, ROW_GROUP_SIZE 8192)`,
  );
  try {
    statement.bind(values);
    signal?.throwIfAborted();
    await statement.run();
  } finally {
    statement.destroySync();
  }
}

function textEncoding(type: DuckDB.DuckDBType): boolean {
  switch (type.typeId) {
    case DuckDB.DuckDBTypeId.HUGEINT:
    case DuckDB.DuckDBTypeId.UHUGEINT:
    case DuckDB.DuckDBTypeId.INTERVAL:
    case DuckDB.DuckDBTypeId.TIME_TZ:
      return true;
    case DuckDB.DuckDBTypeId.ARRAY:
    case DuckDB.DuckDBTypeId.LIST:
      return textEncoding(type.valueType);
    case DuckDB.DuckDBTypeId.MAP:
      return textEncoding(type.keyType) || textEncoding(type.valueType);
    case DuckDB.DuckDBTypeId.STRUCT:
      return type.entryTypes.some(textEncoding);
    case DuckDB.DuckDBTypeId.UNION:
      return type.memberTypes.some(textEncoding);
    default:
      return false;
  }
}

export async function exportDuckDb(
  path: string,
  relation: Relations.Descriptor,
  selection: Relations.ExportSelection,
  destination: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await withWriter(path, destination, true, async (db) => {
    signal.throwIfAborted();
    const interrupt = () => db.interrupt();
    signal.addEventListener("abort", interrupt, { once: true });
    try {
      const { columns, order, values, where } = selectRows(
        "duckdb",
        relation,
        selection,
      );
      const schema = await db.run("SELECT * FROM data LIMIT 0");
      signal.throwIfAborted();
      const types = schema.columnTypes();
      const projection = columns
        .map((i) => {
          const name = field(i);
          const value = textEncoding(types[i]) ? `CAST(${name} AS VARCHAR)` : name;
          return alias(value, relation.columns[i], i);
        })
        .join(", ");
      await copy(
        db,
        `SELECT ${projection} FROM data${where} ORDER BY ${order}`,
        values,
        destination,
        signal,
      );
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", interrupt);
    }
  });
}
