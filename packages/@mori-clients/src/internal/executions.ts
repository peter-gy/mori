/**
 * The executions of a notebook, in the order that tells which of a cell's is the latest.
 *
 * @module
 */
import type { Execution } from "../Freshness.ts";

/**
 * Takes an execution as its host publishes it.
 *
 * It keeps its place, except that one which completes goes behind its cell's others. A
 * host may keep a cell's last result while the next execution runs, and publish that
 * result again when the cell's code updates a value, so after a resume the old one can
 * have arrived behind the new one.
 */
export const publish = <E extends Execution>(
  executions: ReadonlyMap<string, E>,
  execution: E,
): ReadonlyMap<string, E> => {
  const next = new Map(executions);
  const held = executions.get(execution.id);
  const last = [...executions.values()].findLast(
    ({ cell_id }) => cell_id === execution.cell_id,
  );
  if (
    held !== undefined &&
    held.state.status !== "completed" &&
    execution.state.status === "completed" &&
    execution.cell_id !== null &&
    last?.id !== execution.id
  ) {
    next.delete(execution.id);
  }
  return next.set(execution.id, execution);
};
