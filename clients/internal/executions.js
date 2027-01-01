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
export const publish = (executions, execution) => {
    const held = executions.get(execution.id);
    if (held !== undefined &&
        held.state.status !== "completed" &&
        execution.state.status === "completed" &&
        execution.cell_id !== null &&
        lastOf(executions, execution.cell_id) !== execution.id) {
        executions.delete(execution.id);
    }
    return executions.set(execution.id, execution);
};
/** The id of the last execution of a cell. */
function lastOf(executions, cellId) {
    let last;
    for (const { id, cell_id } of executions.values()) {
        if (cell_id === cellId) {
            last = id;
        }
    }
    return last;
}
