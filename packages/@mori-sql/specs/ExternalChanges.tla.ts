/**
 * How a SQLite document learns what another program commits to its database file, while
 * its own cells read and write the same table.
 *
 * SQLite counts the commits of other connections and says nothing about what they
 * changed. The driver compares the count, hashes the tables in a process of its own, and
 * reports the tables whose hash changed since the last look. The runtime looks once a
 * second and after each cell that changes the database.
 *
 * Each exported action is one step that another program, the poll, or a cell can come
 * between. The session holds one cell at a time, and `watcher` one look at a time.
 *
 * @covers packages/@mori-sql/src/SqliteBackend.ts#open b6c3439becc30e7d
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.readChanges c3d410eb94d91af1
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.account 919d6b1893dc9e85
 * @bounds the table a reader shows, two commits of another program, one writing cell, two reads
 * @omits rows past the hash budget, which count as changed at each look, and what a
 *   writing cell read, which another program can change between its commit and the look
 * @mutation samplesLate settledReaderSawTheFile a look counts the commits before it hashes
 * @mutation dependsLate settledReaderSawTheFile a reader depends on the revision it began with
 * @mutation skipsCommitted settledReaderSawTheFile a look skips the names its cell published alone
 * @module
 */
const variant = "none" as "none" | "samplesLate" | "dependsLate" | "skipsCommitted";

// The table's rows in the file, each change's being new, and SQLite's count of commits.
let file = 0;
let commits = 0;
let others = 0;
// The rows inside the notebook's open transaction, or null without one.
let inside: number | null = null;
let wrote = false;

// `sampled` and `hashes` in SqliteBackend.ts, and the look in progress.
let sampled = 0;
let hash = 0;
let look: "idle" | "counted" | "hashed" = "idle";
let counted = 0;
let hashed = 0;
let skips = false;

// The name's revision, and the reader's result with the revision it depends on.
let revision = 0;
let reader: "idle" | "began" | "read" | "done" = "idle";
let began = 0;
let depends = 0;
let saw = 0;
let reads = 0;

// Another program waits while the notebook's transaction holds the write lock.
export const commitElsewhere = (table: "read" | "other") => {
  if (others === 2 || inside !== null) {
    return;
  }
  others += 1;
  commits += 1;
  if (table === "read") {
    file += 1;
  }
};

const count = () => {
  look = "counted";
  counted = commits;
};

export const poll = () => {
  if (look !== "idle" || sampled === commits) {
    return;
  }
  skips = false;
  count();
};

export const hashTable = () => {
  if (look === "counted") {
    look = "hashed";
    hashed = file;
  }
};

export const report = () => {
  if (look !== "hashed") {
    return;
  }
  if (hashed !== hash && !skips) {
    revision += 1;
  }
  hash = hashed;
  sampled = variant === "samplesLate" ? commits : counted;
  look = "idle";
  skips = false;
};

// A cell opens a transaction and writes the table, and its end publishes the change.
export const write = () => {
  if (wrote || (reader !== "idle" && reader !== "done")) {
    return;
  }
  wrote = true;
  inside = file + 1;
  revision += 1;
};

// A later cell commits, and `account` looks before anything else runs in the session.
export const commit = () => {
  if (inside === null || look !== "idle" || (reader !== "idle" && reader !== "done")) {
    return;
  }
  file = inside;
  commits += 1;
  inside = null;
  skips = variant === "skipsCommitted";
  count();
};

export const beginReader = () => {
  if ((reader !== "idle" && reader !== "done") || skips || reads === 2) {
    return;
  }
  reads += 1;
  reader = "began";
  began = revision;
};

export const readRows = () => {
  if (reader === "began") {
    reader = "read";
    saw = inside ?? file;
  }
};

export const finishReader = () => {
  if (reader === "read") {
    reader = "done";
    depends = variant === "dependsLate" ? revision : began;
  }
};

// Once a look has seen every commit, a reader that is current shows what is stored.
export const settledReaderSawTheFile = () =>
  look !== "idle" ||
  sampled !== commits ||
  reader !== "done" ||
  depends !== revision ||
  saw === (inside ?? file);

export const rest = () => {
  if (look === "idle" && sampled === commits && reader === "done") {
    process.exit();
  }
};
