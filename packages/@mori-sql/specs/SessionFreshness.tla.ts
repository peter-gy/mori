/**
 * Which results still hold after the statements of a SQL session: a reader of a table
 * reads as current exactly while the session holds the rows it showed.
 *
 * The session is the engine as SQLite and DuckDB document it: a transaction with
 * savepoints, statements that fail and keep or undo their rows, a DuckDB error that
 * aborts the transaction, and a process that is killed with the session inside it. The
 * driver tells the runtime about each statement, the shipped `internal/transaction.ts`
 * says what it left, and the runtime publishes the changes once the cell ended.
 *
 * Each exported action is one statement, or the end of a cell. A cell of the notebook
 * writes the table over several statements, and the reader is another cell that runs
 * between them.
 *
 * @covers packages/@mori-sql/src/internal/bindings.ts#make.apply 2d6ed05107062871
 * @covers packages/@mori-sql/src/internal/bindings.ts#make.publish c6cd1f6c705d14db
 * @covers packages/@mori-sql/src/internal/transaction.ts 954191b914db771b
 * @covers packages/@mori-sql/src/internal/bindings.ts#make.follow 272cd051a51b090d
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.age 5f9fcc821b5655ca
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.publish ecc56c783586f3b9
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.account 9eeb333341a2c76b
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.discard ae146222d935aa7e
 * @covers packages/@mori-sql/src/DuckDbBackend.ts#open.statement 8b2bb62620035b82
 * @covers packages/@mori-sql/src/DuckDbBackend.ts#open.guarded c447b60898f8b0f1
 * @covers packages/@mori-sql/src/DuckDbBackend.ts#open.reading 9c02d16d9464f11e
 * @covers packages/@mori-sql/src/internal/session.ts#evaluate b48a2eb367e0bbc6
 * @bounds one table and one reader, two changes of its rows, of which the first is
 *   committed before the second one's transaction or, with `--full`, falls anywhere, and
 *   one savepoint at a time in any number of transactions
 * @omits changes by other programs, which `ExternalChanges.tla.ts` describes. How the
 *   drivers know what a statement wrote, which tests check against the engines.
 * @mutation ignoresFailures oldRowsSaySo a statement that fails and keeps rows goes untold
 * @mutation trustsInterrupts oldRowsSaySo an interrupted statement counts as undone
 * @mutation forgetsCancelled oldRowsSaySo a cancelled cell publishes nothing
 * @mutation trustsCommit successMeansKept a COMMIT asks whether the transaction was aborted
 * @mutation readsUntold freshRowsSayNothing a client's read that aborts the transaction is told
 * @mutation rollbackYields failedCellLeavesNoTransaction no interrupt stops a ROLLBACK
 * @mutation missesRollback freshRowsSayNothing a rollback forgets no result
 * @mutation missesSavepoint freshRowsSayNothing a return to a savepoint forgets no result
 * @mutation forgetsPublished currentReaderSawTheRows a rollback leaves the names it changed back as they were
 * @mutation losesSilently oldRowsSaySo a killed session goes untold
 * @mutation bindsUntracked everyViewIsKnown a cell that fails leaks the view it bound
 * @mutation publishesAtOnce undoneScriptOutdatesNothing each statement publishes its changes
 * @mutation leavesOpen failedCellLeavesNoTransaction a cell that fails keeps the transaction it opened
 * @mutation agesSilently oldRowsSaySo a cell that shows the table it defines says that its rows are old
 * @mutation keepsLostCells heldResultHasItsView a rollback forgets the results of the cells inside it
 * @mutation keepsTheWord freshRowsSayNothing a rollback takes back what the cell said of its rows
 * @mutation tiesToOpen oldRowsSaySo a rollback takes back what was committed before its transaction began
 * @mutation trustsLostCommit freshRowsSayNothing a COMMIT nobody answered for leaves what the cell said certain
 * @mutation claimsKilled freshRowsSayNothing the statement a killed session was running counts as done
 * @finding definerStaysCurrent oldRowsSaySo a cell that defines a table reads as current with the rows of its run, since the protocol judges a result by what it read. Only the word beside the rows tells
 * @module
 */
import * as Transaction from "../src/internal/transaction.ts";

const variant = "none" as
  | "none"
  | "ignoresFailures"
  | "trustsInterrupts"
  | "forgetsCancelled"
  | "trustsCommit"
  | "readsUntold"
  | "rollbackYields"
  | "missesRollback"
  | "missesSavepoint"
  | "forgetsPublished"
  | "losesSilently"
  | "bindsUntracked"
  | "publishesAtOnce"
  | "leavesOpen"
  | "agesSilently"
  | "keepsLostCells"
  | "keepsTheWord"
  | "tiesToOpen"
  | "trustsLostCommit"
  | "claimsKilled"
  | "definerStaysCurrent";

const tier = "quick" as "quick" | "full";

type Rows = 0 | 1 | 2;

/** What a frame of the engine's transaction goes back to. */
interface Snapshot {
  readonly savepoint: boolean;
  readonly rows: Rows;
  readonly view: boolean;
}

/**
 * What the engine does with a statement that changes the table. One that is stopped
 * changes nothing, and nobody can tell it from one that is interrupted as it commits.
 */
type Fate =
  | "succeeds"
  | "fails"
  | "keepsRows"
  | "rollsBack"
  | "isInterrupted"
  | "isStopped";

/** Whether the table changed, as far as the runtime can tell. */
type Word = "no" | "maybe" | "yes";
const strongest = (a: Word, b: Word): Word =>
  a === "yes" || b === "yes" ? "yes" : a === "maybe" || b === "maybe" ? "maybe" : "no";

// The engine's session: the table's rows, whether the reader's view exists, and what
// each open frame restores.
let engine: "none" | "sqlite" | "duckdb" = "none";
let rows: Rows = 0;
let view = false;
let snapshots: ReadonlyArray<Snapshot> = [];
let aborted = false;
let changes = 0;

// `bindings.ts`: the open transaction, whose frames remember whether the runtime knew
// the reader's view, and the changes nobody heard of yet.
let transaction: Transaction.Transaction<"reader" | "writer", boolean> = [];
let knowsView = false;
let changed = false;
// The reader's result as clients read it, which a new revision of the table outdates,
// with the rows it showed, and whether the runtime still holds what it bound.
let result: "none" | "current" | "outdated" = "none";
let held = false;
let saw: Rows = 0;
// What the cell that defines the table, and shows it as it was at first, says of its
// rows: what was committed since, and what the open transaction changed, which a rollback
// takes back.
let committed: Word = "no";
let inside: Word = "no";
let rewritten: Word = "no";
let uncertain = false;
let unanswered = false;

// The cell that writes, and whether it opened the transaction that is open.
let cell: "idle" | "running" = "idle";
let opened = false;
// Whether the reader was current as the cell began, and the cell ended no transaction of
// an earlier cell since. Its rows are then the ones the reader saw.
let watching = false;
let outdatedForNothing = false;
let leftOpen = false;
let lostSilently = false;

// Without `--full` the table changes a second time only inside a transaction that began
// after the first change was committed, so a rollback takes back one of the two.
const canChange = () =>
  changes === 0 || (changes === 1 && (tier === "full" || snapshots[0]?.rows === 1));

const readerIsCurrent = () => result === "current";

// `make.publish` in `bindings.ts`.
const publish = () => {
  const told = Transaction.publish(transaction);
  transaction = told.transaction;
  const updated = changed || told.names.length > 0;
  if (result === "current" && updated) {
    result = "outdated";
    saw = 0;
  }
  const says = variant !== "agesSilently" && variant !== "definerStaysCurrent";
  // `age` in runtime.ts.
  if (says) {
    if (variant === "tiesToOpen" && transaction.length > 0 && committed === "no") {
      inside = strongest(inside, rewritten);
    } else {
      committed = strongest(committed, rewritten);
    }
    if (told.names.length > 0) {
      inside = strongest(inside, uncertain ? "maybe" : "yes");
    }
  }
  rewritten = "no";
  changed = false;
  uncertain = false;
};

// `make.apply` in `bindings.ts`.
const follow = (step: Transaction.Step<"reader" | "writer", boolean>) => {
  transaction = step.transaction;
  opened = opened && transaction.length > 0;
  changed = changed || step.written.length > 0;
  if (step.written.length > 0) {
    rewritten = strongest(rewritten, uncertain ? "maybe" : "yes");
  }
  const missed = step.transaction.length > 0 ? "missesSavepoint" : "missesRollback";
  if (step.undone !== null && variant !== missed) {
    knowsView = step.undone.views.includes(true);
    const lost = step.undone.cells.includes("reader") && variant !== "keepsLostCells";
    held = held && !lost;
    changed =
      changed || (step.undone.published.length > 0 && variant !== "forgetsPublished");
    // Part of the change can be in a frame that is still open.
    const kept = transaction.some(
      (frame) => frame.published.length > 0 || frame.unpublished.length > 0,
    );
    if (step.undone.published.length > 0 && inside !== "no") {
      if (!step.undone.certain) {
        inside = variant === "trustsLostCommit" ? inside : "maybe";
      } else if (!kept && variant !== "keepsTheWord") {
        inside = "no";
      }
    }
  }
  if (transaction.length === 0) {
    committed = strongest(committed, inside);
    inside = "no";
  }
  if (variant === "publishesAtOnce") {
    publish();
  }
};

const tell = (
  control: Transaction.Control | null,
  outcome: Transaction.Settled["outcome"],
  wrote: ReadonlyArray<"t"> = [],
) => {
  uncertain = uncertain || outcome === "unknown";
  unanswered = unanswered || outcome === "unknown";
  const state = aborted ? "aborted" : snapshots.length > 0 ? "open" : "none";
  follow(
    Transaction.settle(transaction, { control, outcome, state, wrote }, knowsView),
  );
};

/** Puts the engine back to where the frame at `from` opened. */
const restore = (from: number) => {
  const snapshot = snapshots[from];
  if (snapshot !== undefined) {
    rows = snapshot.rows;
    view = snapshot.view;
    snapshots = snapshots.slice(0, from);
  }
  aborted = false;
};

// An error in DuckDB aborts the transaction. Its changes are lost from here on, though
// it stays open until something ends it.
const abort = () => {
  const [snapshot] = snapshots;
  if (snapshot !== undefined) {
    aborted = true;
    rows = snapshot.rows;
    view = snapshot.view;
  }
};

const undoAll = () => {
  restore(0);
  tell({ kind: "rollback" }, "succeeded");
};

const endCellState = () => {
  cell = "idle";
  opened = false;
  watching = false;
};

// `account`: the runtime publishes what the cell's statements left, however it ended.
const account = () => {
  const undone = watching && rows === saw;
  publish();
  outdatedForNothing = outdatedForNothing || (undone && !readerIsCurrent());
  endCellState();
};

export const open = (kind: "sqlite" | "duckdb") => {
  if (engine === "none") {
    engine = kind;
  }
};

// `execute` reaches the cell that writes, which `evaluate` runs statement by statement.
export const beginCell = () => {
  if (cell === "running" || engine === "none") {
    return;
  }
  cell = "running";
  watching = readerIsCurrent();
};

export const change = (fate: Fate) => {
  if (cell === "idle" || aborted) {
    return;
  }
  // DuckDB undoes a statement that fails. SQLite keeps the rows of an `OR FAIL`, and an
  // `OR ROLLBACK` ends the transaction with the statement.
  if (engine === "duckdb" && (fate === "keepsRows" || fate === "rollsBack")) {
    return;
  }
  // DuckDB can commit a statement and answer the interrupt that came as it did. Killing
  // SQLite takes the session along.
  if (
    (fate === "isInterrupted" || fate === "isStopped") &&
    (engine === "sqlite" || snapshots.length > 0)
  ) {
    return;
  }
  if (fate === "rollsBack" && snapshots.length === 0) {
    return;
  }
  // A statement that fails and undoes itself matters only where it aborts a transaction.
  if (fate === "fails") {
    if (engine === "duckdb" && snapshots.length > 0) {
      watching = watching && opened;
      abort();
      tell(null, "failed");
    }
    return;
  }
  if (fate === "isStopped") {
    watching = false;
    tell(null, "unknown", ["t"]);
    return;
  }
  if (!canChange()) {
    return;
  }
  changes += 1;
  switch (fate) {
    case "succeeds":
      rows = changes === 1 ? 1 : 2;
      tell(null, "succeeded", ["t"]);
      return;
    case "keepsRows":
      rows = changes === 1 ? 1 : 2;
      tell(null, "failed", variant === "ignoresFailures" ? [] : ["t"]);
      return;
    case "isInterrupted":
      rows = changes === 1 ? 1 : 2;
      tell(null, "unknown", variant === "trustsInterrupts" ? [] : ["t"]);
      return;
    case "rollsBack":
      watching = watching && opened;
      restore(0);
      tell(null, "failed");
  }
};

export const begin = () => {
  if (cell === "idle" || snapshots.length > 0) {
    return;
  }
  opened = true;
  snapshots = [{ savepoint: false, rows, view }];
  tell({ kind: "begin" }, "succeeded");
};

export const commit = () => {
  if (cell === "idle" || snapshots.length === 0) {
    return;
  }
  watching = watching && opened;
  // DuckDB answers success for an aborted transaction and keeps nothing.
  const lost = aborted;
  const outcome = lost && variant !== "trustsCommit" ? "failed" : "succeeded";
  if (lost) {
    restore(0);
  } else {
    snapshots = [];
  }
  lostSilently = lostSilently || (lost && outcome === "succeeded");
  tell({ kind: "commit" }, outcome);
};

// The interrupt of a COMMIT leaves open whether DuckDB kept the changes.
export const interruptCommit = (kept: boolean) => {
  if (cell === "idle" || engine === "sqlite" || snapshots.length === 0 || aborted) {
    return;
  }
  watching = false;
  if (kept) {
    snapshots = [];
  } else {
    restore(0);
  }
  tell({ kind: "commit" }, "unknown");
};

// A client reads a value or a page of a view between the cells, and the read fails. No
// cell ends then, so the driver's word is published at once. A client that leaves its
// read interrupts nothing.
export const failRead = () => {
  if (cell === "running" || engine !== "duckdb" || snapshots.length === 0 || aborted) {
    return;
  }
  abort();
  if (variant !== "readsUntold") {
    tell(null, "failed");
    publish();
  }
};

export const rollback = () => {
  if (cell === "idle" || snapshots.length === 0) {
    return;
  }
  watching = watching && opened;
  undoAll();
};

export const savepoint = () => {
  if (cell === "idle" || engine === "duckdb" || snapshots.length !== 1) {
    return;
  }
  snapshots = [...snapshots, { savepoint: true, rows, view }];
  tell({ kind: "savepoint", name: "s" }, "succeeded");
};

export const release = () => {
  if (cell === "idle" || snapshots.length !== 2) {
    return;
  }
  snapshots = snapshots.slice(0, 1);
  tell({ kind: "release", name: "s" }, "succeeded");
};

export const rollbackTo = () => {
  const inner = snapshots[1];
  if (cell === "idle" || inner === undefined) {
    return;
  }
  watching = watching && opened;
  restore(1);
  snapshots = [...snapshots, inner];
  tell({ kind: "rollback-to", name: "s" }, "succeeded");
};

// The cell ends. `evaluate` rolls back the transaction a failed or cancelled cell opened.
export const endCell = (
  outcome: "succeeded" | "failed" | "cancelled",
  interruptedAgain: boolean,
) => {
  if (cell === "idle") {
    return;
  }
  if (outcome !== "succeeded" && transaction.length > 0 && opened) {
    // Someone presses Interrupt again while the ROLLBACK runs.
    const stops = interruptedAgain && variant === "rollbackYields";
    if (variant !== "leavesOpen" && !stops) {
      undoAll();
    }
    leftOpen = leftOpen || snapshots.length > 0;
  }
  if (outcome === "cancelled" && variant === "forgetsCancelled") {
    endCellState();
    return;
  }
  account();
  if (outcome === "succeeded") {
    transaction = Transaction.succeed(transaction, "writer");
  }
};

// Interrupting SQLite kills the session's process. The database may hold the effect of
// the statement it was running, whose answer never came, also in a scratch database,
// which is a file of its own.
export const kill = (running: "nothing" | "change" | "commit", landed: boolean) => {
  if (cell === "idle" || engine === "duckdb" || (running === "nothing" && landed)) {
    return;
  }
  if (running === "commit" && snapshots.length === 0) {
    return;
  }
  // A change inside a transaction cannot outlive it.
  if (running === "change" && landed && (snapshots.length > 0 || !canChange())) {
    return;
  }
  watching = false;
  const kept = rows;
  restore(0);
  if (running === "commit" && landed) {
    rows = kept;
  }
  if (running === "change" && landed) {
    changes += 1;
    rows = changes === 1 ? 1 : 2;
  }
  if (variant !== "losesSilently") {
    const unsettled =
      running === "nothing"
        ? null
        : running === "commit"
          ? ({ control: { kind: "commit" }, wrote: [] } as const)
          : ({ control: null, wrote: ["t"] } as const);
    unanswered = unanswered || unsettled !== null;
    const step = Transaction.lose(transaction, unsettled, knowsView);
    uncertain = uncertain || (step.written.length > 0 && variant !== "claimsKilled");
    follow(step);
  }
  account();
};

// The reader runs between the cells: `discard` drops its old view, and it binds a new
// one before anything can fail.
export const read = (succeeds: boolean) => {
  if (
    cell === "running" ||
    engine === "none" ||
    aborted ||
    (succeeds && held && readerIsCurrent())
  ) {
    return;
  }
  result = "none";
  held = false;
  saw = 0;
  view = true;
  knowsView = succeeds || variant !== "bindsUntracked";
  if (!succeeds) {
    return;
  }
  result = "current";
  held = true;
  saw = rows;
  transaction = Transaction.succeed(transaction, "reader");
};

export const currentReaderSawTheRows = () =>
  cell === "running" || !readerIsCurrent() || saw === rows;

export const oldRowsSaySo = () =>
  cell === "running" || committed !== "no" || inside !== "no" || rows === 0;

// Rows that are those of the table say nothing. They may say that the table may have
// changed once nobody answered for a statement.
export const freshRowsSayNothing = () => {
  const word = strongest(committed, inside);
  return (
    cell === "running" ||
    rows !== 0 ||
    word === "no" ||
    (word === "maybe" && unanswered)
  );
};

// The runtime reruns no cell whose result it holds, so what the cell bound has to exist.
export const heldResultHasItsView = () =>
  cell === "running" || !readerIsCurrent() || !held || view;

// A view the runtime does not know of would answer for its name after its cell left.
export const everyViewIsKnown = () => !view || knowsView;

// A script that changed nothing in the end leaves the results it found alone.
export const undoneScriptOutdatesNothing = () => !outdatedForNothing;

export const failedCellLeavesNoTransaction = () => !leftOpen;

// A COMMIT that lost its transaction's changes does not succeed.
export const successMeansKept = () => !lostSilently;
