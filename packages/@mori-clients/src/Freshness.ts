/**
 * Decides whether each cell's result is current, following the host protocol's rules
 * for variables and result freshness.
 *
 * A completed cell execution is current while the notebook's runtime produced it and
 * has not ended, its code fingerprint matches its cell, every variable it read still
 * holds the revision it recorded in `depends_on`, every name it recorded as unbound is
 * still unbound, and the executions that bound those variables are current themselves.
 * Otherwise it is outdated, and the reason is the most severe of `restored`, `ended`,
 * `replaced`, `updated`, and `edited` that applies anywhere upstream.
 *
 * The host protocol keeps a result and its variables after its runtime ends, and calls
 * such a result not live. A result that is not live is outdated, because the runtime
 * that would run its readers holds none of its values, so a run of the stale cells must
 * run it again. Its reason is `ended` once the notebook has had a runtime, and
 * `restored` while it has none, as when a host opens a notebook with the results a
 * session cache kept.
 *
 * @example
 * ```ts
 * import * as Freshness from "@mori/clients/Freshness";
 *
 * const freshness = Freshness.compute(session.state);
 * for (const [cellId, cell] of freshness) {
 *   console.log(cellId, Freshness.glyph(cell), Freshness.describe(cell));
 * }
 * ```
 *
 * @module
 */
import type { ExecutionOutput } from "@mori/protocol/Schemas";

/**
 * Why an outdated result no longer describes the notebook, from most to least severe.
 *
 * `restored` means the notebook has no runtime, so the result is one the host kept
 * from an earlier session. `ended` means the runtime that produced the result has
 * ended or was replaced.
 */
export type Reason = "restored" | "ended" | "replaced" | "updated" | "edited";

/** How a completed execution ended, such as `succeeded` or `failed`. */
export type Outcome = Extract<
  ExecutionOutput["state"],
  { status: "completed" }
>["outcome"]["kind"];

/** The freshness of one cell's latest result. */
export type Freshness =
  | { readonly status: "unexecuted" }
  | { readonly status: "queued"; readonly executionId: string }
  | { readonly status: "running"; readonly executionId: string }
  | {
      readonly status: "current";
      readonly executionId: string;
      readonly outcome: Outcome;
    }
  | {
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
  readonly state:
    | { readonly status: "queued" | "running" }
    | {
        readonly status: "completed";
        readonly outcome: { readonly kind: Outcome; readonly reason?: string };
        readonly depends_on: Readonly<Record<string, Revision | null>>;
      };
}

/** The fields of a protocol `Variable` that freshness reads. */
export interface Variable {
  readonly name: string;
  readonly execution_id: string;
  readonly revision: Revision;
}

/** The fields of a protocol `Runtime` that freshness reads. */
export interface Runtime {
  readonly id: string;
  readonly state: { readonly status: string };
}

/**
 * The notebook state freshness reads, keyed by object id as a notebook stream delivers it.
 *
 * A notebook stream's records satisfy these types, and so do the plain records of the
 * model in `specs/RuntimeFreshness.tla.ts`, which checks {@link compute} itself.
 */
export interface Inputs {
  readonly cells: ReadonlyMap<string, Cell>;
  readonly executions: ReadonlyMap<string, Execution>;
  readonly variables: ReadonlyMap<string, Variable>;
  /** The notebook's runtime, or null when it has none. */
  readonly runtime: Runtime | null;
}

const severity: Record<Reason, number> = {
  restored: 0,
  ended: 1,
  replaced: 2,
  updated: 3,
  edited: 4,
};

interface Verdict {
  readonly reason: Reason;
  readonly detail: string;
}

/**
 * Indexes each cell’s current execution and the completed result the host retains.
 *
 * A host may keep the preceding result while its replacement is queued or running.
 * The unfinished execution takes precedence regardless of snapshot order. A
 * superseded attempt never replaces the cell’s result.
 */
export function cellExecutions<E extends Execution>(
  executions: ReadonlyMap<string, E>,
) {
  const current = new Map<string, E>();
  const completed = new Map<string, E>();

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

/** A variable an execution read whose value another execution bound. */
interface Edge {
  readonly name: string;
  readonly binder: Execution;
}

/**
 * Computes the freshness of every cell.
 *
 * Cells without an execution are `unexecuted`. Scratch executions are not compared.
 * Each execution's own reasons come first: its runtime is not the notebook's live one,
 * its code changed, or a variable it read was bound again, unbound, or updated. Outdatedness then flows from binders to
 * readers until nothing changes, so executions in a dependency cycle share the most
 * severe reason that reaches the cycle, whichever cell is judged first.
 */
export function compute(inputs: Inputs): ReadonlyMap<string, Freshness> {
  const { cells, executions, variables, runtime } = inputs;
  const byName = new Map<string, Array<Variable>>();

  for (const variable of variables.values()) {
    const named = byName.get(variable.name);

    if (named) {
      named.push(variable);
    } else {
      byName.set(variable.name, [variable]);
    }
  }

  const liveRuntime =
    runtime && runtime.state.status !== "ended" ? runtime.id : undefined;

  // Each execution's own most severe reason, and the binders whose results it read.
  const direct = new Map<string, Verdict | null>();
  const edges = new Map<string, ReadonlyArray<Edge>>();

  const readers = new Map<string, Array<string>>();

  for (const execution of executions.values()) {
    const found: Array<Verdict> = [];
    const upstream: Array<Edge> = [];
    const cell = execution.cell_id === null ? undefined : cells.get(execution.cell_id);

    if (execution.runtime_id !== liveRuntime) {
      const subject = cell === undefined ? "It" : cellLabel(cell);
      found.push(
        runtime === null
          ? {
              reason: "restored",
              detail: `${subject} shows a result kept from an earlier session`,
            }
          : {
              reason: "ended",
              detail:
                liveRuntime === undefined
                  ? `${subject} ran in a runtime that has ended`
                  : `${subject} ran in an earlier runtime`,
            },
      );
    }

    if (cell === undefined) {
      found.push({ reason: "edited", detail: "Its cell was deleted" });
    } else if (cell.code_fingerprint !== execution.code_fingerprint) {
      found.push({
        reason: "edited",
        detail: `${cellLabel(cell)} changed since it ran`,
      });
    }

    if (execution.state.status === "completed") {
      for (const [name, revision] of Object.entries(execution.state.depends_on)) {
        const named = byName.get(name) ?? [];

        if (revision === null) {
          if (named.length > 0) {
            found.push({ reason: "replaced", detail: `${name} is now bound` });
          }

          continue;
        }

        const variable = named.find(
          (candidate) => candidate.revision.execution_id === revision.execution_id,
        );

        if (variable === undefined) {
          found.push({
            reason: "replaced",
            detail: `${name} was bound again by another execution`,
          });
          continue;
        }

        if (variable.revision.update > revision.update) {
          found.push({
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
          } else {
            readers.set(binder.id, [execution.id]);
          }
        }
      }
    }

    direct.set(
      execution.id,
      found.reduce<Verdict | null>(
        (first, next) =>
          first === null || severity[next.reason] < severity[first.reason]
            ? next
            : first,
        null,
      ),
    );
    edges.set(execution.id, upstream);
  }

  // Multi-source breadth-first search settles the strongest reason first and the
  // shortest explanation within it. Ties follow the execution's depends_on order.
  const verdicts = new Map<string, Verdict>();
  const distance = new Map<string, number>();
  for (const reason of [
    "restored",
    "ended",
    "replaced",
    "updated",
    "edited",
  ] as const) {
    const queue: Array<string> = [];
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
        if (distance.has(reader)) {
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
          const source =
            binder.cell_id === null ? "an execution" : nameOf(cells, binder.cell_id);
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
  const result = new Map<string, Freshness>();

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
    result.set(
      cell.id,
      verdict === undefined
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
          },
    );
  }

  return result;
}

function cellLabel(cell: Cell): string {
  return cell.name === "_" ? `Cell ${cell.id}` : `Cell ${cell.name}`;
}

function nameOf(cells: ReadonlyMap<string, Cell>, cellId: string): string {
  const cell = cells.get(cellId);

  return cell === undefined ? `cell ${cellId}` : cellLabel(cell).toLowerCase();
}

/** Whether a cell needs to run to bring its result up to date. */
export function isStale(freshness: Freshness): boolean {
  return freshness.status === "unexecuted" || freshness.status === "outdated";
}

/** Whether the latest execution completed with a failure. */
export function isFailed(freshness: Freshness): boolean {
  return (
    (freshness.status === "current" || freshness.status === "outdated") &&
    freshness.outcome === "failed"
  );
}

/**
 * A short name for the state, such as `current`, `outdated (edited)`, or `failed`.
 *
 * A failed execution reads as `failed` while it is current, because its result is the
 * error itself.
 */
export function describe(freshness: Freshness): string {
  if (freshness.status === "outdated") {
    return `outdated (${freshness.reason})`;
  }

  if (freshness.status === "current" && freshness.outcome === "failed") {
    return "failed";
  }

  if (freshness.status === "current" && freshness.outcome === "skipped") {
    return "skipped";
  }

  return freshness.status;
}

/**
 * The glyph clients show for a state: `●`, `○`, `◐`, `✎`, `↻`, `◌`, `▶`, `⧗`, or `✕`.
 *
 * A result that is not live, `restored` or `ended`, shows `○`.
 */
export function glyph(freshness: Freshness): string {
  switch (freshness.status) {
    case "unexecuted":
      return "◌";
    case "queued":
      return "⧗";
    case "running":
      return "▶";
    case "current":
      return freshness.outcome === "failed" ? "✕" : "●";
    case "outdated":
      switch (freshness.reason) {
        case "restored":
        case "ended":
          return "○";
        case "updated":
          return "◐";
        case "edited":
          return "✎";
        case "replaced":
          return "↻";
      }
  }
}

/**
 * The state as one stable token for styling, such as `current`, `failed`, or `edited`.
 *
 * Outdated results use their reason, so each reason can carry its own color.
 */
export function tone(
  freshness: Freshness,
): "unexecuted" | "queued" | "running" | "current" | "failed" | Reason {
  if (freshness.status === "outdated") {
    return freshness.reason;
  }

  if (isFailed(freshness)) {
    return "failed";
  }

  return freshness.status;
}
