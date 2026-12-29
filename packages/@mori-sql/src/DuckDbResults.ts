/**
 * DuckDB query results as the relations and Arrow tables a host serves.
 *
 * {@link open} keeps a session's results in a private disk-backed database, the way SQL
 * cells retain theirs, so a host that evaluates another language over DuckDB
 * serves pages, sorts, filters, profiles, and Parquet exports with the same rules.
 * {@link table} reads a result into an Arrow IPC stream for `mori.value.read` and
 * the composite spool.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { DuckDbResults } from "@mori/sql";
 *
 * const program = Effect.gen(function* () {
 *   const results = yield* DuckDbResults.open();
 *   const reader = yield* Effect.promise(() => connection.stream("SELECT 42 AS answer"));
 *   const held = yield* Effect.promise(() =>
 *     results.capture(executionId, reader, new AbortController().signal),
 *   );
 *   // held.relation describes the table for Backend.Event.OutputDisplayed.
 * });
 * ```
 *
 * @module
 */
import * as Arrow from "apache-arrow";
import { DuckDBTypeId } from "@duckdb/node-api";
import type { DuckDBResult, DuckDBType, DuckDBValue } from "@duckdb/node-api";
import * as Table from "@mori/core/Table";
import type * as Value from "@mori/core/Value";
import type * as Relations from "@mori/protocol/Relations";
import { Effect, Predicate } from "effect";
import * as Calls from "./DuckDbCalls.ts";
import type { Result } from "./Render.ts";
import * as Retained from "./internal/duckdbRelations.ts";
import * as Parquet from "./internal/parquet.ts";
import * as RelationFiles from "./internal/relationFiles.ts";

/** The retained results of one session, each under its revision. */
export interface Store {
  /**
   * Copies the leading rows of `result` under `revision` and answers its preview and
   * relation. A result that passes the store's bounds carries `truncated`. A failed
   * capture keeps nothing. When the store cannot open its files, the preview comes without
   * a relation, since the statement has run and its answer is worth more than its pages.
   */
  readonly capture: (
    revision: string,
    result: DuckDBResult,
    signal: AbortSignal,
  ) => Promise<Result>;
  /** Reads a page or a column profile of a retained result. */
  readonly query: (
    relation: Relations.Descriptor,
    request: Relations.Query,
    signal: AbortSignal,
  ) => Promise<Relations.Result>;
  /** Writes the selected rows of a retained result as a Parquet file at `destination`. */
  readonly export: (
    relation: Relations.Descriptor,
    selection: Relations.ExportSelection,
    destination: string,
    signal: AbortSignal,
  ) => Promise<void>;
  /**
   * Deletes a retained result once the reads and exports in progress let go of it. The
   * caller starts no other read of it.
   */
  readonly release: (revision: string) => Promise<void>;
}

/**
 * Opens a store whose files live in a temporary directory until the scope closes. By
 * default a result keeps its first 1,000,000 rows and stops growing past about 256 MiB.
 */
export const open = Effect.fnUntraced(function* (
  retain: RelationFiles.Retention = RelationFiles.retention,
) {
  const files = yield* RelationFiles.open();
  const calls = Calls.make();
  let opened: Promise<Retained.Store> | undefined;
  let held: Retained.Store | undefined;
  /** Opens the database once a first result needs it, and again after it could not open. */
  const database = () => {
    opened ??= Retained.openStore(files).then(
      (store) => (held = store),
      (error: unknown) => {
        opened = undefined;
        throw error;
      },
    );

    return opened;
  };

  yield* Effect.addFinalizer(() => calls.close(() => held?.close()));
  const reads = new Map<string, Set<Promise<unknown>>>();
  const reading = async <A>(revision: string, work: Promise<A>) => {
    const open = reads.get(revision) ?? new Set();
    reads.set(revision, open.add(work));
    try {
      return await work;
    } finally {
      open.delete(work);
      if (open.size === 0) {
        reads.delete(revision);
      }
    }
  };
  const store: Store = {
    capture: (revision, result, signal) =>
      calls.run(async (stop) => {
        const store = await database().catch(() => undefined);
        if (store === undefined) {
          return Retained.consume(result, stop);
        }
        try {
          return await Retained.capture(store, revision, result, stop, retain);
        } catch (error) {
          await Retained.drop(store, revision);
          throw error;
        }
      }, signal),
    query: (relation, request, signal) =>
      calls.run(
        (stop) =>
          reading(
            relation.revision,
            database().then((store) => Retained.read(store, relation, request, stop)),
          ),
        signal,
      ),
    export: (relation, selection, destination, signal) =>
      calls.run(
        (stop) =>
          reading(
            relation.revision,
            database().then((store) =>
              Parquet.exportDuckDb(store, relation, selection, destination, stop),
            ),
          ),
        signal,
      ),
    async release(revision) {
      // The results go with the files, so a release that comes later has nothing to do.
      if (calls.closing()) {
        return;
      }
      await calls.run(async () => {
        await Promise.allSettled(reads.get(revision) ?? []);
        if (opened !== undefined) {
          await Retained.drop(await opened, revision);
        }
      });
    },
  };

  return store;
});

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

function arrowValue(value: DuckDBValue, type: DuckDBType): ArrowField {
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
    return value.items.map((item) => arrowValue(item, type.valueType));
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
        arrowValue(entries[name], type.entryTypes[i]),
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

/**
 * Reads every row of `result` into an Arrow IPC stream.
 *
 * Integers through 64 bits, floating-point, decimal, boolean, text, enum, date,
 * microsecond timestamp, and binary columns keep their types, and lists, arrays, and
 * structs of them nest. Any other type fails with the cast that would carry it as
 * text.
 */
export async function table(
  result: DuckDBResult,
  signal?: AbortSignal,
): Promise<Value.Capture> {
  const columns = result
    .columnNames()
    .map((label, i) => ({ name: label, type: result.columnType(i) }));
  const builder = new Table.Builder(
    columns.map(({ name, type }) => ({ name, type: arrowType(type) })),
  );
  for await (const chunk of result) {
    signal?.throwIfAborted();
    for (let i = 0; i < chunk.rowCount; i++) {
      builder.append(
        chunk
          .getRowValues(i)
          .map((value, index) => arrowValue(value, columns[index].type)),
      );
    }
  }
  return builder.finish();
}
