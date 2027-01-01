const reasons = ["replaced", "updated", "edited"];
/**
 * Indexes each cell’s current execution and the completed result the host retains.
 *
 * A host may keep the preceding result while its replacement is queued or running.
 * The unfinished execution takes precedence regardless of snapshot order. A
 * superseded attempt never replaces the cell’s result.
 */
export function cellExecutions(executions) {
    const current = new Map();
    const completed = new Map();
    for (const execution of executions.values()) {
        const id = execution.cell_id;
        if (id === null) {
            continue;
        }
        if (execution.state.status === "completed") {
            const outcome = execution.state.outcome;
            if (outcome.kind === "skipped" && outcome.reason === "superseded") {
                continue;
            }
            completed.set(id, execution);
            const active = current.get(id);
            if (active && active.state.status !== "completed") {
                continue;
            }
        }
        current.set(id, execution);
    }
    return { current, completed };
}
/**
 * Computes the freshness of every cell.
 *
 * Cells without an execution are `unexecuted`. Scratch executions are not compared.
 * An execution's own reason is the first of `replaced`, `updated`, and `edited` that
 * applies to it. An execution with no reason of its own takes the reason of an
 * outdated binder of a value it read, preferring the earliest reason in that order and
 * then the shortest chain, so executions in a dependency cycle get the same verdict
 * whichever cell is judged first.
 */
export function compute(inputs) {
    const { cells, executions, variables } = inputs;
    const byName = new Map();
    for (const variable of variables.values()) {
        const named = byName.get(variable.name);
        if (named) {
            named.push(variable);
        }
        else {
            byName.set(variable.name, [variable]);
        }
    }
    // Each execution's own reason, and the binders whose results it read.
    const direct = new Map();
    const edges = new Map();
    const readers = new Map();
    for (const execution of executions.values()) {
        const found = new Map();
        const upstream = [];
        const cell = execution.cell_id === null ? undefined : cells.get(execution.cell_id);
        const note = (verdict) => {
            if (!found.has(verdict.reason)) {
                found.set(verdict.reason, verdict);
            }
        };
        if (cell === undefined) {
            note({ reason: "edited", detail: "Its cell was deleted" });
        }
        else if (cell.code_fingerprint !== execution.code_fingerprint) {
            note({ reason: "edited", detail: `${cellLabel(cell)} changed since it ran` });
        }
        if (execution.state.status === "completed") {
            for (const [name, revision] of Object.entries(execution.state.depends_on)) {
                const named = byName.get(name) ?? [];
                if (revision === null) {
                    if (named.some((bound) => boundSince(executions.get(bound.execution_id), execution))) {
                        note({ reason: "replaced", detail: `${name} is now bound` });
                    }
                    continue;
                }
                const variable = named.find((candidate) => candidate.revision.execution_id === revision.execution_id);
                if (variable === undefined) {
                    note({
                        reason: "replaced",
                        detail: `${name} was bound again by another execution`,
                    });
                    continue;
                }
                if (variable.revision.update > revision.update) {
                    note({
                        reason: "updated",
                        detail: `${name} was updated (revision ${revision.update} → ${variable.revision.update})`,
                    });
                    continue;
                }
                const binder = executions.get(variable.execution_id);
                if (binder !== undefined && binder.id !== execution.id) {
                    upstream.push({ name, binder });
                    const dependents = readers.get(binder.id);
                    if (dependents) {
                        dependents.push(execution.id);
                    }
                    else {
                        readers.set(binder.id, [execution.id]);
                    }
                }
            }
        }
        direct.set(execution.id, reasons.map((reason) => found.get(reason)).find(Boolean) ?? null);
        edges.set(execution.id, upstream);
    }
    // A breadth-first search per reason settles each execution's own reason first, then
    // carries a binder's reason to readers that have none of their own, the earliest
    // reason first and the shortest explanation within it. Ties follow `depends_on` order.
    const verdicts = new Map();
    const distance = new Map();
    for (const reason of reasons) {
        const queue = [];
        for (const [id, own] of direct) {
            if (own?.reason === reason && !verdicts.has(id)) {
                verdicts.set(id, own);
                distance.set(id, 0);
                queue.push(id);
            }
        }
        for (const id of queue) {
            const steps = distance.get(id) ?? 0;
            for (const reader of readers.get(id) ?? []) {
                if (distance.has(reader) || (direct.get(reader) ?? null) !== null) {
                    continue;
                }
                distance.set(reader, steps + 1);
                queue.push(reader);
            }
            if (steps === 0) {
                continue;
            }
            for (const { binder, name } of edges.get(id) ?? []) {
                const upstream = verdicts.get(binder.id);
                if (upstream?.reason === reason && distance.get(binder.id) === steps - 1) {
                    const source = binder.cell_id === null ? "an execution" : nameOf(cells, binder.cell_id);
                    verdicts.set(id, {
                        reason,
                        detail: `${name} comes from ${source}, which is outdated: ${upstream.detail}`,
                    });
                    break;
                }
            }
        }
    }
    const { current: latest } = cellExecutions(executions);
    const result = new Map();
    for (const cell of cells.values()) {
        const execution = latest.get(cell.id);
        if (execution === undefined) {
            result.set(cell.id, { status: "unexecuted" });
            continue;
        }
        const { state } = execution;
        if (state.status !== "completed") {
            result.set(cell.id, { status: state.status, executionId: execution.id });
            continue;
        }
        const verdict = verdicts.get(execution.id);
        result.set(cell.id, verdict === undefined
            ? {
                status: "current",
                executionId: execution.id,
                outcome: state.outcome.kind,
            }
            : {
                status: "outdated",
                ...verdict,
                executionId: execution.id,
                outcome: state.outcome.kind,
            });
    }
    return result;
}
/**
 * Whether `binder` bound a name after `reader` recorded it as unbound.
 *
 * The runtime records a name that only an earlier runtime's result binds as unbound, so
 * such a binding leaves the reader current. A binding counts when its execution ran in
 * the reader's runtime, or started or completed after the reader completed, even if its
 * runtime has since ended.
 */
function boundSince(binder, reader) {
    if (binder === undefined) {
        return false;
    }
    if (binder.runtime_id === reader.runtime_id) {
        return true;
    }
    const boundAt = binder.state.status === "completed"
        ? (binder.state.completed_at ?? binder.state.started_at)
        : binder.state.status === "running"
            ? binder.state.started_at
            : undefined;
    const readAt = reader.state.status === "completed" ? reader.state.completed_at : undefined;
    return (typeof boundAt === "string" &&
        typeof readAt === "string" &&
        Date.parse(boundAt) > Date.parse(readAt));
}
/**
 * Where the values of each cell's completed result live, by cell id.
 *
 * A cell is listed when its latest execution has completed. Its result is `live` when
 * that execution ran in the notebook's runtime and the runtime has not ended, as the
 * protocol defines a live result. Otherwise it is `ended` while the notebook has a
 * runtime, and `restored` while it has none, as when a host opens a notebook with the
 * results a session cache kept.
 */
export function residency(inputs) {
    const { runtime } = inputs;
    const live = runtime !== null && runtime.state.status !== "ended" ? runtime.id : null;
    const { current } = cellExecutions(inputs.executions);
    const result = new Map();
    for (const cell of inputs.cells.values()) {
        const execution = current.get(cell.id);
        if (execution?.state.status !== "completed") {
            continue;
        }
        result.set(cell.id, live !== null && execution.runtime_id === live
            ? "live"
            : runtime === null
                ? "restored"
                : "ended");
    }
    return result;
}
function cellLabel(cell) {
    return cell.name === "_" ? `Cell ${cell.id}` : `Cell ${cell.name}`;
}
function nameOf(cells, cellId) {
    const cell = cells.get(cellId);
    return cell === undefined ? `cell ${cellId}` : cellLabel(cell).toLowerCase();
}
/** Whether the latest execution was cancelled and nothing it read changed since. */
export function isCancelled(freshness) {
    return freshness.status === "current" && freshness.outcome === "cancelled";
}
/**
 * Whether a cell's own result says that it needs to run: it never ran, its run was
 * cancelled, its result is outdated, or the live runtime does not hold its values.
 *
 * `@mori/clients/Stale` answers it for a whole notebook, where a cell that was kept from
 * running needs a run as well once nothing stands in its way.
 */
export function needsRun(freshness, residency) {
    return (freshness.status === "unexecuted" ||
        freshness.status === "outdated" ||
        isCancelled(freshness) ||
        (freshness.status === "current" && residency !== undefined && residency !== "live"));
}
/** Whether the latest execution completed with a failure. */
export function isFailed(freshness) {
    return ((freshness.status === "current" || freshness.status === "outdated") &&
        freshness.outcome === "failed");
}
