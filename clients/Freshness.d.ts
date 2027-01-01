/**
 * Decides whether each cell's result is current, by the host protocol's rules for
 * variables and result freshness, and whether the notebook's live runtime holds it.
 *
 * A completed cell execution is current while its code fingerprint matches its cell,
 * every variable it read still holds the revision it recorded in `depends_on`, every
 * name it recorded as unbound is still unbound, and the executions that bound those
 * variables are current themselves. A name bound only by a result from an earlier
 * runtime counts as unbound, as the runtime recorded it, until its runtime or a later
 * execution binds it again. Otherwise it is outdated. Its reason is the first
 * of `replaced`, `updated`, and `edited` that applies to the execution itself, and
 * failing those, the reason of an outdated execution that bound a value it read.
 *
 * Freshness says nothing about the runtime. A notebook keeps its results across a
 * runtime restart, and a dependency-free result whose fingerprint matches stays current
 * after its runtime ends. {@link residency} answers the other question a client asks
 * before it runs anything: whether the live runtime holds the values a result bound.
 * The protocol calls such a result live. A cell needs a run when its result is
 * outdated or not live, which {@link needsRun} combines.
 *
 * Current compares what an execution read, whatever became of it, so an execution that
 * was cancelled is current too while its code and inputs stay the same. It left no result
 * to rely on. Clients say `cancelled` for it, and the cell needs a run.
 *
 * @example
 * ```ts
 * import * as Freshness from "mori/clients/Freshness";
 *
 * const freshness = Freshness.compute(session.state);
 * const residency = Freshness.residency(session.state);
 * for (const [cellId, cell] of freshness) {
 *   const held = residency.get(cellId);
 *   console.log(cellId, cell.status, held);
 * }
 * ```
 *
 * @module
 */
import type * as Events from "./Events.js";
/** Why an outdated result no longer describes the notebook, in the protocol's order. */
export type Reason = "replaced" | "updated" | "edited";
/**
 * Where the values of a cell's completed result live.
 *
 * `live` means the notebook's runtime produced the result and has not ended, so it
 * holds the values the result bound. `ended` means the runtime that produced it has
 * ended or was replaced. `restored` means the notebook has no runtime, so the result
 * is one the host kept from an earlier session.
 */
export type Residency = "live" | "ended" | "restored";
/** How a completed execution ended, such as `succeeded`, `failed` or `unknown`. */
export type Outcome = Extract<Events.Execution["state"], {
    status: "completed";
}>["outcome"]["kind"];
/** The freshness of one cell's latest result. */
export type Freshness = {
    readonly status: "unexecuted";
} | {
    readonly status: "queued";
    readonly executionId: string;
} | {
    readonly status: "running";
    readonly executionId: string;
} | {
    readonly status: "current";
    readonly executionId: string;
    readonly outcome: Outcome;
} | {
    readonly status: "outdated";
    readonly reason: Reason;
    /** A sentence naming the variable or cell that made the result outdated. */
    readonly detail: string;
    readonly executionId: string;
    readonly outcome: Outcome;
};
/** A variable's revision: the execution that produced its value and the updates since. */
export interface Revision {
    readonly execution_id: string;
    readonly update: number;
}
/** The fields of a protocol `Cell` that freshness reads. */
export interface Cell {
    readonly id: string;
    readonly name: string;
    readonly code_fingerprint: string;
}
/** The fields of a protocol `Execution` that freshness reads. */
export interface Execution {
    readonly id: string;
    readonly cell_id: string | null;
    readonly runtime_id: string | null;
    readonly code_fingerprint: string;
    readonly state: {
        readonly status: "queued";
    } | {
        readonly status: "running";
        readonly started_at?: string;
    } | {
        readonly status: "completed";
        readonly started_at?: string | null;
        readonly completed_at?: string | null;
        readonly outcome: {
            readonly kind: Outcome;
            readonly reason?: string;
        };
        readonly depends_on: Readonly<Record<string, Revision | null>>;
    };
}
/** The fields of a protocol `Variable` that freshness reads. */
export interface Variable {
    readonly name: string;
    readonly execution_id: string;
    readonly revision: Revision;
}
/** The fields of a protocol `Runtime` that residency reads. */
export interface Runtime {
    readonly id: string;
    readonly state: {
        readonly status: string;
    };
}
/**
 * The notebook state freshness and residency read, keyed by object id as a notebook
 * stream delivers it.
 *
 * A notebook stream's records satisfy these types, and so do the plain records of the
 * models in `specs/`, which check {@link compute} and {@link residency} themselves.
 */
export interface Inputs {
    readonly cells: ReadonlyMap<string, Cell>;
    readonly executions: ReadonlyMap<string, Execution>;
    readonly variables: ReadonlyMap<string, Variable>;
    /** The notebook's runtime, or null when it has none. */
    readonly runtime: Runtime | null;
}
/**
 * Indexes each cell’s current execution and the completed result the host retains.
 *
 * A host may keep the preceding result while its replacement is queued or running.
 * The unfinished execution takes precedence regardless of snapshot order. A
 * superseded attempt never replaces the cell’s result.
 */
export declare function cellExecutions<E extends Execution>(executions: ReadonlyMap<string, E>): {
    current: Map<string, E>;
    completed: Map<string, E>;
};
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
export declare function compute(inputs: Inputs): ReadonlyMap<string, Freshness>;
/**
 * Where the values of each cell's completed result live, by cell id.
 *
 * A cell is listed when its latest execution has completed. Its result is `live` when
 * that execution ran in the notebook's runtime and the runtime has not ended, as the
 * protocol defines a live result. Otherwise it is `ended` while the notebook has a
 * runtime, and `restored` while it has none, as when a host opens a notebook with the
 * results a session cache kept.
 */
export declare function residency(inputs: Pick<Inputs, "cells" | "executions" | "runtime">): ReadonlyMap<string, Residency>;
/** Whether the latest execution was cancelled and nothing it read changed since. */
export declare function isCancelled(freshness: Freshness): boolean;
/**
 * Whether a cell's own result says that it needs to run: it never ran, its run was
 * cancelled, its result is outdated, or the live runtime does not hold its values.
 *
 * `@mori/clients/Stale` answers it for a whole notebook, where a cell that was kept from
 * running needs a run as well once nothing stands in its way.
 */
export declare function needsRun(freshness: Freshness, residency?: Residency): boolean;
/** Whether the latest execution completed with a failure. */
export declare function isFailed(freshness: Freshness): boolean;
