/**
 * Decides which cells of a notebook need a run, for every client that offers one.
 *
 * A cell needs a run when it never ran, its run was cancelled, its result is outdated, or
 * the live runtime does not hold its values. A cell that has no result because something
 * kept it from running, or because it failed, needs one as well once that can change:
 *
 * - It failed without starting, and the analysis finds no error in it now, as when another
 *   cell let go of the name both defined. Below a cell that failed, a run skips it and
 *   takes back the error that no longer applies.
 * - It was skipped, and every cell above it can succeed now.
 * - A cell above it needs a run itself.
 *
 * A cell that failed on its own code stays out until something it reads changes, since
 * running it again gives the same failure. A disabled cell and the cells below it stay out
 * too and keep the results they have, because every run skips them.
 *
 * {@link read} answers this for all cells at once, because what stands in the way of one
 * cell is a fact about the cells above it. Running {@link Needs.stale} leaves nothing
 * that running it again would change.
 *
 * @example
 * ```ts
 * import * as Judgments from "@mori/clients/Judgments";
 *
 * const { needs } = Judgments.of(session.state);
 *
 * needs.stale; // the cells Run stale runs
 * needs.held.get("summary"); // the manual cell that `summary` waits for, if any
 * ```
 *
 * @module
 */
import type { CellOutput } from "@mori/protocol/Schemas";
import type * as Syntax from "@mori/protocol/Syntax";
import type { Execution } from "./Events.ts";
import * as Freshness from "./Freshness.ts";
import type * as Graph from "./Graph.ts";

/** What {@link read} knows of a cell. */
export interface Cell {
  readonly id: string;
  /** The cells it reads from, or null while the host has not analyzed this revision. */
  readonly parents: ReadonlyArray<string> | null;
  readonly disabled: boolean;
  /** Whether the cell runs only when a run names it, as `mori.syntax` says. */
  readonly manual: boolean;
  readonly freshness: Freshness.Freshness;
  readonly residency: Freshness.Residency | undefined;
  /** Whether its latest execution began to evaluate it. */
  readonly started: boolean;
  /** Why its latest execution was skipped, or null when it was not. */
  readonly skipped: string | null;
  /** Whether an error in the analysis keeps it from running now. */
  readonly blocked: boolean;
}

/** Which cells need a run. */
export interface Needs {
  /** The cells whose result a run would change, manual ones included. */
  readonly needed: ReadonlySet<string>;
  /**
   * The manual cell each held cell waits for, by cell id.
   *
   * A host runs a manual cell, such as an HTTP POST, only when a run names it, and skips
   * the cells below it until then. Clients leave held cells out of the stale cells they
   * run, so the cells keep their results until someone runs the manual cell.
   */
  readonly held: ReadonlyMap<string, string>;
  /** The needed cells that a run of the stale cells names, in the order given. */
  readonly stale: ReadonlyArray<string>;
}

/** The skips that end with what stood in the way. A client leaves others as they are. */
const passing = new Set(["disabled", "upstream-failed", "manual"]);

/** Reads which of `cells` need a run. */
export function read(cells: Iterable<Cell>): Needs {
  const byId = new Map([...cells].map((cell) => [cell.id, cell]));
  const above = (cell: Cell) =>
    (cell.parents ?? []).flatMap((id) => byId.get(id) ?? []);

  const children = new Map<string, Array<string>>();

  for (const cell of byId.values()) {
    for (const parent of cell.parents ?? []) {
      children.set(parent, [...(children.get(parent) ?? []), cell.id]);
    }
  }
  /** The disabled cells and every cell below one, which each run skips. */
  const idle = new Set(
    [...byId.values()].flatMap((cell) => (cell.disabled ? [cell.id] : [])),
  );

  for (const id of idle) {
    for (const child of children.get(id) ?? []) {
      idle.add(child);
    }
  }

  /** Whether a run of the cells below `cell` skips them, however often it is repeated. */
  const blocks = (cell: Cell): boolean =>
    (cell.manual && isPending(cell)) ||
    (!isNeeded(cell) &&
      cell.freshness.status === "current" &&
      (cell.freshness.outcome === "failed" || cell.freshness.outcome === "skipped"));

  /** Whether a run changes what a cell that ended without a result shows. */
  const canRecover = (cell: Cell): boolean => {
    if (cell.parents === null || cell.blocked) {
      return false;
    }
    const parents = above(cell);
    const wasBlocked = cell.skipped === null && !cell.started;

    return (
      wasBlocked ||
      (!parents.some(blocks) &&
        ((cell.skipped !== null && passing.has(cell.skipped)) ||
          parents.some(isNeeded)))
    );
  };

  const answers = new Map<string, boolean>();
  const isNeeded = (cell: Cell): boolean => {
    const known = answers.get(cell.id);

    if (known !== undefined) {
      return known;
    }
    answers.set(cell.id, false);
    const { freshness, residency } = cell;
    const needed =
      !idle.has(cell.id) &&
      (Freshness.needsRun(freshness, residency) ||
        (freshness.status === "current" &&
          (freshness.outcome === "failed" || freshness.outcome === "skipped") &&
          canRecover(cell)));

    answers.set(cell.id, needed);

    return needed;
  };

  /** Whether a host runs `cell` again before it runs a cell that reads it. */
  const isPending = (cell: Cell): boolean =>
    isNeeded(cell) ||
    (cell.freshness.status === "current" && cell.freshness.outcome !== "succeeded");

  const held = new Map<string, string>();
  /** Cells no pending manual cell lies above. */
  const free = new Set<string>();

  /** The first pending manual cell above `cell`, not looking again at the cells `seen`. */
  const holder = (cell: Cell, seen: Set<string>): string | undefined => {
    seen.add(cell.id);

    for (const parent of above(cell)) {
      if (!isPending(parent)) {
        continue;
      }
      if (parent.manual) {
        return parent.id;
      }
      const found =
        seen.has(parent.id) || free.has(parent.id) ? undefined : holder(parent, seen);

      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  };

  for (const cell of byId.values()) {
    const seen = new Set<string>();
    const found = holder(cell, seen);

    if (found === undefined) {
      // Everything above a free cell is free too, which a cell of a cycle that is held
      // through another one is not.
      for (const id of seen) {
        free.add(id);
      }
    } else {
      held.set(cell.id, found);
    }
  }
  const needed = new Set(
    [...byId.values()].flatMap((cell) => (isNeeded(cell) ? [cell.id] : [])),
  );

  // Until the analysis comes, a cell may lie below any manual cell.
  const waits = [...byId.values()].some((cell) => cell.manual && isPending(cell));

  return {
    needed,
    held,
    stale: [...needed].filter((id) => {
      const cell = byId.get(id);

      return !(cell?.manual || held.has(id) || (waits && cell?.parents === null));
    }),
  };
}

/** What {@link of} reads of a notebook, by cell id. */
export interface Readings {
  readonly freshness: ReadonlyMap<string, Freshness.Freshness>;
  readonly residency: ReadonlyMap<string, Freshness.Residency>;
  readonly descriptions: ReadonlyMap<string, Syntax.Description>;
  /**
   * The graph of the document as it is, by cell id, or null while its analysis has not
   * come.
   */
  readonly nodes: ReadonlyMap<
    string,
    Pick<Graph.Node, "parents" | "diagnostics">
  > | null;
  /** The latest execution of each cell. */
  readonly latest: ReadonlyMap<string, Execution>;
}

/** Which of `cells` need a run, in the order given. */
export const of = (
  cells: Iterable<Pick<CellOutput, "id" | "config">>,
  { freshness, residency, descriptions, nodes, latest }: Readings,
): Needs =>
  read(
    [...cells].map(({ id, config }): Cell => {
      const state = latest.get(id)?.state;
      const outcome = state?.status === "completed" ? state.outcome : undefined;
      const node = nodes?.get(id);

      return {
        id,
        parents: node?.parents ?? null,
        disabled: config.disabled,
        manual: descriptions.get(id)?.manual === true,
        freshness: freshness.get(id) ?? { status: "unexecuted" },
        residency: residency.get(id),
        started: state?.status === "completed" && state.started_at !== null,
        skipped: outcome?.kind === "skipped" ? outcome.reason : null,
        blocked: (node?.diagnostics ?? []).some(({ severity }) => severity === "error"),
      };
    }),
  );
