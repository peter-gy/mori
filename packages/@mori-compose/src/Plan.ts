/**
 * Which cells a composite run evaluates, and in which engine segments.
 *
 * A plan starts from the requested cells, adds their descendants across engines under
 * `autorun`, with the cells that were skipped while they read from one, and adds every
 * ancestor whose result does not hold, as `Graph.currency` says, or would not once the
 * plan ran. `Graph.select` holds a manual cell, such as a `%%hurl` POST, back until a run
 * names it. Two rules close the plan, so every value a consumer reads can be read and no
 * child needs work the plan left out:
 *
 * - A current producer in another engine joins the plan when the revision its name holds
 *   is gone, as when the disk lost the bytes that its readers got. Otherwise the
 *   coordinator reads the value from the engine that holds it, and the producer stays as
 *   it ran.
 * - A bridge runs again in a child run whose cells read it when the engine does not
 *   hold the revision it reads, or when the plan runs the name's producer. That
 *   outdates, in the child, every same-engine cell that reads the bridged name
 *   directly or through other cells of the engine. Such a cell that is an ancestor
 *   of a planned cell joins the plan.
 *
 * The cells are ordered so each follows its parents. Two cells can share something that no
 * name tells, such as a file, so the ones whose engines reach outside the document, links
 * among them, keep the document's order as far as dataflow allows. The plan otherwise stays
 * in the current engine when it can and breaks the remaining ties by document order.
 *
 * The cells are grouped into steps of one engine each. A cell that has to wait for another
 * engine longer than the cells before it begins a step of its own. A step names the ones it
 * has to wait for, so steps of different engines that share no value go on side by side.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import * as Graph from "@mori/core/Graph";
import type * as Protocol from "@mori/core/Protocol";
import type * as Analysis from "./Analysis.ts";
import type * as Results from "./Results.ts";

/** What the coordinator knows about the notebook's results and values. */
interface State {
  /** The latest execution of a cell. */
  readonly latest: (cell: string) => Results.Execution | undefined;
  /** The revision a bound name holds. */
  readonly revision: (name: string) => Protocol.Revision | undefined;
  /** The cell whose execution bound a name. */
  readonly binder: (name: string) => string | undefined;
  /** Whether a cell of another engine can still get the value `name` had at `revision`. */
  readonly readable: (name: string, revision: Protocol.Revision) => boolean;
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
  /** The engine kind, or `md`, or null for cells that nothing can run. */
  readonly engine: string | null;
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

/** What runs a cell: its engine kind, `md`, or null when nothing can. */
const engineOf = (analysis: Analysis.Result, id: string) => {
  const info = analysis.info.get(id);

  return info?.engine ?? (info?.parsed.kind === "md" ? "md" : null);
};

/**
 * The composite's executions in the live runtime, as the core's rules ask about them. An
 * execution of an earlier runtime left nothing that a run could use.
 */
const executed = ({ latest, revision, binder, runtimeId }: State): Graph.Executed => ({
  last: (id) => {
    const execution = latest(id);

    if (execution?.state.status !== "completed" || execution.runtime !== runtimeId) {
      return undefined;
    }
    const { fingerprint, created, state } = execution;
    const { kind } = state.outcome;

    return kind === "succeeded" || kind === "skipped"
      ? { outcome: kind, fingerprint, created, inputs: state.dependsOn }
      : undefined;
  },
  revision,
  binder,
});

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
  const ran = executed(state);
  /** The cells that run after each cell: its children, and those skipped as they read it. */
  const followers = new Map(children);

  for (const [reader, names] of Graph.waiting(ran, document)) {
    for (const name of names) {
      const definer = analysis.definers.get(name);

      if (definer !== undefined) {
        followers.set(definer, [...(followers.get(definer) ?? []), reader]);
      }
    }
  }
  /** The cells that read from one of `roots`, directly or through other cells. */
  const readersOf = (roots: Iterable<string>) => Graph.descendants(analysis, roots);
  const foreignReads = (id: string) => {
    const engine = engineOf(analysis, id);

    return (analysis.cells[id]?.refs ?? []).filter((name) => {
      const definer = analysis.definers.get(name);

      return definer !== undefined && engineOf(analysis, definer) !== engine;
    });
  };

  /** The names of other engines that a run of `selected` loads into each engine. */
  const loadedBy = (selected: ReadonlySet<string>) => {
    const names = new Map<string, Set<string>>();

    for (const id of selected) {
      const engine = engineOf(analysis, id);

      for (const name of engine === null ? [] : foreignReads(id)) {
        const definer = analysis.definers.get(name);
        const revision = state.revision(name);

        if (
          engine !== null &&
          ((definer !== undefined && selected.has(definer)) ||
            revision === undefined ||
            !state.loaded(engine, name, revision))
        ) {
          names.set(engine, (names.get(engine) ?? new Set()).add(name));
        }
      }
    }

    return names;
  };
  /**
   * The cells whose results a run of `selected` outdates in their engine, since it loads a
   * name anew that they read directly or through other cells of the engine.
   */
  const reloadedBy = (selected: ReadonlySet<string>) => {
    const names = loadedBy(selected);
    const found = new Set(
      order.filter((id) => {
        const loaded = names.get(engineOf(analysis, id) ?? "");

        return (
          loaded !== undefined && foreignReads(id).some((name) => loaded.has(name))
        );
      }),
    );

    for (const id of found) {
      for (const child of children.get(id) ?? []) {
        if (engineOf(analysis, child) === engineOf(analysis, id)) {
          found.add(child);
        }
      }
    }

    return found;
  };
  /** Whether no cell of another engine can get what `id` reads from `parent` any more. */
  const isGone = (id: string, parent: string) =>
    (analysis.cells[id]?.refs ?? []).some((name) => {
      const revision = state.revision(name);

      return (
        analysis.definers.get(name) === parent &&
        (revision === undefined || !state.readable(name, revision))
      );
    });

  const { selected, waiting } = Graph.select(analysis, {
    requested,
    dependents: (id) => (input.mode === "autorun" ? (followers.get(id) ?? []) : []),
    manual: (id) => analysis.info.get(id)?.manual === true,
    needs: (cells) => {
      const isCurrent = Graph.currency(ran, document, analysis, cells);
      const reloaded = reloadedBy(cells);

      return (id, parent) =>
        !isCurrent(parent) ||
        (engineOf(analysis, parent) === engineOf(analysis, id)
          ? reloaded.has(parent)
          : isGone(id, parent));
    },
  });

  const place = new Map(order.map((id, index) => [id, index]));
  /**
   * The selected cells in an order in which each follows its parents. `choose` names the
   * next one of those that are ready, which it gets in document order with the cells
   * placed so far.
   */
  const arranged = (
    choose: (
      ready: ReadonlyArray<string>,
      placed: ReadonlyArray<string>,
    ) => string | undefined,
  ) => {
    const left = new Map(
      [...selected].map((id) => [
        id,
        parentsOf(id).filter((parent) => selected.has(parent) && parent !== id).length,
      ]),
    );
    const ready = order.filter((id) => left.get(id) === 0);
    const placed: Array<string> = [];

    while (left.size > 0) {
      const next =
        choose(ready, placed) ??
        // A cycle leaves no cell ready, so its cells follow in document order, before
        // the cells that read from it.
        order.find((id) => {
          const readers = readersOf([id]);

          return (
            left.has(id) &&
            order.every(
              (other) =>
                !left.has(other) || readers.has(other) || !readersOf([other]).has(id),
            )
          );
        });

      if (next === undefined) {
        break;
      }
      placed.push(next);
      left.delete(next);
      if (ready.includes(next)) {
        ready.splice(ready.indexOf(next), 1);
      }
      for (const child of children.get(next) ?? []) {
        const waits = (left.get(child) ?? 0) - 1;

        if (left.has(child)) {
          left.set(child, waits);
        }
        if (waits === 0) {
          const after = ready.findIndex(
            (id) => (place.get(id) ?? 0) > (place.get(child) ?? 0),
          );

          ready.splice(after === -1 ? ready.length : after, 0, child);
        }
      }
    }

    return placed;
  };
  const reaches = (id: string) =>
    reachesOutside(engineOf(analysis, id), input.contained);

  // Two cells can share something that no name tells, such as a file, so the cells that
  // reach outside the document run in document order as far as dataflow allows. The others
  // come first here, so none of them is why such a cell has to wait.
  const outside = arranged(
    (ready) => ready.find((id) => !reaches(id)) ?? ready[0],
  ).filter(reaches);
  let reached = 0;
  const cells = arranged((ready, placed) => {
    const last = placed.at(-1);

    if (last !== undefined && last === outside[reached]) {
      reached += 1;
    }
    const free = ready.filter((id) => !reaches(id) || id === outside[reached]);
    const engine = last === undefined ? null : engineOf(analysis, last);

    // Each change of the engine costs a child run.
    return free.find((id) => engineOf(analysis, id) === engine) ?? free[0];
  });

  const steps: Array<{
    readonly engine: string | null;
    readonly cells: Array<string>;
  }> = [];
  const placed = new Map<string, number>();
  /** The steps of other engines that the last step waits for. */
  let waits = new Set<number>();

  for (const id of cells) {
    const kind = engineOf(analysis, id);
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

/**
 * Whether the cells of `engine` can reach something that no name tells, as links do.
 * Markdown is the composite's own work, and a cell that nothing runs does none.
 */
const reachesOutside = (
  engine: string | null,
  contained: (engine: string) => boolean,
) => engine !== null && engine !== "md" && !contained(engine);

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
  const reaches = steps.map(({ engine }) => reachesOutside(engine, contained));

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
