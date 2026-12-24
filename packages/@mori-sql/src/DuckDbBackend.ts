/** Opens a DuckDB catalog and scoped native execution connections. @module */
import * as Fs from "node:fs/promises";
import {
  DuckDBInstance,
  ResultReturnType,
  StatementType,
  listValue,
} from "@duckdb/node-api";
import type { DuckDBConnection } from "@duckdb/node-api";
import { Effect, Predicate, Schema } from "effect";
import * as Results from "./DuckDbResults.ts";
import type { CatalogRelation, Column } from "./Render.ts";
import { quote } from "@mori/sql-language/Lexer";
import { attachmentPath } from "./internal/attachment.ts";
import type { Attachment } from "./internal/attachment.ts";
import { attempt, settled } from "./internal/driver.ts";
import type { Driver } from "./internal/driver.ts";
import type * as RelationFiles from "./internal/relationFiles.ts";
import * as Relations from "./internal/duckdbRelations.ts";
import * as Preview from "./internal/duckdbPreview.ts";
import { queryCatalog } from "./internal/relationQuery.ts";

function text(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Expected DuckDB catalog text");
  }

  return value;
}

/** The parse error DuckDB serializes for a statement it rejects. */
const decodeIssue = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      error_message: Schema.optionalKey(Schema.String),
      position: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
    }),
  ),
);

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
  retain?: RelationFiles.Retention,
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
    yield* settled(async () => {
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

  let execution: DuckDBConnection = yield* Effect.acquireRelease(
    attempt(() => instance.connect()),
    () => Effect.sync(() => execution.closeSync()),
  );
  // A host that stops while it starts closes the instance only after its last query.
  const meta = yield* settled(() => inspect(analysis));
  const results = yield* Results.open(retain);

  /** Runs session work, whose statement an interrupted caller stops. */
  const session = <A>(work: (signal: AbortSignal) => Promise<A>) =>
    settled((signal) => Relations.interruptible(execution, signal, () => work(signal)));
  const stream = async (sql: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const prepared = await execution.prepare(sql);
    try {
      signal.throwIfAborted();
      // startStream registers the query on this connection synchronously, so an
      // interrupt can reach it even while getResult is queued on a native worker.
      if (
        attachments.length &&
        [StatementType.ATTACH, StatementType.DETACH].includes(prepared.statementType)
      ) {
        throw new Error("The joined document's attachments are fixed.");
      }
      return await prepared.startStream().getResult();
    } finally {
      prepared.destroySync();
    }
  };

  /** Whether two reads of the transaction id agree, or the transaction refuses them. */
  const inTransaction = async () => {
    // In autocommit each statement runs in a transaction of its own, so two reads of
    // the transaction id agree only inside an explicit one. An aborted transaction
    // refuses the read. The qualified name reaches the built-in function past a macro
    // a notebook defines with the same name.
    try {
      const ids: Array<string> = [];

      for (let read = 0; read < 2; read += 1) {
        const reader = await execution.runAndReadAll(
          "SELECT system.main.txid_current()",
        );
        ids.push(String(reader.getRows()[0]?.[0]));
      }

      return ids[0] === ids[1];
    } catch (error) {
      if (error instanceof Error && /transaction is aborted/i.test(error.message)) {
        return true;
      }
      throw error;
    }
  };

  const tables = new Set<string>();
  const discard = async (name: string, signal: AbortSignal) => {
    const kind = tables.has(name) ? "TABLE" : "VIEW";
    await stream("DROP " + kind + " IF EXISTS temp.main." + quote(name), signal);
    tables.delete(name);
  };
  const driver: Driver = {
    catalog: { engine: "duckdb", path, ...meta },
    inspect: settled(async () => {
      const connection = await instance.connect();
      try {
        await connection.run("BEGIN TRANSACTION");
        return await inspect(connection, names);
      } finally {
        connection.closeSync();
      }
    }),
    inspectTemporary: session(() => inspectRelations(execution, [], true)),
    selectionSources: session(async () =>
      (await definitions(execution, databaseFilter(names, true)))
        .getRowObjectsJson()
        .map((object) => ({
          reference: [object.database_name, object.schema_name, object.name].map(text),
          kind: object.kind === "view" ? "view" : "table",
          sql: text(object.sql),
        })),
    ),
    // DuckDB records each overload's stability. A name replays when every overload is
    // built in, none is volatile, and one is consistent. Names whose overloads only
    // hold within a query, such as now() and current_date, read the clock. A user's
    // macro can shadow a built-in name, so the catalog is read on each check.
    stableFunctions: (names) =>
      session(async () => {
        const result = await execution.runAndReadAll(
          "SELECT function_name FROM duckdb_functions() WHERE lower(function_name) IN (SELECT unnest(CAST(? AS VARCHAR[]))) GROUP BY function_name HAVING bool_and(internal AND stability IS NOT NULL AND stability <> 'VOLATILE') AND bool_or(stability = 'CONSISTENT')",
          [listValue(names)],
        );
        return result
          .getRowObjectsJson()
          .map((row) => text(row.function_name).toLowerCase());
      }),
    readTable: (name) =>
      session(async (signal) =>
        Results.table(await stream("SELECT * FROM " + quote(name), signal), signal),
      ),
    execute: (sql, revision) =>
      session(async (signal) => {
        const result = await stream(sql, signal);
        return revision !== undefined &&
          result.returnType === ResultReturnType.QUERY_RESULT
          ? results.capture(revision, result, signal)
          : Relations.consume(result, signal);
      }),
    queryCatalog: (relation, request) =>
      settled(async (signal) => {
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
      }),
    previewSqlDraft: Preview.preview(instance),
    queryRelation: (relation, request) =>
      settled((signal) => results.query(relation, request, signal)),
    exportRelation: (relation, selection, destination) =>
      settled((signal) => results.export(relation, selection, destination, signal)),
    releaseRelation: (revision) => settled(() => results.release(revision)),
    bind: (name, sql) =>
      session(async (signal) => {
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
      }),
    materialize: (name, sql) =>
      session(async (signal) => {
        if (!tables.has(name)) {
          await discard(name, signal);
        }
        await stream(
          "CREATE OR REPLACE TEMP TABLE " + quote(name) + " AS " + sql,
          signal,
        );
        tables.add(name);
      }),
    discard: (name) => session((signal) => discard(name, signal)),
    transaction: session(inTransaction),
    interrupt: Effect.sync(() => execution.interrupt()),
    reset: settled(async () => {
      const next = await instance.connect();
      execution.closeSync();
      execution = next;
      tables.clear();
    }),
    // An interrupt stops the statement alone and the connection keeps its session.
    watchSession: () => Effect.void,
    validate: (sql) =>
      settled(async () => {
        try {
          await analysis.extractStatements(sql);

          return;
        } catch (error) {
          const result = await analysis.runAndReadAll(
            "SELECT json_serialize_sql(CAST(? AS VARCHAR))",
            [sql],
          );
          const issue = decodeIssue(text(result.getRowsJson()[0][0]));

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
      }),
    copy: (target) =>
      settled(async () => {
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
      }),
  };

  return driver;
});
