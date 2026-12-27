/**
 * Decides which cells of a notebook need a run, for every client that offers one.
 *
 * A cell needs a run when it never ran, its run was cancelled, its result is outdated, or
 * the live runtime does not hold its values. It also needs one when it was kept from
 * running and nothing stands in its way any more: a skipped cell once every cell above it
 * can succeed, and a cell that another one broke, by defining the same name for example,
 * once the analysis no longer says so.
 *
 * A cell that failed on its own code is left alone, since running it again gives the same
 * failure until something it reads changes. So are a disabled cell and the cells below it,
 * which every run skips. They keep the results they have.
 *
 * {@link read} answers this for all cells at once, because what stands in the way of one
 * cell is a fact about the cells above it. Running {@link Needs.stale} leaves nothing
 * that running it again would change.
 *
 * @example
 * ```ts
 * import * as Session from "@mori/clients/Session";
 *
 * const { needs } = Session.dependencies(session.state);
 *
 * needs.stale; // the cells Run stale runs
 * needs.held.get("summary"); // the manual cell that `summary` waits for, if any
 * ```
 *
 * @module
 */
import * as Freshness from "./Freshness.ts";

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
  /** The kind of error its latest execution failed with, or why that was skipped. */
  readonly cause: string | null;
  /** The kinds of the errors that keep it from running now. */
  readonly errors: ReadonlyArray<string>;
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

/** The errors that another cell causes, which an edit of that cell can take away. */
const caused = new Set([
  "multiple-definitions",
  "cycle-dependencies",
  "unbound-parameter",
]);
/** The skips that end with what stood in the way. A client leaves others as they are. */
const passing = new Set(["disabled", "upstream-failed", "manual"]);

/** Reads which of `cells` need a run. */
export function read(cells: Iterable<Cell>): Needs {
  const byId = new Map([...cells].map((cell) => [cell.id, cell]));
  const answers = new Map<string, boolean>();

  const idle = new Map<string, boolean>();
  /** Whether every run skips `cell`, because it or a cell above it is disabled. */
  const isIdle = (cell: Cell): boolean => {
    const known = idle.get(cell.id);

    if (known !== undefined) {
      return known;
    }
    idle.set(cell.id, false);
    const found =
      cell.disabled ||
      (cell.parents ?? []).some((id) => {
        const parent = byId.get(id);

        return parent !== undefined && isIdle(parent);
      });

    idle.set(cell.id, found);

    return found;
  };

  /** Whether a run of the cells below `cell` skips them, however often it is repeated. */
  const blocks = (cell: Cell): boolean =>
    (cell.manual && isPending(cell)) ||
    (!isNeeded(cell) &&
      cell.freshness.status === "current" &&
      (cell.freshness.outcome === "failed" || cell.freshness.outcome === "skipped"));

  const isNeeded = (cell: Cell): boolean => {
    const known = answers.get(cell.id);

    if (known !== undefined) {
      return known;
    }
    answers.set(cell.id, false);
    const { freshness, residency, cause, errors, parents } = cell;
    const needed =
      !isIdle(cell) &&
      (Freshness.needsRun(freshness, residency) ||
        (freshness.status === "current" &&
          cause !== null &&
          parents !== null &&
          (freshness.outcome === "failed"
            ? caused.has(cause) && !errors.includes(cause)
            : freshness.outcome === "skipped" &&
              passing.has(cause) &&
              !parents.some((id) => {
                const parent = byId.get(id);

                return parent !== undefined && blocks(parent);
              }))));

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
  const above = (cell: Cell, seen: Set<string>): string | undefined => {
    seen.add(cell.id);

    for (const id of cell.parents ?? []) {
      const parent = byId.get(id);

      if (parent === undefined || !isPending(parent)) {
        continue;
      }
      if (parent.manual) {
        return parent.id;
      }
      const found =
        seen.has(parent.id) || free.has(parent.id) ? undefined : above(parent, seen);

      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  };

  for (const cell of byId.values()) {
    const seen = new Set<string>();
    const found = above(cell, seen);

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
