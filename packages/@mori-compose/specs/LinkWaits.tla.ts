/**
 * Notebooks of one composite host whose links wait for each other's runs.
 *
 * The wait graph is the shipped code in `src/internal/waits.ts`. Each notebook runs one
 * link that needs a name another notebook binds. `Sources.prepare` joins the waits
 * before it asks the source for anything and leaves them once the source's run has
 * ended. A wait whose source already leads back to its reader is refused, and the
 * refused link fails, which ends its notebook's run and with it the waits on that run.
 *
 * Each action moves one run forward and none moves it back, so a check that finds no
 * state without a next action, other than {@link settled}, shows that every link ends.
 *
 * @covers packages/@mori-compose/src/internal/waits.ts#path f2223a344480b685
 * @covers packages/@mori-compose/src/internal/waits.ts#mark 8b8770515aef4228
 * @covers packages/@mori-compose/src/internal/waits.ts#leave adf64817fa256720
 * @covers packages/@mori-compose/src/Sources.ts#waiting bf1e766c0a5b1767
 * @bounds three notebooks, one link each, any source per link
 * @omits a source that never ends its run, which the reader's patience bounds, and the
 * requests links share, which `SourceRuns` checks
 * @mutation joinsAnyway neverWaitsForItself a wait joins without asking whether its source leads back to it
 * @mutation keepsTheWait waitsMatchLinks a link that stops waiting leaves its wait behind
 * @mutation refusalKeepsRunning deadlock a refused link does not fail, so its notebook's run goes on
 * @module
 */
import * as Waits from "../src/internal/waits.ts";

const variant = "none" as
  | "none"
  | "joinsAnyway"
  | "keepsTheWait"
  | "refusalKeepsRunning";

type Notebook = "a" | "b" | "c";

const notebooks: ReadonlyArray<Notebook> = ["a", "b", "c"];

// Where each notebook's run of its link stands.
const runs = new Map<Notebook, "idle" | "running" | "waiting" | "ended">([
  ["a", "idle"],
  ["b", "idle"],
  ["c", "idle"],
]);
// The notebook each link reads.
const sources = new Map<Notebook, Notebook>();
// The host's waits, as the notebooks share them.
let waits: Waits.Waits = [];

const statusOf = (notebook: Notebook) => runs.get(notebook) ?? "idle";

// A client runs the notebook's link cell.
export const begins = (notebook: Notebook, source: Notebook) => {
  if (statusOf(notebook) !== "idle") {
    return;
  }
  sources.set(notebook, source);
  runs.set(notebook, "running");
};

/** prepare(): enters the wait, then asks the source to run when nobody did. */
export const waitsFor = (notebook: Notebook) => {
  const source = sources.get(notebook);
  if (statusOf(notebook) !== "running" || source === undefined) {
    return;
  }
  const cycle = Waits.path(waits, source, notebook);
  if (cycle === null || variant === "joinsAnyway") {
    waits = [
      ...waits,
      { waiter: notebook, source, label: source, names: ["x"], cycle: null },
    ];
    runs.set(notebook, "waiting");
  } else if (variant !== "refusalKeepsRunning") {
    // The refused link fails, which ends its notebook's run.
    waits = Waits.mark(waits, cycle, "refused");
    runs.set(notebook, "ended");
  }
};

/**
 * The source's run ended, which ends the wait whether or not it bound the name. A source
 * whose link nobody runs is run by the waiting link alone, and waits for nothing.
 */
export const stopsWaiting = (notebook: Notebook) => {
  const source = sources.get(notebook);
  if (
    statusOf(notebook) !== "waiting" ||
    source === undefined ||
    ["running", "waiting"].includes(statusOf(source))
  ) {
    return;
  }
  if (variant !== "keepsTheWait") {
    waits = Waits.leave(waits, notebook);
  }
  runs.set(notebook, "ended");
};

const settled = () =>
  notebooks.every((notebook) => ["idle", "ended"].includes(statusOf(notebook)));

// Rules

/** No notebook waits, through others or itself, for its own run. */
export const neverWaitsForItself = () =>
  waits.every((wait) => Waits.path(waits, wait.source, wait.waiter) === null);

/** The host's waits are those of the links that wait. */
export const waitsMatchLinks = () =>
  notebooks.every(
    (notebook) =>
      (statusOf(notebook) === "waiting") ===
      waits.some((wait) => wait.waiter === notebook),
  );

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
