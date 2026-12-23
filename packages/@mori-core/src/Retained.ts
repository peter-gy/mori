/**
 * The rows a backend keeps in memory for the tables its executions show.
 *
 * Clients page and query a table long after its execution, so its rows stay until a
 * later execution of the same cell completed or the notebook released the run. A
 * notebook's tables together hold at most {@link limit} bytes, and one that would pass it
 * is shown without its rows, which {@link Tables.show} says below the output.
 *
 * @module
 */
import * as Relations from "@mori/protocol/Relations";
import type * as Rows from "@mori/relations";
import { unviewed } from "@mori/relations/Html";
import * as Query from "@mori/relations/Query";
import { Effect } from "effect";
import * as Backend from "./Backend.ts";
import type * as Protocol from "./Protocol.ts";

/** The bytes one notebook's tables may take, by {@link sizeOf}. */
export const limit = 256 * 1024 * 1024;

/** What a string takes beside its text. */
const cellBytes = 16;

/** About how many bytes of memory a table's rows take. */
export function sizeOf(rows: Rows.Snapshot): number {
  let size = 0;

  for (const table of [rows.data, rows.json ?? []]) {
    for (const row of table) {
      for (const cell of row) {
        size += cell === null ? 0 : cellBytes + cell.length;
      }
    }
  }

  return size;
}

/** An execution's output and the rows of the table it shows, if it shows one. */
export interface Shown {
  readonly executionId: Protocol.ExecutionId;
  readonly runId: Protocol.RunId;
  /** The execution's cell, or null for scratch code. */
  readonly cellId: Protocol.CellId | null;
  readonly media: Protocol.Media | null;
  readonly rows: Rows.Snapshot | undefined;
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
  readonly forget: Backend.Backend["forget"];
  readonly clear: () => void;
}

/** Makes the tables of one notebook, which hold at most `capacity` bytes. */
export function make(capacity: number = limit): Tables {
  const held = new Map<
    string,
    Pick<Shown, "runId" | "cellId"> & {
      readonly rows: Rows.Snapshot;
      readonly size: number;
    }
  >();

  return {
    show: ({ executionId, runId, cellId, media, rows }) => {
      if (rows === undefined) {
        return Backend.Event.OutputDisplayed({ executionId, media });
      }
      const size = sizeOf(rows);
      let used = size;

      for (const table of held.values()) {
        // The new output replaces the cell's earlier table, which leaves soon.
        used += cellId !== null && table.cellId === cellId ? 0 : table.size;
      }

      if (used > capacity) {
        return Backend.Event.OutputDisplayed({
          executionId,
          media: unviewed(
            media ?? { mimetype: "text/plain", data: `${rows.data.length} rows` },
            `The tables of this document would take more than ${capacity / 1024 / 1024} MiB`,
          ),
        });
      }
      held.set(executionId, { runId, cellId, rows, size });

      return Backend.Event.OutputDisplayed({
        executionId,
        media,
        relation: {
          revision: Relations.Revision.make(executionId),
          columns: rows.columns,
          rows: rows.data.length,
        },
      });
    },
    completed: (cellId, executionId) => {
      for (const [id, table] of held) {
        if (table.cellId === cellId && id !== executionId) {
          held.delete(id);
        }
      }
    },
    query: (executionId, revision, query) =>
      Effect.try({
        try: () => {
          const table = held.get(executionId);

          return table !== undefined && revision === executionId
            ? Query.query(table.rows, query)
            : null;
        },
        catch: (error) =>
          new Backend.BackendError({
            message: error instanceof Error ? error.message : String(error),
          }),
      }),
    forget: (runId) =>
      Effect.sync(() => {
        for (const [id, table] of held) {
          if (table.runId === runId) {
            held.delete(id);
          }
        }
      }),
    clear: () => held.clear(),
  };
}
