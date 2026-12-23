/**
 * Which of a composite host's notebooks wait for which, so two that link each other
 * never both wait.
 *
 * A link that needs its source to run, or to finish a run, joins the waits before it asks
 * the source and leaves them when it stops waiting. A wait whose source already leads
 * back to its waiter by {@link path} must not join, since the source cannot finish while
 * it waits, through others or itself, for the notebook that asks. That link fails, which
 * lets the others end. Each wait of the cycle keeps the explanation, for a link whose
 * source then ends without binding what it waited for.
 *
 * The module imports nothing, so `specs/LinkWaits.tla.ts` checks this code.
 *
 * @module
 */

/** One notebook waiting for another to bind names. */
export interface Wait {
  readonly waiter: string;
  readonly source: string;
  /** How people know the source, such as its file name. */
  readonly label: string;
  /** The names the waiter needs from the source. */
  readonly names: ReadonlyArray<string>;
  /** Why the source could not run its own links, once a refusal said so. */
  readonly cycle: string | null;
}

/** The waits of one host at one moment. */
export type Waits = ReadonlyArray<Wait>;

/**
 * The waits that lead from notebook `from` to notebook `to`, or null when none do. None
 * are needed from a notebook to itself. A notebook runs one link at a time, so it holds
 * at most one wait, and a path has at most as many steps as there are waits.
 */
export function path(
  waits: Waits,
  from: string,
  to: string,
): ReadonlyArray<Wait> | null {
  const steps: Array<Wait> = [];
  let at = from;

  for (const _ of waits) {
    const next = at === to ? undefined : waits.find((wait) => wait.waiter === at);

    if (next !== undefined) {
      steps.push(next);
      at = next.source;
    }
  }

  return at === to ? steps : null;
}

/** Says which notebook waits for which around a cycle, and what to run first. */
export function explain(asked: Wait, others: ReadonlyArray<Wait>): string {
  const first = `Run the cell that binds ${asked.names.join(", ")} in ${asked.label} first.`;

  if (others.length === 0) {
    return `${asked.label} waits for ${asked.names.join(", ")} from itself. ${first}`;
  }

  const cycle = [asked, ...others];
  const steps = cycle.map((wait, index) => {
    const waiter = cycle[(index + cycle.length - 1) % cycle.length]?.label;

    return `${waiter} waits for ${wait.names.join(", ")} from ${wait.label}`;
  });

  return `${steps.slice(0, -1).join(", ")}, and ${steps.at(-1)}, so none of them can finish. ${first}`;
}

/** Tells each wait of `cycle` why the wait that would have closed it was refused. */
export const mark = (waits: Waits, cycle: ReadonlyArray<Wait>, why: string): Waits =>
  waits.map((held) => (cycle.includes(held) ? { ...held, cycle: why } : held));

/** The waits without the one `waiter` holds. */
export const leave = (waits: Waits, waiter: string): Waits =>
  waits.filter((wait) => wait.waiter !== waiter);
