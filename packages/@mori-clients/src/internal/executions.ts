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
 *
 * `executions` changes in place, so a caller passes a map that is its own.
 */
export const publish = <E extends Execution>(
  executions: Map<string, E>,
  execution: E,
): Map<string, E> => {
  const held = executions.get(execution.id);

  if (
    held !== undefined &&
    held.state.status !== "completed" &&
    execution.state.status === "completed" &&
    execution.cell_id !== null &&
    lastOf(executions, execution.cell_id) !== execution.id
  ) {
    executions.delete(execution.id);
  }
  return executions.set(execution.id, execution);
};

/** The id of the last execution of a cell. */
function lastOf(executions: ReadonlyMap<string, Execution>, cellId: string) {
  let last: string | undefined;

  for (const { id, cell_id } of executions.values()) {
    if (cell_id === cellId) {
      last = id;
    }
  }

  return last;
}
