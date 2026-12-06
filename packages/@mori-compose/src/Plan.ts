/**
 * Which cells a composite run evaluates, and in which engine segments.
 *
 * A plan starts from the requested cells, adds their descendants across engines under
 * `autorun`, and adds every ancestor whose result is not {@link current}. A manual cell,
 * such as a `%%hurl` POST, joins a plan only when the run names it: it is never added as
 * a descendant or an ancestor. It needs a run when its result is not current or the
 * plan reruns one of its ancestors. A descendant whose manual ancestor needs a run stays
 * out of the plan with its last result, and a requested cell that needs one waits on it
 * instead. Two
 * rules close the plan, so every value a consumer reads exists as bytes and no child
 * needs work the plan left out:
 *
 * - A consumer reads a foreign name only through a pinned capture of the revision it
 *   reads. A current producer with no such capture joins the plan, so its segment runs
 *   it with an export.
 * - A bridge runs again in a child run whose cells read it when the engine does not
 *   hold the revision it reads, or when the plan runs the name's producer. That
 *   outdates, in the child, every same-engine cell that reads the bridged name
 *   directly or through other cells of the engine. Such a cell that is an ancestor
 *   of a planned cell joins the plan.
 *
 * The cells are ordered so each follows its parents, staying in the current engine
 * when it can and breaking the remaining ties by document order, and grouped into
 * steps of one engine each.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import * as Analysis from "./Analysis.ts";

/** The latest result of a public cell, as the coordinator mirrored it. */
export interface Result {
  readonly execution: string;
  readonly fingerprint: string;
  readonly succeeded: boolean;
  readonly dependsOn: Readonly<Record<string, Protocol.Revision | null>>;
  /** The composite runtime it ran in. */
  readonly runtimeId: string;
}

/** What the coordinator knows about the notebook's results and captures. */
interface State {
  readonly results: ReadonlyMap<string, Result>;
  /** The revision each bound name holds. */
  readonly revisions: ReadonlyMap<string, Protocol.Revision>;
  /** Whether a verified capture of `name` at `revision` is pinned. */
  readonly captured: (name: string, revision: Protocol.Revision) => boolean;
  /** Whether the engine's bridge of `name` already holds `revision`. */
  readonly loaded: (
    engine: string,
    name: string,
    revision: Protocol.Revision,
  ) => boolean;
  /** The live composite runtime. */
  readonly runtimeId: string;
}

/** Cells of one engine, or Markdown cells the composite renders, in order. */
export interface Step {
  /** The engine kind, or `md`. */
  readonly engine: string;
  readonly cells: ReadonlyArray<string>;
}

/** What a plan needs. */
export interface Input {
  readonly document: Document.State;
  readonly analysis: Analysis.Result;
  readonly requested: ReadonlyArray<string>;
  readonly mode: "autorun" | "lazy";
  readonly state: State;
}

const same = (
  a: Protocol.Revision | undefined,
  b: Protocol.Revision | null | undefined,
) =>
  a === undefined
    ? b === null || b === undefined
    : b !== null &&
      b !== undefined &&
      a.execution_id === b.execution_id &&
      a.update === b.update;

/** What runs a cell: its engine kind, `md`, or null when nothing can. */
const engineOf = (analysis: Analysis.Result, id: string) => {
  const info = analysis.info.get(id);

  return info?.engine ?? (info?.parsed.kind === "md" ? "md" : null);
};

/**
 * Whether a cell's latest result still holds for the plan's document.
 *
 * A result holds when it succeeded in the live runtime, ran the code the document
 * holds, the document does not disable the cell or keep it from running with an
 * error, it still binds every name it defines, it read exactly the names it reads
 * now at the revisions they hold, and every parent's result holds. Presentation
 * settings such as a cell's column do not change what a cell computes, so they leave
 * its result current, as they leave its public freshness.
 */
function current(input: Omit<Input, "requested" | "mode">) {
  const { document, analysis, state } = input;
  const memo = new Map<string, boolean>();

  const check = (id: string): boolean => {
    const known = memo.get(id);

    if (known !== undefined) {
      return known;
    }

    memo.set(id, false);
    const cell = document.cells.get(id);
    const result = state.results.get(id);
    const cellAnalysis = analysis.cells[id];
    const refs = cellAnalysis?.refs ?? [];
    const valid =
      cell !== undefined &&
      result !== undefined &&
      cellAnalysis !== undefined &&
      result.succeeded &&
      result.runtimeId === state.runtimeId &&
      result.fingerprint === cell.code_fingerprint &&
      !cell.config.disabled &&
      Analysis.blocking(cellAnalysis) === undefined &&
      refs.every(
        (name) =>
          Object.hasOwn(result.dependsOn, name) &&
          same(state.revisions.get(name), result.dependsOn[name]),
      ) &&
      // marimo also records the builtins a cell read, such as `max`, without a
      // revision. Such a read holds while no cell binds the name.
      Object.entries(result.dependsOn).every(
        ([name, revision]) =>
          refs.includes(name) || (revision === null && !state.revisions.has(name)),
      ) &&
      cellAnalysis.defs.every(
        (name) => state.revisions.get(name)?.execution_id === result.execution,
      ) &&
      (cellAnalysis.parents ?? []).every(check);

    memo.set(id, valid);

    return valid;
  };

  return check;
}

/** A run's plan: its cells in order, and the steps they run in. */
export interface Planned {
  readonly cells: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<Step>;
  /** Each planned cell a manual ancestor keeps from running, with that ancestor. */
  readonly waiting: ReadonlyMap<string, string>;
}

/** Plans a run. */
export function make(input: Input): Planned {
  const { document, analysis, state } = input;
  const order = [...document.cells.keys()];
  const parentsOf = (id: string) => analysis.cells[id]?.parents ?? [];
  const children = new Map<string, Array<string>>();

  for (const id of order) {
    for (const parent of parentsOf(id)) {
      children.set(parent, [...(children.get(parent) ?? []), id]);
    }
  }

  const selected = new Set(input.requested.filter((id) => document.cells.has(id)));
  const manual = (id: string) =>
    analysis.info.get(id)?.manual === true && !input.requested.includes(id);
  const waiting = new Map<string, string>();
  const wait = (id: string, on: string) => {
    if (!waiting.has(id)) {
      waiting.set(id, on);
    }
  };

  const isCurrent = current(input);
  /** Whether `to` reads from `from`, directly or through other cells. */
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const visit = (id: string): boolean =>
      parentsOf(id).some(
        (parent) =>
          parent === from || (!seen.has(parent) && (seen.add(parent), visit(parent))),
      );

    return visit(to);
  };
  const requested = [...selected];
  /** Whether a manual cell must run before the cells that read it hold. */
  const needed = (id: string) =>
    !isCurrent(id) || requested.some((from) => reaches(from, id));
  const holding = new Map<string, boolean>();
  /** Whether a manual cell the run does not name needs a run before `id` can run. */
  const held = (id: string): boolean => {
    const known = holding.get(id);

    if (known !== undefined) {
      return known;
    }
    holding.set(id, false);
    const found = parentsOf(id).some((parent) =>
      manual(parent) ? needed(parent) : !requested.includes(parent) && held(parent),
    );

    holding.set(id, found);
    return found;
  };

  if (input.mode === "autorun") {
    for (const id of selected) {
      for (const child of children.get(id) ?? []) {
        if (!manual(child) && !held(child)) {
          selected.add(child);
        }
      }
    }
  }
  const foreignReads = (id: string) => {
    const engine = engineOf(analysis, id);

    return (analysis.cells[id]?.refs ?? []).filter((name) => {
      const definer = analysis.definers.get(name);

      return definer !== undefined && engineOf(analysis, definer) !== engine;
    });
  };

  /**
   * The same-engine cells outdated in a child once `names` are bridged afresh: their
   * readers, and every cell of the engine downstream of one.
   */
  const outdated = (engine: string, names: ReadonlySet<string>) => {
    const found = new Set<string>();

    for (const id of order) {
      if (engineOf(analysis, id) !== engine) {
        continue;
      }

      if (
        foreignReads(id).some((name) => names.has(name)) ||
        parentsOf(id).some((parent) => found.has(parent))
      ) {
        found.add(id);
      }
    }

    return found;
  };

  for (let changed = true; changed;) {
    changed = false;

    for (const id of selected) {
      const engine = engineOf(analysis, id);

      for (const parent of parentsOf(id)) {
        if (selected.has(parent)) {
          continue;
        }

        const foreign = engineOf(analysis, parent) !== engine;
        const missing =
          foreign &&
          (analysis.cells[id]?.refs ?? []).some((name) => {
            const revision = state.revisions.get(name);

            return (
              analysis.definers.get(name) === parent &&
              (revision === undefined || !state.captured(name, revision))
            );
          });

        if (!isCurrent(parent) || missing || (manual(parent) && needed(parent))) {
          if (manual(parent)) {
            wait(id, parent);
          } else {
            selected.add(parent);
            changed = true;
          }
        }
      }
    }

    const bridged = new Map<string, Set<string>>();

    for (const id of selected) {
      const engine = engineOf(analysis, id);

      if (engine !== null) {
        const afresh = foreignReads(id).filter((name) => {
          const definer = analysis.definers.get(name);
          const revision = state.revisions.get(name);

          return (
            (definer !== undefined && selected.has(definer)) ||
            revision === undefined ||
            !state.loaded(engine, name, revision)
          );
        });

        bridged.set(engine, new Set([...(bridged.get(engine) ?? []), ...afresh]));
      }
    }

    for (const [engine, names] of bridged) {
      const stale = outdated(engine, names);
      const ancestors = new Set<string>();
      const visit = (id: string) => {
        for (const parent of parentsOf(id)) {
          if (engineOf(analysis, parent) === engine && !ancestors.has(parent)) {
            ancestors.add(parent);
            visit(parent);
          }
        }
      };

      for (const id of selected) {
        if (engineOf(analysis, id) === engine) {
          visit(id);
        }
      }

      for (const id of ancestors) {
        if (stale.has(id) && !selected.has(id)) {
          if (manual(id)) {
            for (const reader of selected) {
              if (engineOf(analysis, reader) === engine && reaches(id, reader)) {
                wait(reader, id);
              }
            }
          } else {
            selected.add(id);
            changed = true;
          }
        }
      }
    }
  }

  // Kahn's order over the selected cells, preferring the engine of the last cell placed.
  const remaining = new Map<string, Set<string>>(
    [...selected].map((id) => [
      id,
      new Set<string>(
        parentsOf(id).filter((parent) => selected.has(parent) && parent !== id),
      ),
    ]),
  );
  const cells: Array<string> = [];
  let engine: string | null = null;

  while (remaining.size > 0) {
    const ready = order.filter((id) => remaining.get(id)?.size === 0);
    const next =
      ready.find((id) => engineOf(analysis, id) === engine) ??
      ready[0] ??
      // A cycle leaves no cell ready, so its cells follow in document order.
      order.find((id) => remaining.has(id));

    if (next === undefined) {
      break;
    }

    cells.push(next);
    engine = engineOf(analysis, next);
    remaining.delete(next);

    for (const waiting of remaining.values()) {
      waiting.delete(next);
    }
  }

  const steps: Array<Step> = [];

  for (const id of cells) {
    const kind = engineOf(analysis, id) ?? "blocked";
    const last = steps.at(-1);

    if (last?.engine === kind) {
      steps[steps.length - 1] = { engine: kind, cells: [...last.cells, id] };
    } else {
      steps.push({ engine: kind, cells: [id] });
    }
  }

  return { cells, steps, waiting };
}
