/**
 * One blob on the spool that two notebooks of a composite host hold, from the read that
 * brought it to the last notebook that lets go of it.
 *
 * Equal bytes share one file, which lives while a result or a running attempt pins it.
 * Keeping a value, stagings, releases and settlements each take a turn, and anything
 * can come between two turns, such as the deletion of either notebook. A cell relies on
 * reading what its run staged, and a person who deletes a notebook relies on its data
 * leaving the disk.
 *
 * @covers packages/@mori-compose/src/Spool.ts#unpin 8bf8d9d33dcea4d5
 * @covers packages/@mori-compose/src/Spool.ts#keep f9c96e8f880a9881
 * @covers packages/@mori-compose/src/Spool.ts#serial 37e63235230e331a
 * @covers packages/@mori-compose/src/Coordinator.ts#make.trim 1fd0943702ae1bba
 * @covers packages/@mori-compose/src/Results.ts#supersede 4b09f59a7b20317d
 * @covers packages/@mori-compose/src/Coordinator.ts#make.take 6a8f8a10f9dd3885
 * @covers packages/@mori-compose/src/Results.ts#clear f4c5bad5863b60e1
 * @covers packages/@mori-compose/src/Results.ts#forget 993c45da8b8bc6a3
 * @bounds two notebooks that hold equal values, two attempts each
 * @omits deletions the disk refuses, which every later turn tries again, a host that dies,
 * whose whole directory the next host removes, and the budget
 * @mutation releasesForAll pinnedBlobIsOnDisk a release removes the file although another owner pins it
 * @mutation pinsLater pinnedBlobIsOnDisk keeping a value pins the blob in the turn that installs it
 * @mutation overtakes deletedNotebookLeavesNothing a release waits for the turns that were asked for before it
 * @mutation trimsChosen chosenBlobIsOnDisk a newer value releases the older one that a segment chose and has yet to stage
 * @mutation keepsUnpinned unpinnedBlobIsGone the last release leaves the file
 * @mutation keepsResults deletedNotebookLeavesNothing a deleted notebook never releases its results
 * @mutation keepsAttempts deletedNotebookLeavesNothing a deleted notebook never settles its running attempt
 * @module
 */
const variant = "none" as
  | "none"
  | "releasesForAll"
  | "pinsLater"
  | "overtakes"
  | "trimsChosen"
  | "keepsUnpinned"
  | "keepsResults"
  | "keepsAttempts";

type Notebook = "n1" | "n2";
const notebooks: ReadonlyArray<Notebook> = ["n1", "n2"];

// The installed file, and who pins it: a notebook's result, or its running attempt.
let onDisk = false;
const results = new Set<Notebook>();
const stages = new Set<Notebook>();
// The notebooks with a segment that chose the blob and has yet to stage it.
const chosen = new Set<Notebook>();
// The notebooks that asked the spool to keep a value they read, before its turn came.
const asked = new Set<Notebook>();
// The notebooks that installed the file and have yet to pin it.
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

/** evaluate(): a segment chooses what its cells read, before its engine is open. */
export const chooses = (notebook: Notebook) => {
  if (!isOpen(notebook) || running.has(notebook) || !results.has(notebook)) {
    return;
  }
  chosen.add(notebook);
};

/** An admitted attempt stages the blob when a result of the notebook holds it. */
export const begins = (notebook: Notebook) => {
  const count = attempts.get(notebook) ?? 0;
  if (!isOpen(notebook) || running.has(notebook) || count === 2) {
    return;
  }
  attempts.set(notebook, count + 1);
  pinsNow(notebook);
  running.add(notebook);
  if (results.has(notebook)) {
    stages.add(notebook);
  }
  chosen.delete(notebook);
};

/** take(): a run read a value from its engine and asks the spool to keep it. */
export const asks = (notebook: Notebook) => {
  if (!isOpen(notebook) || asked.has(notebook) || results.has(notebook)) {
    return;
  }
  pinsNow(notebook);
  asked.add(notebook);
};

/**
 * keep(): one turn installs the file and pins it for the result. It comes although the run
 * was cancelled or its notebook is on its way out meanwhile.
 */
export const keeps = (notebook: Notebook) => {
  if (!asked.delete(notebook)) {
    return;
  }
  onDisk = true;
  if (variant === "pinsLater") {
    pinning.add(notebook);
  } else {
    results.add(notebook);
  }
};

/** Only the mutation that splits the turn gets here. */
const pinsNow = (notebook: Notebook) => {
  if (pinning.delete(notebook)) {
    results.add(notebook);
  }
};

const settle = (notebook: Notebook) => {
  chosen.delete(notebook);
  running.delete(notebook);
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

/** trim(): a newer value of the name was kept, which releases this older one. */
export const trims = (notebook: Notebook) => {
  if (!isOpen(notebook) || (chosen.has(notebook) && variant !== "trimsChosen")) {
    return;
  }
  release(notebook);
};

/**
 * forget(): retention releases the run whose result holds the blob. A name that a segment
 * under way reads holds a revision of that run, which keeps it.
 */
export const forgets = (notebook: Notebook) => {
  if (!isOpen(notebook) || !results.has(notebook) || chosen.has(notebook)) {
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
    // Turns run in the order they were asked for, so the release comes last.
    if (asked.has(notebook) && variant !== "overtakes") {
      return;
    }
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
  running: notebooks.filter((notebook) => running.has(notebook)),
  open: notebooks.filter(isOpen),
});

// Rules

/** A blob that a result or an attempt pins is on disk. */
export const pinnedBlobIsOnDisk = () =>
  onDisk || (results.size === 0 && stages.size === 0);

/** What a segment chose is there when it stages it. */
export const chosenBlobIsOnDisk = () => onDisk || chosen.size === 0;

/** A blob nothing pins leaves the disk with the turn that released it. */
export const unpinnedBlobIsGone = () =>
  !onDisk || results.size > 0 || stages.size > 0 || pinning.size > 0;

/** A deleted notebook pins nothing. */
export const deletedNotebookLeavesNothing = () =>
  notebooks.every(
    (notebook) =>
      phase.get(notebook) !== "deleted" ||
      (!results.has(notebook) && !stages.has(notebook)),
  );

export const stops = () => {
  if (notebooks.every((notebook) => phase.get(notebook) === "deleted")) {
    process.exit();
  }
};
