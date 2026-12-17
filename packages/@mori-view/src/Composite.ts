/**
 * Cross-engine dependencies, recorded lineage, and the engine segments a composite host
 * reports for its runs.
 *
 * @module
 */
import type * as Snapshot from "./Snapshot.ts";

/** Whether two known stages hand a value across an engine boundary. */
export const crosses = (from: string | null, to: string | null): boolean =>
  from !== null && to !== null && from !== to;

/** Names a cell reads from a cell in another engine, by the current analysis. */
export interface PlannedTransfer {
  readonly producer: Snapshot.Cell;
  readonly names: ReadonlyArray<string>;
}

/** The transfers each consuming cell's reads from other engines will need. */
export function plannedTransfers(
  snapshot: Snapshot.Snapshot,
): ReadonlyMap<string, ReadonlyArray<PlannedTransfer>> {
  const byCell = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
  const incoming = new Map<string, Array<PlannedTransfer>>();

  for (const edge of snapshot.edges) {
    const producer = byCell.get(edge.from);
    const consumer = byCell.get(edge.to);

    if (producer && consumer && crosses(producer.engine, consumer.engine)) {
      const planned = { producer, names: edge.names };
      const group = incoming.get(consumer.id);

      if (group) {
        group.push(planned);
      } else {
        incoming.set(consumer.id, [planned]);
      }
    }
  }

  return incoming;
}

/** The segment that evaluated `execution`, when its host reported one. */
export function segmentOf(
  snapshot: Snapshot.Snapshot,
  execution: string,
): Snapshot.Segment | undefined {
  for (const run of snapshot.runs) {
    const found = run.segments.find((segment) =>
      segment.executions.includes(execution),
    );

    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

/** The transfer that delivered `read` to the segment that evaluated `execution`. */
export function transferOf(
  snapshot: Snapshot.Snapshot,
  execution: string,
  read: Snapshot.Read,
): Snapshot.Transfer | undefined {
  const revision = read.revision;

  return revision === null
    ? undefined
    : segmentOf(snapshot, execution)?.inputs.find(
        (input) =>
          input.name === read.name &&
          input.revision.execution === revision.execution &&
          input.revision.update === revision.update,
      );
}

/**
 * The values each cell's latest execution received from other engines, by cell.
 *
 * Each transfer is one its segment loaded for a name the execution read, so a segment
 * that bridged values for several cells credits each cell with its own.
 */
export function received(
  snapshot: Snapshot.Snapshot,
): ReadonlyMap<string, ReadonlyArray<Snapshot.Transfer>> {
  const byId = new Map(
    snapshot.executions.map((execution) => [execution.id, execution]),
  );
  const result = new Map<string, ReadonlyArray<Snapshot.Transfer>>();

  for (const cell of snapshot.cells) {
    const execution = cell.execution === null ? undefined : byId.get(cell.execution);
    const transfers = (execution?.reads ?? []).flatMap((read) => {
      const found =
        execution === undefined ? undefined : transferOf(snapshot, execution.id, read);

      return found === undefined ? [] : [found];
    });

    if (transfers.length > 0) {
      result.set(cell.id, transfers);
    }
  }

  return result;
}

/** A recorded read on the selected execution or on one of its producers. */
export interface LineageRead {
  readonly consumer: Snapshot.Execution;
  readonly read: Snapshot.Read;
  /** Undefined when the host did not supply the producer's execution record. */
  readonly producer: Snapshot.Execution | undefined;
  /** The bytes that carried the value across engines, when a segment reported them. */
  readonly transfer: Snapshot.Transfer | undefined;
  /** Zero for a direct read, increasing by one for each intervening execution. */
  readonly depth: number;
}

/** Walks recorded revisions breadth first, expanding each execution once. */
export function lineage(snapshot: Snapshot.Snapshot, id: string) {
  const byId = new Map(
    snapshot.executions.map((execution) => [execution.id, execution]),
  );
  const root = byId.get(id);
  const reads: Array<LineageRead> = [];

  if (root === undefined) {
    return { root, reads };
  }
  const queue = [{ consumer: root, depth: 0 }];
  const seen = new Set([id]);

  for (const { consumer, depth } of queue) {
    for (const read of consumer.reads ?? []) {
      const producer =
        read.revision === null ? undefined : byId.get(read.revision.execution);
      const transfer = transferOf(snapshot, consumer.id, read);

      reads.push({ consumer, read, producer, transfer, depth });
      if (producer && !seen.has(producer.id)) {
        seen.add(producer.id);
        queue.push({ consumer: producer, depth: depth + 1 });
      }
    }
  }

  return { root, reads };
}
