/** Materializes tabular files before a notebook opens its read-only database. @module */
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DuckDBInstance, DuckDBTypeId } from "@duckdb/node-api";
import type { DuckDBResult, DuckDBValue } from "@duckdb/node-api";
import { Predicate } from "effect";
import { quote } from "@mori/sql-language/Lexer";
import type { Dialect } from "@mori/sql-language/Lexer";

const readers = [
  { extension: "csv", reader: "read_csv($1, delim=chr(44))" },
  { extension: "tsv", reader: "read_csv($1, delim=chr(9))" },
  { extension: "json", reader: "read_json($1)" },
  { extension: "ndjson", reader: "read_json($1, format='newline_delimited')" },
  { extension: "jsonl", reader: "read_json($1, format='newline_delimited')" },
  { extension: "parquet", reader: "read_parquet($1, hive_partitioning=false)" },
];

export const format = (filename: string) => {
  const ext = Path.extname(filename).slice(1).toLowerCase();
  return readers.find(({ extension }) => extension === ext);
};

function sqliteType(id: DuckDBTypeId) {
  switch (id) {
    case DuckDBTypeId.BOOLEAN:
    case DuckDBTypeId.TINYINT:
    case DuckDBTypeId.SMALLINT:
    case DuckDBTypeId.INTEGER:
    case DuckDBTypeId.BIGINT:
    case DuckDBTypeId.UTINYINT:
    case DuckDBTypeId.USMALLINT:
    case DuckDBTypeId.UINTEGER:
      return "INTEGER";
    case DuckDBTypeId.FLOAT:
    case DuckDBTypeId.DOUBLE:
      return "REAL";
    case DuckDBTypeId.BLOB:
      return "BLOB";
    default:
      return "TEXT";
  }
}

function sqliteValue(value: DuckDBValue, type: ReturnType<typeof sqliteType>) {
  if (value === null || typeof value === "string") {
    return value;
  }
  if (type === "TEXT") {
    return String(value);
  }
  if (typeof value === "boolean") {
    return Number(value);
  }
  if (
    typeof value === "object" &&
    "bytes" in value &&
    Predicate.isUint8Array(value.bytes)
  ) {
    return value.bytes;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return value;
  }
  throw new Error("Could not convert a value to SQLite " + type);
}

async function writeSqlite(path: string, result: DuckDBResult) {
  const db = new DatabaseSync(path);
  try {
    const types = result.columnTypes().map((type) => sqliteType(type.typeId));
    const fields = result
      .columnNames()
      .map((name, index) => quote(name) + " " + types[index]);
    db.exec("BEGIN; CREATE TABLE data (" + fields.join(", ") + ")");
    const insert = db.prepare(
      "INSERT INTO data VALUES (" + fields.map(() => "?").join(", ") + ")",
    );
    for await (const chunk of result) {
      chunk.visitRows((row) =>
        insert.run(...row.map((value, index) => sqliteValue(value, types[index]))),
      );
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

export async function materialize(
  source: string,
  format: (typeof readers)[number],
  directory: string,
  engine: Dialect,
) {
  // DuckDB expands glob characters in reader paths, including bound arguments.
  const input = Path.join(directory, "source." + format.extension);
  await Fs.symlink(source, input, "file");
  const target = Path.join(directory, "data." + engine);
  const instance = await DuckDBInstance.create(
    engine === "duckdb" ? target : ":memory:",
    {
      autoload_known_extensions: "false",
      autoinstall_known_extensions: "false",
      memory_limit: "256MiB",
      temp_directory: directory,
      threads: "2",
    },
  );
  try {
    const connection = await instance.connect();
    try {
      await connection.run("SET allowed_paths = [$1]", [input]);
      await connection.run("SET enable_external_access = false");
      const select = "SELECT * FROM " + format.reader;
      if (engine === "duckdb") {
        await connection.run("CREATE TABLE data AS " + select, [input]);
      } else {
        await writeSqlite(target, await connection.stream(select, [input]));
      }
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
  return target;
}
