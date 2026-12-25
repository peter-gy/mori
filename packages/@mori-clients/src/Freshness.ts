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
 * import * as Freshness from "@mori/clients/Freshness";
 *
 * const freshness = Freshness.compute(session.state);
 * const residency = Freshness.residency(session.state);
 * for (const [cellId, cell] of freshness) {
 *   const held = residency.get(cellId);
 *   console.log(cellId, Freshness.glyph(cell, held), Freshness.describe(cell, held));
 * }
 * ```
 *
 * @module
 */
import type * as Events from "./Events.ts";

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
export type Outcome = Extract<
  Events.Execution["state"],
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
    | { readonly status: "queued" }
    | { readonly status: "running"; readonly started_at?: string }
    | {
        readonly status: "completed";
        readonly started_at?: string | null;
        readonly completed_at?: string | null;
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

/** The fields of a protocol `Runtime` that residency reads. */
export interface Runtime {
  readonly id: string;
  readonly state: { readonly status: string };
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

const reasons: ReadonlyArray<Reason> = ["replaced", "updated", "edited"];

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
 * An execution's own reason is the first of `replaced`, `updated`, and `edited` that
 * applies to it. An execution with no reason of its own takes the reason of an
 * outdated binder of a value it read, preferring the earliest reason in that order and
 * then the shortest chain, so executions in a dependency cycle get the same verdict
 * whichever cell is judged first.
 */
export function compute(inputs: Inputs): ReadonlyMap<string, Freshness> {
  const { cells, executions, variables } = inputs;
  const byName = new Map<string, Array<Variable>>();

  for (const variable of variables.values()) {
    const named = byName.get(variable.name);

    if (named) {
      named.push(variable);
    } else {
      byName.set(variable.name, [variable]);
    }
  }

  // Each execution's own reason, and the binders whose results it read.
  const direct = new Map<string, Verdict | null>();
  const edges = new Map<string, ReadonlyArray<Edge>>();
  const readers = new Map<string, Array<string>>();

  for (const execution of executions.values()) {
    const found = new Map<Reason, Verdict>();
    const upstream: Array<Edge> = [];
    const cell = execution.cell_id === null ? undefined : cells.get(execution.cell_id);
    const note = (verdict: Verdict) => {
      if (!found.has(verdict.reason)) {
        found.set(verdict.reason, verdict);
      }
    };

    if (cell === undefined) {
      note({ reason: "edited", detail: "Its cell was deleted" });
    } else if (cell.code_fingerprint !== execution.code_fingerprint) {
      note({ reason: "edited", detail: `${cellLabel(cell)} changed since it ran` });
    }

    if (execution.state.status === "completed") {
      for (const [name, revision] of Object.entries(execution.state.depends_on)) {
        const named = byName.get(name) ?? [];

        if (revision === null) {
          if (
            named.some((bound) =>
              boundSince(executions.get(bound.execution_id), execution),
            )
          ) {
            note({ reason: "replaced", detail: `${name} is now bound` });
          }

          continue;
        }

        const variable = named.find(
          (candidate) => candidate.revision.execution_id === revision.execution_id,
        );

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
          } else {
            readers.set(binder.id, [execution.id]);
          }
        }
      }
    }

    direct.set(
      execution.id,
      reasons.map((reason) => found.get(reason)).find(Boolean) ?? null,
    );
    edges.set(execution.id, upstream);
  }

  // A breadth-first search per reason settles each execution's own reason first, then
  // carries a binder's reason to readers that have none of their own, the earliest
  // reason first and the shortest explanation within it. Ties follow `depends_on` order.
  const verdicts = new Map<string, Verdict>();
  const distance = new Map<string, number>();
  for (const reason of reasons) {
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

/**
 * Whether `binder` bound a name after `reader` recorded it as unbound.
 *
 * The runtime records a name that only an earlier runtime's result binds as unbound, so
 * such a binding leaves the reader current. A binding counts when its execution ran in
 * the reader's runtime, or started or completed after the reader completed, even if its
 * runtime has since ended.
 */
function boundSince(binder: Execution | undefined, reader: Execution): boolean {
  if (binder === undefined) {
    return false;
  }
  if (binder.runtime_id === reader.runtime_id) {
    return true;
  }
  const boundAt =
    binder.state.status === "completed"
      ? (binder.state.completed_at ?? binder.state.started_at)
      : binder.state.status === "running"
        ? binder.state.started_at
        : undefined;
  const readAt =
    reader.state.status === "completed" ? reader.state.completed_at : undefined;

  return (
    typeof boundAt === "string" &&
    typeof readAt === "string" &&
    Date.parse(boundAt) > Date.parse(readAt)
  );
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
export function residency(
  inputs: Pick<Inputs, "cells" | "executions" | "runtime">,
): ReadonlyMap<string, Residency> {
  const { runtime } = inputs;
  const live = runtime !== null && runtime.state.status !== "ended" ? runtime.id : null;
  const { current } = cellExecutions(inputs.executions);
  const result = new Map<string, Residency>();

  for (const cell of inputs.cells.values()) {
    const execution = current.get(cell.id);

    if (execution?.state.status !== "completed") {
      continue;
    }
    result.set(
      cell.id,
      live !== null && execution.runtime_id === live
        ? "live"
        : runtime === null
          ? "restored"
          : "ended",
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

/** Whether the latest execution was cancelled and nothing it read changed since. */
export function isCancelled(freshness: Freshness): boolean {
  return freshness.status === "current" && freshness.outcome === "cancelled";
}

/**
 * Whether a cell needs to run: it never ran, its run was cancelled, its result is
 * outdated, or the live runtime does not hold its values.
 */
export function needsRun(freshness: Freshness, residency?: Residency): boolean {
  return (
    freshness.status === "unexecuted" ||
    freshness.status === "outdated" ||
    isCancelled(freshness) ||
    (freshness.status === "current" && residency !== undefined && residency !== "live")
  );
}

/** A cell as {@link held} reads it. */
export interface Dependent {
  readonly id: string;
  readonly parents: ReadonlyArray<string>;
  /** Whether the cell runs only when a run names it, as `mori.syntax` says. */
  readonly manual: boolean;
  /** Whether the cell needs a run, as {@link needsRun} decides. */
  readonly needsRun: boolean;
  /** Whether the cell's latest execution failed, as {@link isFailed} decides. */
  readonly failed: boolean;
}

/**
 * The manual cell each held cell waits for, by cell id.
 *
 * A host runs a manual cell, such as an HTTP POST, only when a run names it. A parent
 * is pending when it needs a run or failed, because a host runs it again before a cell
 * that reads it. A cell is held while a parent that is pending is manual or held
 * itself, because a run that
 * leaves the manual cell out can only skip the cell with the reason `manual`. Clients
 * leave held cells out of the stale cells they run, so the cells keep their results
 * until someone runs the manual cell.
 */
export function held(cells: Iterable<Dependent>): ReadonlyMap<string, string> {
  const byId = new Map([...cells].map((cell) => [cell.id, cell]));
  /** Cells no pending manual cell lies above. */
  const free = new Set<string>();

  /** The first pending manual cell above `id`, not looking again at the cells `seen`. */
  const above = (id: string, seen: Set<string>): string | undefined => {
    seen.add(id);

    for (const parentId of byId.get(id)?.parents ?? []) {
      const parent = byId.get(parentId);

      if (parent === undefined || !(parent.needsRun || parent.failed)) {
        continue;
      }
      if (parent.manual) {
        return parent.id;
      }
      const found =
        seen.has(parent.id) || free.has(parent.id) ? undefined : above(parent.id, seen);

      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  };

  const result = new Map<string, string>();

  for (const id of byId.keys()) {
    const seen = new Set<string>();
    const found = above(id, seen);

    if (found === undefined) {
      // Everything above a free cell is free too, which a cell of a cycle that is held
      // through another one is not.
      for (const cell of seen) {
        free.add(cell);
      }
    } else {
      result.set(id, found);
    }
  }
  return result;
}

/**
 * The cells a run of the stale cells runs, in the order given: those that need a run,
 * other than manual cells and the cells {@link held} by one.
 *
 * A failed cell whose result is current is left out, because running it again gives
 * the same failure until something it reads changes. A caller reruns it by naming it.
 */
export function stale(cells: Iterable<Dependent>): ReadonlyArray<string> {
  const all = [...cells];
  const waiting = held(all);

  return all.flatMap((cell) =>
    cell.needsRun && !cell.manual && !waiting.has(cell.id) ? [cell.id] : [],
  );
}

/** Whether the latest execution completed with a failure. */
export function isFailed(freshness: Freshness): boolean {
  return (
    (freshness.status === "current" || freshness.status === "outdated") &&
    freshness.outcome === "failed"
  );
}

/**
 * A short name for the state, such as `current`, `outdated (edited)`, `failed`, or
 * `current, ended`.
 *
 * A failed execution reads as `failed` while it is current, because its result is the
 * error itself, and a skipped or cancelled one as what became of it. A completed result
 * the live runtime does not hold adds its residency.
 */
export function describe(freshness: Freshness, residency?: Residency): string {
  const state =
    freshness.status === "outdated"
      ? `outdated (${freshness.reason})`
      : freshness.status === "current" &&
          (freshness.outcome === "failed" ||
            freshness.outcome === "skipped" ||
            freshness.outcome === "cancelled")
        ? freshness.outcome
        : freshness.status;

  return residency === undefined || residency === "live"
    ? state
    : `${state}, ${residency}`;
}

/**
 * The glyph clients show for a state: `●`, `○`, `◐`, `✎`, `↻`, `◌`, `▶`, `⧗`, `■`, or
 * `✕`.
 *
 * A result the live runtime does not hold shows `○`.
 */
export function glyph(freshness: Freshness, residency?: Residency): string {
  switch (freshness.status) {
    case "unexecuted":
      return "◌";
    case "queued":
      return "⧗";
    case "running":
      return "▶";
    case "current":
      if (residency !== undefined && residency !== "live") {
        return "○";
      }
      return freshness.outcome === "failed"
        ? "✕"
        : freshness.outcome === "cancelled"
          ? "■"
          : "●";
    case "outdated":
      if (residency !== undefined && residency !== "live") {
        return "○";
      }
      switch (freshness.reason) {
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
 * The state as one stable token for styling, such as `current`, `failed`, `edited`, or
 * `ended`.
 *
 * A result the live runtime does not hold uses its residency, and an outdated live one
 * its reason, so each can carry its own color.
 */
export function tone(
  freshness: Freshness,
  residency?: Residency,
):
  | "unexecuted"
  | "queued"
  | "running"
  | "current"
  | "failed"
  | "cancelled"
  | Reason
  | Exclude<Residency, "live"> {
  if (residency !== undefined && residency !== "live") {
    return residency;
  }

  if (freshness.status === "outdated") {
    return freshness.reason;
  }

  if (isFailed(freshness)) {
    return "failed";
  }

  if (isCancelled(freshness)) {
    return "cancelled";
  }

  return freshness.status;
}
