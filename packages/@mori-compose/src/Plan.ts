/**
 * Which cells a composite run evaluates, and in which engine segments.
 *
 * A plan starts from the requested cells, adds their descendants across engines under
 * `autorun`, with the cells that were skipped while they read from one, and adds every ancestor whose result is not {@link current} or that reads
 * from a cell the plan runs, whose new value would outdate it. A manual cell,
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
 * steps of one engine each. A cell that has to wait for another engine longer than the
 * cells before it begins a step of its own. A step names the ones it has to wait for, so
 * steps of different engines that share no value go on side by side.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import * as Analysis from "./Analysis.ts";
import type * as Results from "./Results.ts";

/** What the coordinator knows about the notebook's results and captures. */
interface State {
  /** The latest execution of a cell. */
  readonly latest: (cell: string) => Results.Execution | undefined;
  /** The revision a bound name holds. */
  readonly revision: (name: string) => Protocol.Revision | undefined;
  /** Whether a verified capture of `name` at `revision` is pinned. */
  readonly captured: (name: string, revision: Protocol.Revision) => boolean;
  /** Whether the engine's bridge of `name` already holds `revision`. */
  readonly loaded: (
    engine: string,
    name: string,
    revision: Protocol.Revision,
  ) => boolean;
  /** The live composite runtime. */
  readonly runtimeId: string | undefined;
}

/** Cells of one engine, or Markdown cells the composite renders, in order. */
export interface Step {
  /** The engine kind, or `md`. */
  readonly engine: string;
  readonly cells: ReadonlyArray<string>;
  /** The earlier steps that have to end before this one begins, by their index. */
  readonly after: ReadonlyArray<number>;
}

/** What a plan needs. */
export interface Input {
  readonly document: Document.State;
  readonly analysis: Analysis.Result;
  readonly requested: ReadonlyArray<string>;
  readonly mode: "autorun" | "lazy";
  readonly state: State;
  /** Whether the cells of an engine reach nothing but the names they read. */
  readonly contained: (engine: string) => boolean;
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
 * holds, the cell was not deleted and created again since, the document does not disable the cell or keep it from running with an
 * error, it still binds every name it defines, it read exactly the names it reads
 * now at the revisions they hold, and every parent's result holds. Presentation
 * settings such as a cell's column do not change what a cell computes, so they leave
 * its result current, as they leave its public freshness.
 */
function current(input: Pick<Input, "document" | "analysis" | "state">) {
  const { document, analysis, state } = input;
  const memo = new Map<string, boolean>();

  const check = (id: string): boolean => {
    const known = memo.get(id);

    if (known !== undefined) {
      return known;
    }

    memo.set(id, false);
    const cell = document.cells.get(id);
    const result = state.latest(id);
    const cellAnalysis = analysis.cells[id];
    const refs = cellAnalysis?.refs ?? [];
    const dependsOn =
      result?.state.status === "completed" && result.state.outcome.kind === "succeeded"
        ? result.state.dependsOn
        : undefined;
    const valid =
      cell !== undefined &&
      result !== undefined &&
      dependsOn !== undefined &&
      cellAnalysis !== undefined &&
      result.runtime === state.runtimeId &&
      result.fingerprint === cell.code_fingerprint &&
      result.created === cell.created &&
      !cell.config.disabled &&
      Analysis.blocking(cellAnalysis) === undefined &&
      refs.every(
        (name) =>
          Object.hasOwn(dependsOn, name) && same(state.revision(name), dependsOn[name]),
      ) &&
      // marimo also records the builtins a cell read, such as `max`, without a
      // revision. Such a read holds while no cell binds the name.
      Object.entries(dependsOn).every(
        ([name, revision]) =>
          refs.includes(name) ||
          (revision === null && state.revision(name) === undefined),
      ) &&
      cellAnalysis.defs.every(
        (name) => state.revision(name)?.execution_id === result.id,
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

  const requested = input.requested.filter((id) => document.cells.has(id));
  const manual = (id: string) =>
    analysis.info.get(id)?.manual === true && !requested.includes(id);
  const isCurrent = current(input);
  /** The cells that read from one of `roots`, directly or through other cells. */
  const readersOf = (roots: Iterable<string>) => {
    const found = new Set<string>();
    const queue = [...roots];

    for (const id of queue) {
      for (const child of children.get(id) ?? []) {
        if (!found.has(child)) {
          found.add(child);
          queue.push(child);
        }
      }
    }

    return found;
  };
  /**
   * The cells that were skipped with the code they have while they read a name of `id`.
   *
   * An engine may read more into a cell while another one is broken, such as a name that
   * only its text mentions, so the analysis need not name `id` as a parent any more.
   */
  const waitingFor = (id: string) =>
    order.filter((reader) => {
      const cell = document.cells.get(reader);
      const last = state.latest(reader);

      return (
        last?.state.status === "completed" &&
        last.state.outcome.kind === "skipped" &&
        last.runtime === state.runtimeId &&
        last.fingerprint === cell?.code_fingerprint &&
        last.created === cell.created &&
        Object.keys(last.state.dependsOn).some(
          (name) => analysis.definers.get(name) === id,
        )
      );
    });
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
    const queue = order.filter(
      (id) =>
        engineOf(analysis, id) === engine &&
        foreignReads(id).some((name) => names.has(name)),
    );

    for (const id of queue) {
      if (!found.has(id)) {
        found.add(id);
        queue.push(
          ...(children.get(id) ?? []).filter(
            (child) => engineOf(analysis, child) === engine,
          ),
        );
      }
    }

    return found;
  };

  /**
   * The requested cells and `dependents` with every ancestor the two rules add, and
   * each of them that waits for a manual cell.
   */
  const close = (dependents: ReadonlySet<string>) => {
    const selected = new Set([...requested, ...dependents]);
    const waiting = new Map<string, string>();
    const wait = (id: string, on: string) => {
      if (!waiting.has(id)) {
        waiting.set(id, on);
      }
    };

    for (let changed = true; changed;) {
      changed = false;
      // A cell that joins outdates its readers, so the next pass sees them.
      const outdatedByPlan = readersOf(selected);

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
              const revision = state.revision(name);

              return (
                analysis.definers.get(name) === parent &&
                (revision === undefined || !state.captured(name, revision))
              );
            });

          if (!isCurrent(parent) || outdatedByPlan.has(parent) || missing) {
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
            const revision = state.revision(name);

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
              const readers = readersOf([id]);

              for (const reader of selected) {
                if (engineOf(analysis, reader) === engine && readers.has(reader)) {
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

    return { selected, waiting };
  };

  // A run reaches no further than a manual cell it does not name.
  let dependents = new Set<string>();

  if (input.mode === "autorun") {
    const reached = [...requested];

    for (const id of reached) {
      for (const child of [...(children.get(id) ?? []), ...waitingFor(id)]) {
        if (!manual(child) && !dependents.has(child)) {
          dependents.add(child);
          reached.push(child);
        }
      }
    }
  }
  let closed = close(dependents);

  // A dependent below a cell that waits could only skip, so it leaves the plan and
  // keeps its result. Without it the plan may need fewer ancestors.
  for (;;) {
    const waits = [...closed.waiting.keys()];
    const held = new Set([...waits, ...readersOf(waits)]);
    const kept = new Set([...dependents].filter((id) => !held.has(id)));

    if (kept.size === dependents.size) {
      break;
    }
    dependents = kept;
    closed = close(kept);
  }
  const { selected, waiting } = closed;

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
      // A cycle leaves no cell ready, so its cells follow in document order, before
      // the cells that read from it.
      order.find((id) => {
        const readers = readersOf([id]);

        return (
          remaining.has(id) &&
          order.every(
            (other) =>
              !remaining.has(other) ||
              readers.has(other) ||
              !readersOf([other]).has(id),
          )
        );
      });

    if (next === undefined) {
      break;
    }

    cells.push(next);
    engine = engineOf(analysis, next);
    remaining.delete(next);

    for (const unplaced of remaining.values()) {
      unplaced.delete(next);
    }
  }

  const steps: Array<{ readonly engine: string; readonly cells: Array<string> }> = [];
  const placed = new Map<string, number>();
  /** The steps of other engines that the last step waits for. */
  let waits = new Set<number>();

  for (const id of cells) {
    const kind = engineOf(analysis, id) ?? "blocked";
    const last = steps.at(-1);
    const foreign = parentsOf(id).flatMap((parent) => {
      const step = placed.get(parent);

      return step === undefined || steps[step]?.engine === kind ? [] : [step];
    });

    // A cell that reads from a step its neighbors do not wait for has one of its own, so
    // they begin without it.
    if (last?.engine === kind && foreign.every((step) => waits.has(step))) {
      last.cells.push(id);
    } else {
      steps.push({ engine: kind, cells: [id] });
      waits = new Set(foreign);
    }
    placed.set(id, steps.length - 1);
  }

  return {
    cells,
    steps: ordered(steps, parentsOf, input.contained),
    waiting,
  };
}

/** What the composite does by itself, which reaches nothing outside the document. */
const own = new Set(["md", "blocked"]);

/**
 * Names the steps each one waits for: the last one of its engine, which works on one
 * thing at a time, and every one with a cell it reads from. Two cells can share something
 * that no name tells, such as a file, a service, or a document that a link reads, so steps
 * whose engines reach outside the document keep their order as well.
 */
function ordered(
  steps: ReadonlyArray<Omit<Step, "after">>,
  parentsOf: (cell: string) => ReadonlyArray<string>,
  contained: (engine: string) => boolean,
): ReadonlyArray<Step> {
  const place = new Map(
    steps.flatMap(({ cells }, index) => cells.map((cell) => [cell, index] as const)),
  );
  const reaches = steps.map(({ engine }) => !own.has(engine) && !contained(engine));

  return steps.map((step, index) => {
    const after = new Set<number>();

    for (let before = 0; before < index; before++) {
      if (
        steps[before]?.engine === step.engine ||
        (reaches[index] === true && reaches[before] === true)
      ) {
        after.add(before);
      }
    }
    for (const parent of step.cells.flatMap(parentsOf)) {
      const before = place.get(parent);

      if (before !== undefined && before < index) {
        after.add(before);
      }
    }

    return { ...step, after: [...after].sort((a, b) => a - b) };
  });
}
