/**
 * What a cell says beside the rows of a table that it defines and shows. Its result reads
 * as current whatever other cells do to the table, so the output says once the table has
 * changed since, or may have, and takes that back when a rollback undoes the change.
 *
 * The session is the one of `SessionFreshness.tla.ts`, without the readers of the table.
 * The runtime keeps apart what was committed and what the open transaction changed, and
 * tells of both once the cell that wrote ended.
 *
 * Each exported action is one statement of a cell that writes, or its end.
 *
 * @covers packages/@mori-sql/src/internal/bindings.ts#make.apply 2d6ed05107062871
 * @covers packages/@mori-sql/src/internal/bindings.ts#make.publish c6cd1f6c705d14db
 * @covers packages/@mori-sql/src/internal/transaction.ts 954191b914db771b
 * @covers packages/@mori-sql/src/internal/bindings.ts#make.follow 272cd051a51b090d
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.age 7bded024175ab05f
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.publish ecc56c783586f3b9
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.account 9eeb333341a2c76b
 * @covers packages/@mori-sql/src/DuckDbBackend.ts#open.statement 8b2bb62620035b82
 * @covers packages/@mori-sql/src/DuckDbBackend.ts#open.guarded c447b60898f8b0f1
 * @covers packages/@mori-sql/src/DuckDbBackend.ts#open.reading 9c02d16d9464f11e
 * @bounds one table, two changes of its rows, and one savepoint at a time in any number of
 *   transactions
 * @omits changes by other programs, which no rollback takes back. A cell that fails and
 *   rolls back its transaction does so here as `rollback` and `endCell`.
 * @mutation ignoresFailures oldRowsSaySo a statement that fails and keeps rows goes untold
 * @mutation trustsInterrupts oldRowsSaySo an interrupted statement counts as undone
 * @mutation forgetsCancelled oldRowsSaySo a cancelled cell publishes nothing
 * @mutation readsUntold freshRowsSayNothing a client's read that aborts the transaction is told
 * @mutation missesRollback freshRowsSayNothing a rollback forgets no result
 * @mutation missesSavepoint freshRowsSayNothing a return to a savepoint forgets no result
 * @mutation losesSilently oldRowsSaySo a killed session goes untold
 * @mutation agesSilently oldRowsSaySo a cell that shows the table it defines says that its rows are old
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
  | "readsUntold"
  | "missesRollback"
  | "missesSavepoint"
  | "losesSilently"
  | "agesSilently"
  | "keepsTheWord"
  | "tiesToOpen"
  | "trustsLostCommit"
  | "claimsKilled"
  | "definerStaysCurrent";

type Rows = 0 | 1 | 2;

/** What a frame of the engine's transaction goes back to. */
interface Snapshot {
  readonly savepoint: boolean;
  readonly rows: Rows;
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

// The engine's session: the table's rows, and what each open frame restores.
let engine: "none" | "sqlite" | "duckdb" = "none";
let rows: Rows = 0;
let snapshots: ReadonlyArray<Snapshot> = [];
let aborted = false;
let changes = 0;

// `bindings.ts`: the open transaction, and whether what nobody heard of yet is certain.
let transaction: Transaction.Transaction<never, null> = [];
let rewritten: Word = "no";
let uncertain = false;
// What the cell says of the rows it showed at first: what was committed since, and what
// the open transaction changed, which a rollback takes back.
let committed: Word = "no";
let inside: Word = "no";
// Whether a statement got no answer.
let unanswered = false;

let cell: "idle" | "running" = "idle";

// `make.publish` in `bindings.ts`, and `age` in `runtime.ts`.
const publish = () => {
  const told = Transaction.publish(transaction);
  transaction = told.transaction;
  if (variant !== "agesSilently" && variant !== "definerStaysCurrent") {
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
  uncertain = false;
};

// `make.apply` in `bindings.ts`.
const follow = (step: Transaction.Step<never, null>) => {
  transaction = step.transaction;
  if (step.written.length > 0) {
    rewritten = strongest(rewritten, uncertain ? "maybe" : "yes");
  }
  const missed = step.transaction.length > 0 ? "missesSavepoint" : "missesRollback";
  if (step.undone !== null && variant !== missed) {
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
};

const tell = (
  control: Transaction.Control | null,
  outcome: Transaction.Settled["outcome"],
  wrote: ReadonlyArray<"t"> = [],
) => {
  uncertain = uncertain || outcome === "unknown";
  unanswered = unanswered || outcome === "unknown";
  const state = aborted ? "aborted" : snapshots.length > 0 ? "open" : "none";
  follow(Transaction.settle(transaction, { control, outcome, state, wrote }, null));
};

/** Puts the engine back to where the frame at `from` opened. */
const restore = (from: number) => {
  const snapshot = snapshots[from];
  if (snapshot !== undefined) {
    rows = snapshot.rows;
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
  }
};

export const open = (kind: "sqlite" | "duckdb") => {
  if (engine === "none") {
    engine = kind;
  }
};

// A cell that writes the table, whose statements the other actions are.
export const beginCell = () => {
  if (cell === "idle" && engine !== "none") {
    cell = "running";
  }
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
      abort();
      tell(null, "failed");
    }
    return;
  }
  if (fate === "isStopped") {
    tell(null, "unknown", ["t"]);
    return;
  }
  if (changes === 2) {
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
      restore(0);
      tell(null, "failed");
  }
};

export const begin = () => {
  if (cell === "idle" || snapshots.length > 0) {
    return;
  }
  snapshots = [{ savepoint: false, rows }];
  tell({ kind: "begin" }, "succeeded");
};

export const commit = () => {
  if (cell === "idle" || snapshots.length === 0) {
    return;
  }
  // DuckDB answers success for an aborted transaction and keeps nothing.
  const outcome = aborted ? "failed" : "succeeded";
  if (aborted) {
    restore(0);
  } else {
    snapshots = [];
  }
  tell({ kind: "commit" }, outcome);
};

// The interrupt of a COMMIT leaves open whether DuckDB kept the changes.
export const interruptCommit = (kept: boolean) => {
  if (cell === "idle" || engine === "sqlite" || snapshots.length === 0 || aborted) {
    return;
  }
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
  restore(0);
  tell({ kind: "rollback" }, "succeeded");
};

export const savepoint = () => {
  if (cell === "idle" || engine === "duckdb" || snapshots.length !== 1) {
    return;
  }
  snapshots = [...snapshots, { savepoint: true, rows }];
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
  restore(1);
  snapshots = [...snapshots, inner];
  tell({ kind: "rollback-to", name: "s" }, "succeeded");
};

// `account` publishes what the cell's statements left, however it ended.
export const endCell = (outcome: "settled" | "cancelled") => {
  if (cell === "idle") {
    return;
  }
  if (outcome === "settled" || variant !== "forgetsCancelled") {
    publish();
  }
  cell = "idle";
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
  if (running === "change" && landed && (snapshots.length > 0 || changes === 2)) {
    return;
  }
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
    const step = Transaction.lose(transaction, unsettled, null);
    uncertain = uncertain || (step.written.length > 0 && variant !== "claimsKilled");
    follow(step);
  }
  publish();
  cell = "idle";
};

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
