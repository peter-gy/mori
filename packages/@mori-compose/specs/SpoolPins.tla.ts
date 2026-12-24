/**
 * One blob on the spool that two notebooks of a composite host captured, from the export
 * that wrote it to the last notebook that lets go of it.
 *
 * Equal bytes share one file, which lives while a result or a running attempt pins it.
 * Captures, adoptions, stagings, releases and settlements each take a turn, and anything
 * can come between two turns, such as the deletion of either notebook. A cell relies on
 * reading what its run staged, and a person who deletes a notebook relies on its data
 * leaving the disk.
 *
 * @covers packages/@mori-compose/src/Spool.ts#unpin 8bf8d9d33dcea4d5
 * @covers packages/@mori-compose/src/Spool.ts#adopt 82a8eabd11c79baa
 * @covers packages/@mori-compose/src/Spool.ts#capture f3e3b04e27f595c4
 * @covers packages/@mori-compose/src/Results.ts#clear 2a315f6c79cc098e
 * @covers packages/@mori-compose/src/Results.ts#forget 993c45da8b8bc6a3
 * @bounds two notebooks that capture equal bytes, two attempts each
 * @omits deletions the disk refuses, which every later turn tries again, a host that dies,
 * whose whole directory the next host removes, and the budget
 * @mutation releasesForAll pinnedBlobIsOnDisk a release removes the file although another owner pins it
 * @mutation pinsLater pinnedBlobIsOnDisk an adoption pins the blob in a turn after the one that installed it
 * @mutation keepsUnpinned unpinnedBlobIsGone the last release leaves the file
 * @mutation keepsResults deletedNotebookLeavesNothing a deleted notebook never releases its results
 * @mutation keepsAttempts deletedNotebookLeavesNothing a deleted notebook never settles its running attempt
 * @module
 */
const variant = "none" as
  | "none"
  | "releasesForAll"
  | "pinsLater"
  | "keepsUnpinned"
  | "keepsResults"
  | "keepsAttempts";

type Notebook = "n1" | "n2";
const notebooks: ReadonlyArray<Notebook> = ["n1", "n2"];

// The installed file, and who pins it: a notebook's result, or its running attempt.
let onDisk = false;
const results = new Set<Notebook>();
const stages = new Set<Notebook>();
// The temporary file an export of a notebook wrote and nobody adopted yet.
const temporary = new Set<Notebook>();
// The notebooks whose adoption installed the file and has yet to pin it.
const pinning = new Set<Notebook>();
const attempts = new Map<Notebook, number>([
  ["n1", 0],
  ["n2", 0],
]);
const running = new Set<Notebook>();
const phase = new Map<Notebook, "open" | "settling" | "clearing" | "deleted">([
  ["n1", "open"],
  ["n2", "open"],
]);

const isOpen = (notebook: Notebook) => phase.get(notebook) === "open";

/** unpin(): the file goes with its last pin. */
const letGo = () => {
  if (
    variant !== "keepsUnpinned" &&
    (variant === "releasesForAll" || (results.size === 0 && stages.size === 0))
  ) {
    onDisk = false;
  }
};

/** An admitted attempt stages the blob when a result of the notebook holds it. */
export const begins = (notebook: Notebook) => {
  const count = attempts.get(notebook) ?? 0;
  if (!isOpen(notebook) || running.has(notebook) || count === 2) {
    return;
  }
  attempts.set(notebook, count + 1);
  running.add(notebook);
  if (results.has(notebook)) {
    stages.add(notebook);
  }
};

/** capture(): an export of the attempt writes its temporary file. */
export const captures = (notebook: Notebook) => {
  if (!isOpen(notebook) || !running.has(notebook) || temporary.has(notebook)) {
    return;
  }
  temporary.add(notebook);
};

/** adopt(): one turn installs the file and pins it for the result. */
export const adopts = (notebook: Notebook) => {
  if (!isOpen(notebook) || !temporary.has(notebook)) {
    return;
  }
  temporary.delete(notebook);
  onDisk = true;
  if (variant === "pinsLater") {
    pinning.add(notebook);
  } else {
    results.add(notebook);
  }
};

/** Only the mutation that splits an adoption gets here. */
const pinsNow = (notebook: Notebook) => {
  if (pinning.delete(notebook)) {
    results.add(notebook);
  }
};

const settle = (notebook: Notebook) => {
  running.delete(notebook);
  temporary.delete(notebook);
  if (stages.delete(notebook)) {
    letGo();
  }
};

/** settle(): the attempt ends, completed or cancelled. */
export const settles = (notebook: Notebook) => {
  if (!isOpen(notebook) || !running.has(notebook)) {
    return;
  }
  pinsNow(notebook);
  settle(notebook);
};

const release = (notebook: Notebook) => {
  if (results.delete(notebook)) {
    letGo();
  }
};

/** forget(): retention releases the run whose result holds the blob. */
export const forgets = (notebook: Notebook) => {
  if (!isOpen(notebook) || !results.has(notebook)) {
    return;
  }
  release(notebook);
};

/** The notebook goes away, also while its attempt runs. */
export const deletes = (notebook: Notebook) => {
  if (!isOpen(notebook)) {
    return;
  }
  phase.set(notebook, "settling");
};

/** The coordinator's finalizer: it settles the attempts, then clears the results. */
export const closes = (notebook: Notebook) => {
  const at = phase.get(notebook);
  if (at === "settling") {
    phase.set(notebook, "clearing");
    if (variant !== "keepsAttempts") {
      settle(notebook);
    }
  } else if (at === "clearing") {
    phase.set(notebook, "deleted");
    if (variant !== "keepsResults") {
      release(notebook);
    }
  }
};

/** What the property test compares with the spool, and which commands apply. */
export const observe = () => ({
  onDisk,
  results: notebooks.filter((notebook) => results.has(notebook)),
  stages: notebooks.filter((notebook) => stages.has(notebook)),
  temporary: notebooks.filter((notebook) => temporary.has(notebook)),
  running: notebooks.filter((notebook) => running.has(notebook)),
  open: notebooks.filter(isOpen),
});

// Rules

/** A blob that a result or an attempt pins is on disk. */
export const pinnedBlobIsOnDisk = () =>
  onDisk || (results.size === 0 && stages.size === 0);

/** A blob nothing pins leaves the disk with the turn that released it. */
export const unpinnedBlobIsGone = () =>
  !onDisk || results.size > 0 || stages.size > 0 || pinning.size > 0;

/** A deleted notebook pins nothing, and its exports leave no temporary file. */
export const deletedNotebookLeavesNothing = () =>
  notebooks.every(
    (notebook) =>
      phase.get(notebook) !== "deleted" ||
      (!results.has(notebook) && !stages.has(notebook) && !temporary.has(notebook)),
  );

export const stops = () => {
  if (notebooks.every((notebook) => phase.get(notebook) === "deleted")) {
    process.exit();
  }
};
