/** Opens a DuckDB catalog and scoped native execution connections. @module */
import * as Arrow from "apache-arrow";
import * as Table from "@mori/core/Table";
import * as Fs from "node:fs/promises";
import {
  DuckDBInstance,
  DuckDBTypeId,
  ResultReturnType,
  StatementType,
  listValue,
} from "@duckdb/node-api";
import type { DuckDBConnection, DuckDBValue, DuckDBType } from "@duckdb/node-api";
import { Effect, Predicate, Schema } from "effect";
import type { CatalogRelation, Column } from "./Render.ts";
import { quote } from "@mori/sql-language/Lexer";
import { attachmentPath } from "./internal/attachment.ts";
import type { Attachment } from "./internal/attachment.ts";
import { attempt } from "./internal/session.ts";
import type { Driver } from "./internal/session.ts";
import * as RelationFiles from "./internal/relationFiles.ts";
import * as Relations from "./internal/duckdbRelations.ts";
import * as Preview from "./internal/duckdbPreview.ts";
import * as Parquet from "./internal/parquet.ts";
import { queryCatalog } from "./internal/relationQuery.ts";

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

const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const databaseFilter = (names: ReadonlyArray<string>, temporary = false) =>
  "database_name IN (" +
  [
    ...(names.length ? ["'memory'", ...names.map(literal)] : ["current_database()"]),
    ...(temporary ? ["'temp'"] : []),
  ].join(", ") +
  ")";

function definitions(connection: DuckDBConnection, databases: string) {
  return connection.runAndReadAll(
    `SELECT database_name, schema_name, table_name AS name, 'table' AS kind, sql FROM duckdb_tables() WHERE NOT internal AND ${databases} UNION ALL SELECT database_name,schema_name,view_name,'view',sql FROM duckdb_views() WHERE NOT internal AND ${databases} ORDER BY kind,schema_name,name`,
  );
}

async function inspectRelations(
  connection: DuckDBConnection,
  names: ReadonlyArray<string>,
  temporary = false,
) {
  const databases = temporary ? "database_name = 'temp'" : databaseFilter(names);
  const rows = async (sql: string) =>
    (await connection.runAndReadAll(sql)).getRowObjectsJson();

  const objects = (await definitions(connection, databases)).getRowObjectsJson();

  const columns = await rows(
    `SELECT database_name,schema_name,table_name,column_name,data_type,is_nullable FROM duckdb_columns() WHERE NOT internal AND ${databases} ORDER BY column_index`,
  );

  const keys = await rows(
    `SELECT database_name,schema_name,table_name,constraint_type,constraint_column_names,referenced_table,referenced_column_names FROM duckdb_constraints() WHERE ${databases} AND constraint_type IN ('PRIMARY KEY','FOREIGN KEY')`,
  );

  const relations: Array<CatalogRelation> = objects.map((o) => {
    const alias = text(o.database_name);
    const qualified = names.length !== 0;
    const fields: Array<Column> = columns
      .filter(
        (c) =>
          c.database_name === alias &&
          c.schema_name === o.schema_name &&
          c.table_name === o.name,
      )
      .map((c) => ({
        name: text(c.column_name),
        type: text(c.data_type),
        required: !c.is_nullable,
      }));

    for (const k of keys.filter(
      (k) =>
        k.database_name === alias &&
        k.schema_name === o.schema_name &&
        k.table_name === o.name,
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
            ...(qualified ? [alias] : []),
            temporary ? "temp" : o.schema_name,
            k.referenced_table,
            k.referenced_column_names[i],
          ]
            .map(text)
            .join(".");
        }
      }
    }

    return {
      schema: temporary ? "temp" : text(o.schema_name),
      ...(qualified && { database: alias }),
      name: text(o.name),
      sql: text(o.sql),
      kind: o.kind === "view" ? "view" : "table",
      columns: fields,
    };
  });

  return relations;
}

async function inspect(
  connection: DuckDBConnection,
  names: ReadonlyArray<string> = [],
) {
  const rows = async (sql: string) =>
    (await connection.runAndReadAll(sql)).getRowObjectsJson();

  return {
    relations: await inspectRelations(connection, names),
    schemas: (
      await rows(
        `SELECT database_name,schema_name FROM duckdb_schemas() WHERE ${databaseFilter(names)} AND (schema_name = 'main' OR NOT internal) ORDER BY database_name,schema_name`,
      )
    ).map((row) => {
      const database = text(row.database_name);
      const schema = text(row.schema_name);
      return names.length ? database + "." + schema : schema;
    }),
    version: text((await rows("SELECT version() AS version"))[0].version),
  };
}

/**
 * Opens a database in the current scope. Existing files default to read-only. A
 * retained result keeps the leading rows within `retain`.
 */
export const open = Effect.fnUntraced(function* (
  path: string,
  readWrite = false,
  attachments: ReadonlyArray<Attachment> = [],
  retain: RelationFiles.Retention = RelationFiles.retention,
) {
  const names = attachments.map(({ alias }) => alias);
  const instance = yield* Effect.acquireRelease(
    attempt(() =>
      DuckDBInstance.create(path, {
        access_mode: path === ":memory:" || readWrite ? "READ_WRITE" : "READ_ONLY",
        allow_persistent_secrets: "false",
        autoload_known_extensions: "false",
        autoinstall_known_extensions: "false",
        ...(attachments.length === 0 && { enable_external_access: "false" }),
      }),
    ),
    (i) => Effect.sync(() => i.closeSync()),
  );

  const analysis = yield* Effect.acquireRelease(
    attempt(() => instance.connect()),
    (c) => Effect.sync(() => c.closeSync()),
  );

  if (attachments.length) {
    yield* attempt(async () => {
      // The private instance admits trusted paths before disabling and locking file access.
      for (const source of attachments) {
        await analysis.run(
          "ATTACH " +
            literal(await attachmentPath(source)) +
            " AS " +
            quote(source.alias) +
            " (READ_ONLY)",
        );
      }
      await analysis.run("SET enable_external_access = false");
      await analysis.run("SET lock_configuration = true");
    });
  }

  let execution = yield* attempt(() => instance.connect());
  yield* Effect.addFinalizer(() => Effect.sync(() => execution.closeSync()));
  const meta = yield* attempt(() => inspect(analysis));
  const files = yield* RelationFiles.open();

  const stream = async (sql: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const prepared = await execution.prepare(sql);
    try {
      signal?.throwIfAborted();
      // startStream registers the query on this connection synchronously, so an
      // interrupt can reach it even while getResult is queued on a native worker.
      if (
        attachments.length &&
        [StatementType.ATTACH, StatementType.DETACH].includes(prepared.statementType)
      ) {
        throw new Error("The joined notebook's attachments are fixed.");
      }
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
    async inspect() {
      const connection = await instance.connect();
      try {
        await connection.run("BEGIN TRANSACTION");
        return await inspect(connection, names);
      } finally {
        connection.closeSync();
      }
    },
    inspectTemporary: () => inspectRelations(execution, [], true),
    async selectionSources(signal) {
      signal.throwIfAborted();
      return (await definitions(execution, databaseFilter(names, true)))
        .getRowObjectsJson()
        .map((object) => ({
          reference: [object.database_name, object.schema_name, object.name].map(text),
          kind: object.kind === "view" ? "view" : "table",
          sql: text(object.sql),
        }));
    },
    // DuckDB records each overload's stability. A name replays when every overload is
    // built in, none is volatile, and one is consistent. Names whose overloads only
    // hold within a query, such as now() and current_date, read the clock. A user's
    // macro can shadow a built-in name, so the catalog is read on each check.
    async stableFunctions(names, signal) {
      signal.throwIfAborted();
      const result = await execution.runAndReadAll(
        "SELECT function_name FROM duckdb_functions() WHERE lower(function_name) IN (SELECT unnest(CAST(? AS VARCHAR[]))) GROUP BY function_name HAVING bool_and(internal AND stability IS NOT NULL AND stability <> 'VOLATILE') AND bool_or(stability = 'CONSISTENT')",
        [listValue(names)],
      );
      return result
        .getRowObjectsJson()
        .map((row) => text(row.function_name).toLowerCase());
    },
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
    async execute(sql, signal, revision) {
      const result = await stream(sql, signal);
      if (revision && result.returnType === ResultReturnType.QUERY_RESULT) {
        return files.capture(revision, (path) =>
          Relations.capture(path, revision, result, signal, retain),
        );
      }
      return Relations.consume(result, signal);
    },
    async queryCatalog(relation, request, signal) {
      const temporary = relation.schema === "temp" && relation.database === undefined;
      const db = temporary ? execution : await instance.connect();
      try {
        if (!temporary) {
          await db.run("BEGIN TRANSACTION");
        }
        return await Relations.withRead(db, signal, (read) =>
          queryCatalog("duckdb", relation, request, read),
        );
      } finally {
        if (!temporary) {
          db.closeSync();
        }
      }
    },
    previewSqlDraft: Preview.preview(instance),
    queryRelation: (relation, request, signal) =>
      Relations.read(files.path(relation.revision), relation, request, signal),
    exportRelation: (relation, request, destination, signal) =>
      Parquet.exportDuckDb(
        files.path(relation.revision),
        relation,
        request,
        destination,
        signal,
      ),
    releaseRelation: files.release,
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
