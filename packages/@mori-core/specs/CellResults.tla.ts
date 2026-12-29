/**
 * What a cell leaves behind while people delete it and bring it back during runs: the
 * executions and variables the stream shows, and the results the engine reuses.
 *
 * Two owners keep results. `Executions` holds what the stream shows, and drops a cell's
 * result as an edit deletes the cell. The engine holds a `Graph.Results`, which says what
 * a run may reuse, and learns of a deletion from the documents that runs and analyses
 * bring. They have to agree, or a run reuses a value no client can see and its result
 * reads stale for good.
 *
 * Cell `a` binds `x` and cell `b` reads it. A run keeps the document it was accepted
 * with, whatever is edited since. The engine's side is the shipped `Graph.ts`, whose
 * `plan`, `Results.release` and `Results.prune` the actions call.
 *
 * @covers packages/@mori-core/src/internal/executions.ts#plan a5b123f4e55b845f
 * @covers packages/@mori-core/src/internal/executions.ts#removeCell 310e840386d3f38d
 * @covers packages/@mori-core/src/internal/executions.ts#bind cfc7f1e0c38493eb
 * @covers packages/@mori-core/src/internal/executions.ts##settle 3481a05b5b428432
 * @covers packages/@mori-core/src/internal/cells.ts#runCells b7a2997d4a29316a
 * @covers packages/@mori-core/src/internal/cells.ts#prune ff0d082ff331e7f8
 * @covers packages/@mori-core/src/Graph.ts#Results 79740f5ce6b097e4
 * @covers packages/@mori-core/src/Graph.ts#currency c923c465c49cab56
 * @covers packages/@mori-core/src/Graph.ts#plan 046ab1bf77e7f8b9
 * @covers packages/@mori-core/src/Document.ts#commit 65f95975de539705
 * @bounds two cells, two runs, one deletion of `a` and one undo of it
 * @omits failed and skipped cells and `lazy` runs, which release results the same way, and the result a rerun replaces, which stays only until the rerun completes
 * @omits a run that takes over a trial, whose names `CellTrial` follows
 * @omits ancestors that an engine keeps out of a run through `joins`, and manual cells that no run names, whose results stay as they were
 * @omits how a run reads its document again after an import, which can change what its cells read but neither the cells it planned nor the results it released, and what clients see of that, which `Readings` checks
 * @mutation forgetsDeletions noResultOutlivesItsCell plan() retains a result for a cell deleted since the run was accepted
 * @mutation sameCellAgain engineReusesOnlyWhatTheStreamShows an undo brings a cell back with the `created` it had
 * @mutation prunesByAnalysis undeletedCellKeepsItsResult a run does not say which revision it came with, so an older analysis prunes what it bound
 * @mutation skipsPrune deletedNamesLeaveTheNamespace the engine does not prune once a run let go of the namespace
 * @module
 */
import type * as Document from "../src/Document.ts";
import * as Graph from "../src/Graph.ts";

const variant = "none" as
  | "none"
  | "forgetsDeletions"
  | "sameCellAgain"
  | "prunesByAnalysis"
  | "skipsPrune";

type Id = "a" | "b";

/** The document: the version at which `a` was created, or 0 while it is deleted. */
interface Revision {
  readonly version: number;
  readonly a: number;
}

interface Run {
  readonly id: "r1" | "r2";
  readonly target: Id;
  readonly document: Revision;
  /** The cells the run evaluates, in order, or null until the engine planned it. */
  readonly planned: ReadonlyArray<Id> | null;
  /** How many of them it evaluated. */
  readonly evaluated: number;
  /** `TrackedRun.deleted`: whether `a` was deleted since the run was accepted. */
  readonly deleted: boolean;
}

// What `Graph` reads of a document and its analysis.
const cellOf = (id: Id, created: number): Document.Cell => ({
  // @ts-expect-error SAFETY: only the protocol's schemas make a branded id.
  id,
  code: id,
  name: "_",
  config: { column: null, disabled: false, hide_code: false, expand_output: false },
  // @ts-expect-error SAFETY: as above.
  etag: id,
  // @ts-expect-error SAFETY: as above.
  code_fingerprint: id,
  version: created,
  created,
});

const stateOf = ({ version, a }: Revision): Document.State => {
  return {
    // @ts-expect-error SAFETY: as above.
    notebookId: "n1",
    cells: new Map<string, Document.Cell>(
      a === 0
        ? [["b", cellOf("b", 1)]]
        : [
            ["a", cellOf("a", variant === "sameCellAgain" ? 1 : a)],
            ["b", cellOf("b", 1)],
          ],
    ),
    version,
  };
};
const graphOf = ({ a }: Revision): Graph.Graph => {
  const b = { defs: [], refs: ["x"], diagnostics: [] };
  const sources = new Map();

  return a === 0
    ? { sources, cells: { b: { ...b, parents: [] } } }
    : {
        sources,
        cells: {
          a: { defs: ["x"], refs: [], parents: [], diagnostics: [] },
          // @ts-expect-error SAFETY: as above, for the parent's id.
          b: { ...b, parents: ["a"] },
        },
      };
};

let document: Revision = { version: 1, a: 1 };
let deleted = false;
let undone = false;
// The runs the notebook accepted and has not ended, the engine's first.
let runs: ReadonlyArray<Run> = [];
let accepted = 0;

// The engine: `results`, and `committed`, the latest revision a run or analysis brought.
const results = new Graph.Results();
let committed: Revision = { version: 1, a: 1 };

// The stream: which execution each cell shows, what every shown execution's cell was as
// its run was accepted, and the execution that binds `x`.
const cells = new Map<Id, string>();
const executions = new Map<string, { readonly cell: Id; readonly created: number }>();
let x = "unbound";
// Whether the last execution of `a` since it was created succeeded, for the rules.
let ran = false;

const removeExecution = (id: string) => {
  executions.delete(id);
  if (x === id) {
    x = "unbound";
  }
};

// Results.prune in `prune`, whose VariableUnbound reports unbind the stream's names.
const prune = (revision: Revision) => {
  if (results.prune(stateOf(revision), graphOf(revision)).includes("x")) {
    x = "unbound";
  }
};

const seen = (revision: Revision) => {
  if (revision.version > committed.version) {
    committed = revision;
  }
};

// Notebook.runCells: a run is accepted with the document as it is.
export const accept = (target: Id) => {
  if (accepted === 2 || (target === "a" && document.a === 0)) {
    return;
  }
  accepted += 1;
  runs = [
    ...runs,
    {
      id: accepted === 1 ? "r1" : "r2",
      target,
      document,
      planned: null,
      evaluated: 0,
      deleted: false,
    },
  ];
};

// runCells: the engine plans the run, and `Executions.plan` publishes its executions.
// Nothing yields between them that an edit could use.
export const plan = () => {
  const [run, ...later] = runs;
  if (run === undefined || run.planned !== null) {
    return;
  }
  const state = stateOf(run.document);
  const graph = graphOf(run.document);
  if (variant !== "prunesByAnalysis") {
    seen(run.document);
  }
  prune(run.document);
  const planned = Graph.plan(
    // @ts-expect-error SAFETY: as above.
    { document: state, cellIds: [run.target] },
    graph,
    results,
    "autorun",
  ).cells.map((cell): Id => (cell.id === "a" ? "a" : "b"));
  results.release(new Set(planned));
  ran = ran && !planned.includes("a");
  for (const cell of planned) {
    const id = `${run.id}-${cell}`;
    const shown = !(cell === "a" && run.deleted) || variant === "forgetsDeletions";
    const previous = cells.get(cell);
    if (shown && previous !== undefined) {
      removeExecution(previous);
    }
    if (shown) {
      cells.set(cell, id);
    }
    executions.set(id, { cell, created: cell === "a" ? run.document.a : 1 });
  }
  runs = [{ ...run, planned }, ...later];
};

// evaluate: the next cell succeeds, and `a` binds `x` on both sides.
export const evaluate = () => {
  const [run, ...later] = runs;
  const next = run?.planned?.[run.evaluated];
  if (run === undefined || next === undefined) {
    return;
  }
  const cell = stateOf(run.document).cells.get(next);
  if (cell === undefined) {
    return;
  }
  const id = `${run.id}-${next}`;
  if (next === "a") {
    // @ts-expect-error SAFETY: as above.
    results.bind("x", cell, id);
    if (cells.get("a") === id) {
      x = id;
    }
    ran = ran || run.document.a === document.a;
  }
  results.succeed(cell, results.inputs(next === "a" ? [] : ["x"]));
  runs = [{ ...run, evaluated: run.evaluated + 1 }, ...later];
};

// RunDone, after the last cell or a cancellation: `#settle` drops what no cell retains,
// and the runner's `released` prunes by the latest revision the engine knows.
export const end = () => {
  const [run, ...later] = runs;
  if (run === undefined || run.planned === null) {
    return;
  }
  for (const [id, { cell }] of executions) {
    if (cells.get(cell) !== id) {
      removeExecution(id);
    }
  }
  if (variant !== "skipsPrune") {
    prune(committed);
  }
  runs = later;
};

// publishChanged: the edit removes the cell and its completed result.
export const deleteCell = () => {
  if (deleted) {
    return;
  }
  deleted = true;
  ran = false;
  document = { version: document.version + 1, a: 0 };
  runs = runs.map((run) => ({ ...run, deleted: true }));
  const current = cells.get("a");
  cells.delete("a");
  const [active] = runs;
  const running =
    active?.planned !== null &&
    active !== undefined &&
    current === `${active.id}-a` &&
    active.evaluated === 0;
  if (current !== undefined && !running) {
    removeExecution(current);
  }
};

export const undo = () => {
  if (!deleted || undone) {
    return;
  }
  undone = true;
  document = { version: document.version + 1, a: document.version + 1 };
};

// analyze: the engine hears of the current revision, and prunes unless a run is active.
export const analyze = () => {
  if (committed.version === document.version) {
    return;
  }
  seen(document);
  if (runs[0]?.planned === null || runs.length === 0) {
    prune(committed);
  }
};

const quiet = () => runs.length === 0;

// Rules

/** Once no run is under way, every result on the stream belongs to a cell there is. */
export const noResultOutlivesItsCell = () =>
  !quiet() ||
  [...executions.values()].every(
    ({ cell, created }) => cell === "b" || created === document.a,
  );

/** The next run reuses the result of `a` only while clients see the value it bound. */
export const engineReusesOnlyWhatTheStreamShows = () => {
  if (!quiet() || document.a === 0) {
    return true;
  }
  const reuses = results.currency(stateOf(document), graphOf(document))("a");

  return !reuses || results.revision("x")?.execution_id === x;
};

/** A cell whose last execution succeeded keeps what it bound until it is deleted. */
export const undeletedCellKeepsItsResult = () =>
  !quiet() || !ran || (cells.has("a") && x === cells.get("a"));

/** Once the engine knows the document and no run needs them, deleted names are gone. */
export const deletedNamesLeaveTheNamespace = () =>
  !quiet() ||
  document.a !== 0 ||
  committed.version !== document.version ||
  results.revision("x") === undefined;

export const stops = () => {
  if (quiet()) {
    process.exit();
  }
};
