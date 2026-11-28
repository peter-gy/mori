/**
 * Cross-engine dependencies, recorded lineage, and engine groups in runs.
 *
 * @module
 */
import type * as Snapshot from "./Snapshot.ts";

/** Whether two known stages hand a value across an engine boundary. */
export const crosses = (from: string | null, to: string | null): boolean =>
  from !== null && to !== null && from !== to;

/** A dependency on another engine in the current analysis. */
export interface Handoff {
  readonly producer: Snapshot.Cell;
  readonly names: ReadonlyArray<string>;
}

/** The cross-engine analysis dependencies of each consuming cell. */
export function handoffs(
  snapshot: Snapshot.Snapshot,
): ReadonlyMap<string, ReadonlyArray<Handoff>> {
  const byCell = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
  const incoming = new Map<string, Array<Handoff>>();

  for (const edge of snapshot.edges) {
    const producer = byCell.get(edge.from);
    const consumer = byCell.get(edge.to);

    if (producer && consumer && crosses(producer.engine, consumer.engine)) {
      const handoff = { producer, names: edge.names };
      const group = incoming.get(consumer.id);

      if (group) {
        group.push(handoff);
      } else {
        incoming.set(consumer.id, [handoff]);
      }
    }
  }

  return incoming;
}

/** A recorded read on the selected execution or on one of its producers. */
export interface LineageRead {
  readonly consumer: Snapshot.Execution;
  readonly read: Snapshot.Read;
  /** Undefined when the host did not supply the producer's execution record. */
  readonly producer: Snapshot.Execution | undefined;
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

      reads.push({ consumer, read, producer, depth });
      if (producer && !seen.has(producer.id)) {
        seen.add(producer.id);
        queue.push({ consumer: producer, depth: depth + 1 });
      }
    }
  }

  return { root, reads };
}

/** A consecutive group of public executions whose source names the same engine. */
export interface EngineGroup {
  readonly engine: string | null;
  readonly executions: ReadonlyArray<Snapshot.Execution>;
}

/** Groups executions in the public scheduling order, keeping repeated engine visits distinct. */
export function engineGroups(
  executions: ReadonlyArray<Snapshot.Execution>,
): ReadonlyArray<EngineGroup> {
  const groups: Array<{
    engine: string | null;
    executions: Array<Snapshot.Execution>;
  }> = [];

  for (const execution of executions) {
    const current = groups.at(-1);

    if (current?.engine === execution.engine) {
      current.executions.push(execution);
    } else {
      groups.push({ engine: execution.engine, executions: [execution] });
    }
  }

  return groups;
}
