/** Opens a DuckDB catalog and scoped native execution connections. @module */
import * as Fs from "node:fs/promises";
import {
  DuckDBInstance,
  ResultReturnType,
  StatementType,
  listValue,
} from "@duckdb/node-api";
import type { DuckDBConnection, DuckDBResult } from "@duckdb/node-api";
import { Effect, Predicate, Schema } from "effect";
import * as Memo from "@mori/core/Memo";
import type { Query } from "@mori/protocol/Relations";
import * as Calls from "./DuckDbCalls.ts";
import * as Results from "./DuckDbResults.ts";
import type { CatalogRelation, Column, Result } from "./Render.ts";
import {
  analyzeCell,
  sessionSetting,
  splitStatements,
  transactionControl,
} from "./SqlAnalysis.ts";
import type { Statement } from "./SqlAnalysis.ts";
import { keyword, qualified, quote } from "@mori/sql-language/Lexer";
import { attachmentPath } from "./internal/attachment.ts";
import type { Attachment } from "./internal/attachment.ts";
import { attempt } from "./internal/driver.ts";
import type { Driver, Issue, SessionEvent } from "./internal/driver.ts";
import type * as RelationFiles from "./internal/relationFiles.ts";
import * as Relations from "./internal/duckdbRelations.ts";
import type { Settled } from "./internal/transaction.ts";
import * as Preview from "./internal/duckdbPreview.ts";
import { queryCatalog } from "./internal/relationQuery.ts";

function text(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error("Expected DuckDB catalog text");
  }

  return value;
}

/** A statement's parse, once somebody asked for it. */
interface Checked {
  found?: Promise<Issue | undefined>;
}

/** Whether a query pages rows as they lie, which takes DuckDB no pass over them all. */
const isFirstLook = (query: Query) =>
  query.kind === "page" &&
  !query.sort?.length &&
  !query.filters?.length &&
  !query.search;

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

/** The tables and views of `databases`, or of those only the ones with a name in `wanted`. */
function definitions(
  connection: DuckDBConnection,
  databases: string,
  wanted?: ReadonlyArray<string>,
) {
  const named = (column: string) =>
    wanted === undefined
      ? ""
      : ` AND lower(${column}) IN (SELECT lower(unnest(CAST($1 AS VARCHAR[]))))`;

  return connection.runAndReadAll(
    `SELECT database_name, schema_name, table_name AS name, 'table' AS kind, sql FROM duckdb_tables() WHERE NOT internal AND ${databases}${named("table_name")} UNION ALL SELECT database_name,schema_name,view_name,'view',sql FROM duckdb_views() WHERE NOT internal AND ${databases}${named("view_name")} ORDER BY kind,schema_name,name`,
    wanted && [listValue(wanted)],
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
    database: text((await rows("SELECT current_database() AS name"))[0].name),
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
  const results = yield* Results.open(retain);
  const calls = Calls.make();
  const { settled } = calls;
  /** The connections that stay open between calls. */
  const connections = new Set<DuckDBConnection>();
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
    (opened) =>
      calls.close(() => {
        for (const connection of connections) {
          connection.closeSync();
        }
        opened.closeSync();
      }),
  );
  const connect = async () => {
    const connection = await instance.connect();
    connections.add(connection);

    return connection;
  };

  const analysis = yield* settled(connect);
  // Every session starts in UTC, whatever the server's zone. A cell may set another.
  yield* settled(() => analysis.run("SET GLOBAL TimeZone = 'UTC'"));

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

  let execution = yield* settled(connect);
  const meta = yield* settled(() => inspect(analysis));

  const stream = async (sql: string, signal: AbortSignal, starts?: () => void) => {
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
      starts?.();
      return await prepared.startStream().getResult();
    } finally {
      prepared.destroySync();
    }
  };

  /** What the engine answers about the session's transaction. */
  const transactionState = async (): Promise<"none" | "open" | "aborted"> => {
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

      return ids[0] === ids[1] ? "open" : "none";
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/^INTERRUPT/i.test(message)) {
        // The caller of the statement before went away.
        return transactionState();
      }
      if (/transaction is aborted/i.test(message)) {
        return "aborted";
      }
      throw error;
    }
  };

  let listener: ((event: SessionEvent) => void) | undefined;
  let state: "none" | "open" | "aborted" = "none";

  /**
   * Whether the session runs a ROLLBACK or reads its own state, which no interrupt may
   * stop. A transaction that stays open would take in the next cell.
   */
  let settling = false;

  /** What each prepared statement changes once it is executed. */
  const prepared = new Map<string, ReadonlyArray<string>>();

  /** The relations a statement changes when it succeeds, by the names it spells. */
  const changesOf = ({ sql, tokens }: Statement): ReadonlyArray<string> => {
    const [first, second] = tokens;
    const name = second?.value.toLowerCase() ?? "";
    const { writes, creates } = analyzeCell(sql, "duckdb");
    const changes = [...writes, ...creates];

    switch (keyword(first)) {
      case "PREPARE":
        prepared.set(name, writes);
        return creates;
      case "EXECUTE":
        return prepared.get(name) ?? [];
      case "EXPLAIN":
        return tokens.slice(1, 8).some((token) => keyword(token) === "ANALYZE")
          ? changes
          : [];
      default:
        return changes;
    }
  };

  /** Asks for the transaction's state, which no interrupt may stop. */
  const refresh = async () => {
    settling = true;
    try {
      state = await transactionState();
    } finally {
      settling = false;
    }
  };

  const tell = (told: Partial<Settled>) =>
    listener?.({
      kind: "settled",
      control: null,
      outcome: "succeeded",
      wrote: [],
      ...told,
      state,
    });

  /** Fails with `work`, once the listener knows whether that aborted the transaction. */
  const guarded = async <A>(work: () => Promise<A>) => {
    try {
      return await work();
    } catch (error) {
      if (state === "open") {
        await refresh();
        if (state !== "open") {
          tell({ outcome: "failed" });
        }
      }
      throw error;
    }
  };

  /** Runs session work, whose statement an interrupted caller stops. */
  const session = <A>(work: (signal: AbortSignal) => Promise<A>) =>
    settled((signal) =>
      guarded(() => Relations.interruptible(execution, signal, () => work(signal))),
    );

  let guests = 0;
  /**
   * Runs a read that someone beside the running cell asked for. An interrupt would abort
   * an open transaction, so a read that is abandoned inside one ends between two chunks.
   */
  const reading = <A>(work: (signal: AbortSignal) => Promise<A>) =>
    Effect.suspend(() => {
      if (state === "none") {
        return session(work);
      }
      return settled(async (signal) => {
        guests += 1;
        try {
          return await guarded(() => work(signal));
        } finally {
          guests -= 1;
        }
      });
    });

  /**
   * Runs one statement and tells the listener what it left. DuckDB undoes a statement
   * that fails, and such a failure aborts an open transaction. One that was interrupted
   * may have committed before the interrupt reached it.
   */
  const statement = async (
    sql: string,
    signal: AbortSignal,
    read: (result: DuckDBResult) => Promise<Result>,
  ) => {
    const [parsed] = splitStatements(sql, "duckdb");
    const control = parsed ? transactionControl(parsed) : null;
    const changes = parsed ? changesOf(parsed) : [];
    let outcome: Settled["outcome"] = "failed";
    let started = false;
    let none = false;
    try {
      if (control?.kind === "commit" && state !== "none") {
        await refresh();
      }
      const aborted = state === "aborted";
      settling = control?.kind === "rollback";
      const result = await stream(sql, signal, () => {
        started = true;
      });
      const value = await read(result);
      // DuckDB answers a COMMIT of an aborted transaction as a success.
      if (control?.kind === "commit" && aborted) {
        throw new Error(
          "An earlier error aborted the transaction, so COMMIT rolled back its changes.",
        );
      }
      outcome = "succeeded";
      none =
        result.returnType === ResultReturnType.CHANGED_ROWS &&
        value.rows[0]?.[0] === "0";
      return value;
    } catch (error) {
      const interrupted = error instanceof Error && /^INTERRUPT/i.test(error.message);
      if (started && (interrupted || signal.aborted)) {
        outcome = "unknown";
      }
      throw error;
    } finally {
      settling = false;
      if (control !== null || (outcome !== "succeeded" && state !== "none")) {
        await refresh();
      }
      tell({
        control,
        outcome,
        wrote: outcome === "failed" || none ? [] : changes,
        setting:
          parsed && outcome !== "failed" ? sessionSetting(parsed, "duckdb") : null,
      });
    }
  };

  const bound = (name: string) => tell({ wrote: [qualified(["temp", name])] });

  /** The names `materialize` stored as tables, where a rollback can put a view back. */
  const materialized = new Set<string>();
  const holdsTable = async (name: string) => {
    if (!materialized.has(name)) {
      return false;
    }
    const found = await execution.runAndReadAll(
      "SELECT 1 FROM duckdb_tables() WHERE database_name = 'temp' AND lower(table_name) = lower(?)",
      [name],
    );
    return found.currentRowCount > 0;
  };
  const discard = async (name: string, signal: AbortSignal) => {
    const kind = (await holdsTable(name)) ? "TABLE" : "VIEW";
    await stream("DROP " + kind + " IF EXISTS temp.main." + quote(name), signal);
  };
  /** The issue DuckDB's parser finds in a statement, which no catalog and no setting changes. */
  const issueOf = async (sql: string): Promise<Issue | undefined> => {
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
              offset: Array.from(sql).slice(0, Number(issue.position)).join("").length,
            };

      return {
        kind: "syntax",
        message: issue.error_message ?? String(error),
        ...offset,
      };
    }
  };
  const issues = Memo.byText((): Checked => ({}));
  const validate = (sql: string) => {
    const known = issues(sql);
    known.found ??= issueOf(sql).catch((error: unknown) => {
      // The next analysis asks again after a parser that could not answer.
      delete known.found;
      throw error;
    });

    return known.found;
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
    inspectTemporary: reading(() => inspectRelations(execution, [], true)),
    selectionSources: (wanted) =>
      reading(async () =>
        (await definitions(execution, databaseFilter(names, true), wanted))
          .getRowObjectsJson()
          .map((object) => ({
            reference: [object.database_name, object.schema_name, object.name].map(
              text,
            ),
            kind: object.kind === "view" ? "view" : "table",
            sql: text(object.sql),
          })),
      ),
    // DuckDB records each overload's stability. A name replays when every overload is
    // built in, none is volatile, and one is consistent. Names whose overloads only
    // hold within a query, such as now() and current_date, read the clock. A user's
    // macro can shadow a built-in name, so the catalog is read on each check.
    stableFunctions: (names) =>
      reading(async () => {
        const result = await execution.runAndReadAll(
          "SELECT function_name FROM duckdb_functions() WHERE lower(function_name) IN (SELECT unnest(CAST(? AS VARCHAR[]))) GROUP BY function_name HAVING bool_and(internal AND stability IS NOT NULL AND stability <> 'VOLATILE') AND bool_or(stability = 'CONSISTENT')",
          [listValue(names)],
        );
        return result
          .getRowObjectsJson()
          .map((row) => text(row.function_name).toLowerCase());
      }),
    readTable: (name) =>
      reading(async (signal) =>
        Results.table(await stream("SELECT * FROM " + quote(name), signal), signal),
      ),
    execute: (sql, revision) =>
      session((signal) =>
        statement(sql, signal, (result) =>
          revision !== undefined && result.returnType === ResultReturnType.QUERY_RESULT
            ? results.capture(revision, result, signal)
            : Relations.consume(result, signal),
        ),
      ),
    queryCatalog: (relation, request) =>
      relation.schema === "temp" && relation.database === undefined
        ? reading((signal) =>
            queryCatalog(
              "duckdb",
              relation,
              request,
              Relations.reader(execution, signal),
            ),
          )
        : settled(async (signal) => {
            const db = await instance.connect();
            try {
              await db.run("BEGIN TRANSACTION");
              return await Relations.withRead(db, signal, (read) =>
                queryCatalog("duckdb", relation, request, read),
              );
            } finally {
              db.closeSync();
            }
          }),
    guests: {
      refuses: (relation, query) =>
        state === "none" || (relation.kind === "table" && isFirstLook(query))
          ? undefined
          : "A transaction is open, and stopping a long read would roll it back. Until it ends, this pane shows the rows of temporary tables, without sorting, searching, filtering, or profiles. Run COMMIT or ROLLBACK to end it.",
      reading: () => guests > 0,
    },
    previewSqlDraft: Preview.preview(instance, settled),
    queryRelation: (relation, request) =>
      settled((signal) => results.query(relation, request, signal)),
    exportRelation: (relation, selection, destination) =>
      settled((signal) => results.export(relation, selection, destination, signal)),
    releaseRelation: (revision) => settled(() => results.release(revision)),
    bind: (name, sql) =>
      session(async (signal) => {
        if (await holdsTable(name)) {
          await discard(name, signal);
        }
        const query = /^(?:DESCRIBE|SUMMARIZE|SHOW)\b/i.test(sql)
          ? "SELECT * FROM (" + sql + ")"
          : sql;

        await stream(
          "CREATE OR REPLACE TEMP VIEW " + quote(name) + " AS " + query,
          signal,
        );
        bound(name);
      }),
    materialize: (name, sql) =>
      session(async (signal) => {
        if (!(await holdsTable(name))) {
          await discard(name, signal);
        }
        materialized.add(name);
        await stream(
          "CREATE OR REPLACE TEMP TABLE " + quote(name) + " AS " + sql,
          signal,
        );
        bound(name);
      }),
    discard: (name) => session((signal) => discard(name, signal)),
    interrupt: Effect.sync(() => {
      if (!settling && !calls.closing()) {
        execution.interrupt();
      }
    }),
    reset: settled(async () => {
      const next = await connect();
      connections.delete(execution);
      execution.closeSync();
      execution = next;
      state = "none";
      materialized.clear();
      prepared.clear();
    }),
    // An interrupt stops the statement alone, so the connection never loses a session.
    watchSession: (listen) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          listener = listen;
        }),
        () =>
          Effect.sync(() => {
            listener = undefined;
          }),
      ),
    validate: (sql) => settled(() => validate(sql)),
    copy: (target) =>
      settled(async () => {
        if (path === ":memory:") {
          throw new Error("Fork a file-backed DuckDB database.");
        }

        // An open transaction refuses the checkpoint and is aborted by it. The write-ahead
        // log holds what was committed.
        if (readWrite && state === "none") {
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
