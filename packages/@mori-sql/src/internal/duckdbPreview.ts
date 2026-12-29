/** Evaluates one editor draft in a read-only DuckDB transaction. @module */
import { StatementType } from "@duckdb/node-api";
import type { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Option, Schema, Semaphore } from "effect";
import type { Calls } from "../DuckDbCalls.ts";
import * as Render from "../Render.ts";
import { interpolate, parseSqlCell } from "../SqlCell.ts";
import type { Literal } from "../SqlCell.ts";
import * as Relations from "./duckdbRelations.ts";
import type { Driver } from "./driver.ts";

const Classification = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Boolean,
    statements: Schema.optional(Schema.Array(Schema.Unknown)),
    error_type: Schema.optional(Schema.String),
    error_message: Schema.optional(Schema.String),
  }),
);

const oneQuery = "Live preview requires a single read-only DuckDB query.";
const timeout = "Live preview reached its two-second time limit.";

/** The draft's SQL with each `{name}` spelled as the parameter's literal. */
function resolve(code: string, parameters: ReadonlyMap<string, Literal>) {
  const draft = parseSqlCell(code);
  if (draft.kind !== "sql") {
    throw new Error(oneQuery);
  }
  const missing = draft.placeholders
    .map((field) => field.name)
    .filter((name) => !parameters.has(name));
  if (missing.length > 0) {
    const names = [...new Set(missing)].map((name) => `{${name}}`).join(", ");
    throw new Error(
      `Live preview reads ${names} from the document's parameter cells, and no cell assigns ${missing.length === 1 ? "it" : "them"} a literal. Add a parameter cell, or write the value into the draft.`,
    );
  }
  return interpolate(draft, (name) => ` ${parameters.get(name)?.sql ?? "NULL"} `);
}

/** Reads the draft's first rows when it is one read-only query. */
async function run(db: DuckDBConnection, text: string, stop: AbortSignal) {
  const start = performance.now();
  await db.run("BEGIN TRANSACTION READ ONLY");
  stop.throwIfAborted();

  // DuckDB's parser serializes SELECT syntax without binding or running the draft.
  const parsed = await db.runAndReadAll(
    "SELECT system.main.json_serialize_sql(CAST(? AS VARCHAR))",
    [text],
  );
  const query = Schema.decodeUnknownSync(Classification)(parsed.getRowsJson()[0][0]);
  if (query.error || query.statements?.length !== 1) {
    throw new Error(
      query.error_type === "parser" ? (query.error_message ?? oneQuery) : oneQuery,
    );
  }
  stop.throwIfAborted();

  const statement = await db.prepare(text);
  try {
    if (statement.statementType !== StatementType.SELECT) {
      throw new Error(oneQuery);
    }
    stop.throwIfAborted();
    const result = await statement.startStream().getResult();
    if (result.columnCount > 32) {
      throw new Error("Live preview displays up to 32 columns. Select fewer columns.");
    }
    const rows = await Relations.consume(result, stop);
    return Render.resultTable(rows, performance.now() - start);
  } finally {
    statement.destroySync();
  }
}

async function evaluate(
  instance: DuckDBInstance,
  code: string,
  parameters: ReadonlyMap<string, Literal>,
  signal: AbortSignal,
) {
  const text = resolve(code, parameters);
  const deadline = AbortSignal.timeout(2000);
  const stop = AbortSignal.any([signal, deadline]);
  stop.throwIfAborted();

  const db = await instance.connect();
  try {
    return await Relations.interruptible(db, stop, () => run(db, text, stop));
  } catch (error) {
    throw deadline.aborted ? new Error(timeout, { cause: error }) : error;
  } finally {
    db.closeSync();
  }
}

/** Allows one preview per database and waits for native cleanup on interruption. */
export function preview(
  instance: DuckDBInstance,
  settled: Calls["settled"],
): NonNullable<Driver["previewSqlDraft"]> {
  const slot = Semaphore.makeUnsafe(1);
  return (code, parameters) =>
    settled((signal) => evaluate(instance, code, parameters, signal)).pipe(
      Effect.mapError(
        ({ message }) =>
          new Protocol.Problems.InvalidRequestProblem({ detail: message }),
      ),
      slot.withPermitsIfAvailable(1),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new Protocol.Problems.ConflictProblem({
                detail: "A live SQL preview is already running for this document.",
              }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );
}
