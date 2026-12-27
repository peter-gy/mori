/**
 * The tables a backend keeps for the outputs its executions show.
 *
 * Clients page and query a table long after its execution, so it stays until a later
 * execution of the same cell completed or the notebook released the run. Rows in memory
 * together take at most {@link limit} bytes, and a table that would pass it is shown
 * without its rows, which {@link Tables.show} says below the output. An engine that has a
 * better place for its tables, such as a database, hands over a {@link Kept} instead.
 *
 * @module
 */
import * as Relations from "@mori/protocol/Relations";
import * as Rows from "@mori/relations";
import { unviewed } from "@mori/relations/Html";
import * as Query from "@mori/relations/Query";
import { Effect } from "effect";
import * as Backend from "./Backend.ts";
import type * as Protocol from "./Protocol.ts";

/** The bytes one notebook's tables may take, by `Rows.sizeOf`. */
export const limit = 256 * 1024 * 1024;

/** A table that the engine keeps itself, as long as clients may read it. */
export interface Kept {
  readonly relation: Relations.Descriptor;
  readonly query: (
    query: Relations.Query,
  ) => Effect.Effect<Relations.Result, Backend.BackendError>;
  /** Lets go of the table once the reads in progress have ended. No other one begins. */
  readonly release: () => void;
}

/** The rows of a table, in memory or where the engine keeps them. */
export type Table = Rows.Snapshot | Kept;

/** An execution's output and the rows of the table it shows, if it shows one. */
export interface Shown {
  readonly executionId: Protocol.ExecutionId;
  readonly runId: Protocol.RunId;
  /** The execution's cell, or null for scratch code. */
  readonly cellId: Protocol.CellId | null;
  readonly media: Protocol.Media | null;
  readonly rows: Table | undefined;
}

/** One notebook's tables. */
export interface Tables {
  /** Keeps the rows of an execution's table and answers the report that displays it. */
  readonly show: (shown: Shown) => Extract<Backend.Event, { _tag: "OutputDisplayed" }>;
  /** Drops the rows of the cell's earlier executions, whose outputs a completion replaces. */
  readonly completed: (
    cellId: Protocol.CellId,
    executionId: Protocol.ExecutionId,
  ) => void;
  readonly query: NonNullable<Backend.Backend["queryRelation"]>;
  /** The table of an execution that the engine keeps at `revision`, or undefined. */
  readonly kept: (
    executionId: string,
    revision: string,
  ) => Relations.Descriptor | undefined;
  readonly forget: Backend.Backend["forget"];
  readonly clear: () => void;
}

/** Serves rows in memory, which no engine exports. */
const inMemory = (executionId: Protocol.ExecutionId, rows: Rows.Snapshot): Kept => ({
  relation: {
    revision: Relations.Revision.make(executionId),
    columns: rows.columns,
    rows: rows.rows,
    export: [],
  },
  query: (query: Relations.Query) =>
    Effect.try({
      try: () => Query.query(rows, query),
      catch: (error) =>
        new Backend.BackendError({
          message: error instanceof Error ? error.message : String(error),
        }),
    }),
  release: () => undefined,
});

/** Makes the tables of one notebook, which take at most `capacity` bytes of memory. */
export function make(capacity: number = limit): Tables {
  const held = new Map<
    string,
    Pick<Shown, "runId" | "cellId"> & {
      readonly table: Kept;
      /** Whether the engine keeps it, and not this module. */
      readonly own: boolean;
      /** The bytes of memory it takes. */
      readonly size: number;
    }
  >();
  const drop = (
    leaves: (entry: Pick<Shown, "runId" | "cellId">, executionId: string) => boolean,
  ) => {
    for (const [id, entry] of held) {
      if (leaves(entry, id)) {
        held.delete(id);
        entry.table.release();
      }
    }
  };
  /** The table an execution shows at `revision`, unless it left. */
  const find = (executionId: string, revision: string) => {
    const table = held.get(executionId)?.table;

    return table?.relation.revision === revision ? table : undefined;
  };

  return {
    show: ({ executionId, runId, cellId, media, rows }) => {
      if (rows === undefined) {
        return Backend.Event.OutputDisplayed({ executionId, media });
      }
      if ("release" in rows) {
        held.set(executionId, { runId, cellId, table: rows, own: true, size: 0 });

        return Backend.Event.OutputDisplayed({
          executionId,
          media,
          relation: rows.relation,
        });
      }
      const size = Rows.sizeOf(rows);
      let used = size;

      for (const table of held.values()) {
        // The new output replaces the cell's earlier table, which leaves soon.
        used += cellId !== null && table.cellId === cellId ? 0 : table.size;
      }

      if (used > capacity) {
        return Backend.Event.OutputDisplayed({
          executionId,
          media: unviewed(
            media ?? { mimetype: "text/plain", data: `${rows.rows} rows` },
            `The tables of this document would take more than ${capacity / 1024 / 1024} MiB`,
          ),
        });
      }
      const table = inMemory(executionId, rows);

      held.set(executionId, { runId, cellId, table, own: false, size });

      return Backend.Event.OutputDisplayed({
        executionId,
        media,
        relation: table.relation,
      });
    },
    completed: (cellId, executionId) =>
      drop((entry, id) => entry.cellId === cellId && id !== executionId),
    query: (executionId, revision, query) =>
      Effect.suspend(
        () => find(executionId, revision)?.query(query) ?? Effect.succeed(null),
      ),
    kept: (executionId, revision) =>
      held.get(executionId)?.own ? find(executionId, revision)?.relation : undefined,
    forget: (runId) => Effect.sync(() => drop((entry) => entry.runId === runId)),
    clear: () => drop(() => true),
  };
}
