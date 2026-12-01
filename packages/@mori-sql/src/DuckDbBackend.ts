/** Opens a DuckDB catalog and scoped native execution connections. @module */
import * as Arrow from "apache-arrow";
import * as Table from "@mori/core/Table";
import * as Fs from "node:fs/promises";
import { DuckDBInstance, DuckDBTypeId } from "@duckdb/node-api";
import type { DuckDBConnection, DuckDBValue, DuckDBType } from "@duckdb/node-api";
import { Effect, Predicate, Schema } from "effect";
import { PREVIEW_LIMIT, previewValue } from "./Render.ts";
import type { CatalogRelation, Column } from "./Render.ts";
import { quote } from "./internal/lexer.ts";
import { attempt } from "./internal/session.ts";
import type { Driver } from "./internal/session.ts";

/** Preserves exact integers and binary buffers supplied by DuckDB. */
function arrowType(type: DuckDBType): Arrow.DataType {
  switch (type.typeId) {
    case DuckDBTypeId.ARRAY:
    case DuckDBTypeId.LIST:
      return new Arrow.List(new Arrow.Field("item", arrowType(type.valueType), true));
    case DuckDBTypeId.STRUCT:
      return new Arrow.Struct(
        type.entryNames.map(
          (name, i) => new Arrow.Field(name, arrowType(type.entryTypes[i]), true),
        ),
      );
    case DuckDBTypeId.ENUM:
      return new Arrow.Utf8();
    case DuckDBTypeId.UBIGINT:
      return new Arrow.Uint64();
    default:
      return Table.dataType(type.toString());
  }
}

type ArrowField =
  | null
  | string
  | number
  | boolean
  | bigint
  | Uint8Array
  | Uint32Array
  | ReadonlyArray<ArrowField>
  | { readonly [name: string]: ArrowField };
function sqlValue(value: DuckDBValue, type: DuckDBType): ArrowField {
  if (value === null) {
    return null;
  }
  if (typeof value === "number" && Table.sqlType(type.toString()) === "integer") {
    return BigInt(value);
  }
  if (typeof value !== "object") {
    return value;
  }
  if (
    "items" in value &&
    (type.typeId === DuckDBTypeId.ARRAY || type.typeId === DuckDBTypeId.LIST)
  ) {
    return value.items.map((item) => sqlValue(item, type.valueType));
  }
  if (
    "entries" in value &&
    type.typeId === DuckDBTypeId.STRUCT &&
    !Array.isArray(value.entries)
  ) {
    const entries = value.entries;
    return Object.fromEntries(
      type.entryNames.map((name, i) => [
        name,
        sqlValue(entries[name], type.entryTypes[i]),
      ]),
    );
  }
  if ("bytes" in value && Predicate.isUint8Array(value.bytes)) {
    return value.bytes;
  }
  if ("days" in value) {
    return value.days * 86_400_000;
  }
  if ("micros" in value) {
    return value.micros;
  }
  if ("value" in value && "scale" in value && typeof value.value === "bigint") {
    const words = new Uint32Array(4);
    for (let i = 0; i < words.length; i++) {
      words[i] = Number(BigInt.asUintN(32, value.value >> BigInt(i * 32)));
    }
    return words;
  }
  throw new Error(
    `Cast SQL type ${type.toString()} to VARCHAR in the query to transfer it as text.`,
  );
}

function text(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Expected DuckDB catalog text");
  }

  return value;
}

async function inspect(connection: DuckDBConnection) {
  const rows = async (sql: string) =>
    (await connection.runAndReadAll(sql)).getRowObjectsJson();

  const objects = await rows(
    "SELECT schema_name, table_name AS name, 'table' AS kind, sql FROM duckdb_tables() WHERE NOT internal UNION ALL SELECT schema_name,view_name,'view',sql FROM duckdb_views() WHERE NOT internal ORDER BY kind,schema_name,name",
  );

  const columns = await rows(
    "SELECT schema_name,table_name,column_name,data_type,is_nullable FROM duckdb_columns() WHERE NOT internal ORDER BY column_index",
  );

  const keys = await rows(
    "SELECT schema_name,table_name,constraint_type,constraint_column_names,referenced_table,referenced_column_names FROM duckdb_constraints() WHERE constraint_type IN ('PRIMARY KEY','FOREIGN KEY')",
  );

  const relations: Array<CatalogRelation> = objects.map((o) => {
    const fields: Array<Column> = columns
      .filter((c) => c.schema_name === o.schema_name && c.table_name === o.name)
      .map((c) => ({
        name: text(c.column_name),
        type: text(c.data_type),
        required: !c.is_nullable,
      }));

    for (const k of keys.filter(
      (k) => k.schema_name === o.schema_name && k.table_name === o.name,
    )) {
      if (!Array.isArray(k.constraint_column_names)) {
        continue;
      }

      for (const [i, name] of k.constraint_column_names.entries()) {
        const col = fields.find((c) => c.name === name);

        if (!col) {
          continue;
        }

        if (k.constraint_type === "PRIMARY KEY") {
          col.primary = true;
        } else if (Array.isArray(k.referenced_column_names)) {
          col.foreign = [
            o.schema_name,
            k.referenced_table,
            k.referenced_column_names[i],
          ]
            .map(text)
            .join(".");
        }
      }
    }

    return {
      schema: text(o.schema_name),
      name: text(o.name),
      sql: text(o.sql),
      kind: o.kind === "view" ? "view" : "table",
      columns: fields,
    };
  });

  return {
    relations,
    version: text((await rows("SELECT version() AS version"))[0].version),
  };
}

/** Opens a database in the current scope. Existing files default to read-only. */
export const open = Effect.fnUntraced(function* (path: string, readWrite = false) {
  const instance = yield* Effect.acquireRelease(
    attempt(() =>
      DuckDBInstance.create(path, {
        access_mode: path === ":memory:" || readWrite ? "READ_WRITE" : "READ_ONLY",
        enable_external_access: "false",
      }),
    ),
    (i) => Effect.sync(() => i.closeSync()),
  );

  const analysis = yield* Effect.acquireRelease(
    attempt(() => instance.connect()),
    (c) => Effect.sync(() => c.closeSync()),
  );

  let execution = yield* attempt(() => instance.connect());
  yield* Effect.addFinalizer(() => Effect.sync(() => execution.closeSync()));
  const meta = yield* attempt(() => inspect(analysis));

  const stream = async (sql: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const prepared = await execution.prepare(sql);
    try {
      signal?.throwIfAborted();
      // startStream registers the query on this connection synchronously, so an
      // interrupt can reach it even while getResult is queued on a native worker.
      return await prepared.startStream().getResult();
    } finally {
      prepared.destroySync();
    }
  };

  const tables = new Set<string>();
  const discard = async (name: string, signal?: AbortSignal) => {
    const kind = tables.has(name) ? "TABLE" : "VIEW";
    await stream("DROP " + kind + " IF EXISTS temp.main." + quote(name), signal);
    tables.delete(name);
  };
  const driver: Driver = {
    catalog: { engine: "duckdb", path, ...meta },
    async readTable(name, signal) {
      const result = await stream("SELECT * FROM " + quote(name), signal);
      const columns = result
        .columnNames()
        .map((label, i) => ({ name: label, type: result.columnType(i) }));
      const table = new Table.Builder(
        columns.map(({ name: label, type }) => ({
          name: label,
          type: arrowType(type),
        })),
      );
      for await (const chunk of result) {
        signal?.throwIfAborted();
        for (let i = 0; i < chunk.rowCount; i++) {
          table.append(
            chunk
              .getRowValues(i)
              .map((value, index) => sqlValue(value, columns[index].type)),
          );
        }
      }
      return table.finish();
    },
    async execute(sql, signal) {
      const result = await stream(sql, signal);
      const columns = result
        .columnNames()
        .map((name, i) => ({ name, type: result.columnType(i).toString() }));

      let count = 0;
      const rows: Array<Array<unknown>> = [];

      for await (const chunk of result) {
        signal.throwIfAborted();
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
                result.columnTypeId(index) === DuckDBTypeId.BLOB
              ) {
                return previewValue(value.bytes);
              }
              return previewValue(value);
            }),
          );
        }
        count += chunk.rowCount;

        if (count > PREVIEW_LIMIT) {
          return { columns, count: PREVIEW_LIMIT, rows, truncated: true };
        }
      }

      return { columns, count, rows };
    },
    async bind(name, sql, signal) {
      if (tables.has(name)) {
        await discard(name, signal);
      }
      const query = /^(?:DESCRIBE|SUMMARIZE|SHOW)\b/i.test(sql)
        ? "SELECT * FROM (" + sql + ")"
        : sql;

      await stream(
        "CREATE OR REPLACE TEMP VIEW " + quote(name) + " AS " + query,
        signal,
      );
    },
    async materialize(name, sql, signal) {
      if (!tables.has(name)) {
        await discard(name, signal);
      }
      await stream(
        "CREATE OR REPLACE TEMP TABLE " + quote(name) + " AS " + sql,
        signal,
      );
      tables.add(name);
    },
    discard,
    interrupt: () => execution.interrupt(),
    async reset() {
      const next = await instance.connect();
      execution.closeSync();
      execution = next;
      tables.clear();
    },
    async validate(sql) {
      try {
        await analysis.extractStatements(sql);

        return;
      } catch (error) {
        const result = await analysis.runAndReadAll(
          "SELECT json_serialize_sql(CAST(? AS VARCHAR))",
          [sql],
        );

        const issue = Schema.decodeUnknownSync(
          Schema.fromJsonString(
            Schema.Struct({
              error_message: Schema.optionalKey(Schema.String),
              position: Schema.optionalKey(
                Schema.Union([Schema.String, Schema.Number]),
              ),
            }),
          ),
        )(text(result.getRowsJson()[0][0]));

        const offset =
          issue.position === undefined
            ? {}
            : {
                // DuckDB counts Unicode code points in parser diagnostics.
                offset: Array.from(sql).slice(0, Number(issue.position)).join("")
                  .length,
              };

        return {
          kind: "syntax",
          message: issue.error_message ?? String(error),
          ...offset,
        };
      }
    },
    async copy(target) {
      if (path === ":memory:") {
        throw new Error("Fork a file-backed DuckDB database.");
      }

      if (readWrite) {
        await execution.run("CHECKPOINT");
      }
      await Fs.copyFile(path, target, Fs.constants.COPYFILE_EXCL);
      await Fs.copyFile(
        path + ".wal",
        target + ".wal",
        Fs.constants.COPYFILE_EXCL,
      ).catch((error: unknown) => {
        if (!Predicate.hasProperty(error, "code") || error.code !== "ENOENT") {
          throw error;
        }
      });
    },
  };

  return driver;
});
