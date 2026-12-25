/**
 * How a SQLite document learns what another program commits to its database file, while
 * its own cells read and write the same file.
 *
 * SQLite counts commits and says nothing about what they changed. The analysis
 * connection counts everyone's, and the session's connection counts those of others
 * alone. A check that finds new commits hashes the tables its own cells wrote and then
 * borrows the session for a moment. If the session saw no commit of others, the cells
 * have told of their changes already. Otherwise the check compares the hash of every
 * table, and a table too large to hash counts as changed.
 *
 * Each exported action is one step that another program, a check, or a cell can come
 * between. The session holds one cell at a time, and `sampling` one check at a time.
 *
 * @covers packages/@mori-sql/src/SqliteBackend.ts#watchCommits 9d6e1c01d98a7a9f
 * @covers packages/@mori-sql/src/SqliteBackend.ts#open 10d643d03818a1e5
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.readChanges 6f6ab51373e258e5
 * @covers packages/@mori-sql/src/internal/runtime.ts#makeRuntime.account 9eeb333341a2c76b
 * @bounds the table a reader shows and another one, two commits of another program, one of the
 *   notebook or two with `--full`, a standing result and one more read
 * @omits what a writing cell read, which another program can change between its commit
 *   and the check, and a session that ends, after which nobody knows whose commits it saw
 * @mutation samplesLate settledReaderSawTheFile a check counts the commits before it hashes
 * @mutation dependsLate settledReaderSawTheFile a reader depends on the revision it began with
 * @mutation asksFirst settledReaderSawTheFile the session is asked after the tables were hashed
 * @mutation trustsLateBaseline settledReaderSawTheFile the session's count is compared only from a moment without unseen commits
 * @mutation ignoresSession ownCommitsOutdateNothing the notebook's commits are told from others'
 * @mutation forgetsBeside othersOutdateWhatTheyChanged a cell's commit beside a check is left to the next one
 * @mutation hashesNothing othersOutdateWhatTheyChanged a small table counts as changed only when its hash did
 * @finding largeTable othersOutdateWhatTheyChanged a table past 4,096 rows is not hashed, so any commit of another program outdates its readers
 * @module
 */
const variant = "none" as
  | "none"
  | "samplesLate"
  | "dependsLate"
  | "asksFirst"
  | "trustsLateBaseline"
  | "ignoresSession"
  | "forgetsBeside"
  | "hashesNothing"
  | "largeTable";

const tier = "quick" as "quick" | "full";
const mostOurs = tier === "full" ? 2 : 1;

type Table = "read" | "other";

// The table's rows in the file, each change's being new, and the commits so far: all of
// them, as the analysis connection counts, and those of others, as the session does.
let rows = 0;
let commits = 0;
let others = 0;
let ours = 0;
// Whether the table is too large to hash, and what other programs committed since the
// last check: anything, and a change of the table that is read.
let size: "unknown" | "small" | "large" = "unknown";
let committedElsewhere = false;
let changedElsewhere = false;

// `watchCommits`, and the hash of the table at the last check.
let sampled = 0;
let baseline: number | null = 0;
let own = false;
let hash = 0;

// The check in progress.
let check: "idle" | "counted" | "hashed" | "compared" = "idle";
let counted = 0;
let since = 0;
let hashed = 0;
let asked: number | null = null;

// Who holds the session, and whether its cell changed the table.
let session: "free" | "writer" | "reader" = "free";
let unpublished = false;

// The reader's result, which a new revision of the table outdates, also one that comes
// while the reader still runs.
let reader: "done" | "began" | "read" = "done";
let current = true;
let outdatedMeanwhile = false;
let saw = 0;
let reads = 0;

const revise = () => {
  current = false;
  outdatedMeanwhile = reader !== "done";
};

let blamedOurselves = false;
let blamedForNothing = false;

export const open = (table: "small" | "large") => {
  if (size === "unknown") {
    size = table;
  }
};

export const commitElsewhere = (table: Table) => {
  if (others === 2 || size === "unknown") {
    return;
  }
  others += 1;
  commits += 1;
  committedElsewhere = true;
  if (table === "read") {
    rows += 1;
    changedElsewhere = true;
  }
};

export const commitOwn = (table: Table) => {
  if (session === "reader" || ours === mostOurs || size === "unknown") {
    return;
  }
  session = "writer";
  ours += 1;
  commits += 1;
  own = true;
  if (table === "read") {
    rows += 1;
    unpublished = true;
  }
};

export const endWriter = () => {
  if (session !== "writer") {
    return;
  }
  session = "free";
  if (unpublished) {
    revise();
    unpublished = false;
  }
};

export const count = () => {
  if (check !== "idle" || sampled === commits) {
    return;
  }
  check = "counted";
  counted = commits;
  since = ours;
  asked = variant === "asksFirst" && session === "free" ? others : null;
};

export const hashTables = () => {
  if (check === "counted") {
    check = "hashed";
    hashed = rows;
  }
};

const finishCheck = () => {
  check = "idle";
  counted = 0;
  since = 0;
  hashed = 0;
  asked = null;
};

const sample = () => {
  sampled = variant === "samplesLate" ? commits : counted;
  hash = hashed;
  if (ours === since || variant === "forgetsBeside") {
    own = false;
  }
};

export const compare = () => {
  if (check !== "hashed") {
    return;
  }
  if (own) {
    if (session !== "free") {
      // The commits wait for a check that can ask.
      finishCheck();
      return;
    }
    const seen = asked ?? others;
    if (baseline !== null && seen === baseline && variant !== "ignoresSession") {
      sample();
      finishCheck();
      return;
    }
  }
  const counts = size === "large" || variant === "hashesNothing";
  if (hashed !== hash || counts) {
    revise();
    blamedOurselves = blamedOurselves || (baseline !== null && !committedElsewhere);
    const excused = size === "large" && variant !== "largeTable";
    blamedForNothing = blamedForNothing || (!changedElsewhere && !own && !excused);
  }
  if (commits === counted) {
    committedElsewhere = false;
    changedElsewhere = false;
  }
  sample();
  check = "compared";
};

// The check asks the session once more, for the next one to compare with.
export const rebase = () => {
  if (check !== "compared") {
    return;
  }
  const quiet = commits === sampled || variant === "trustsLateBaseline";
  baseline = session === "free" && quiet ? others : null;
  finishCheck();
};

export const beginReader = () => {
  if (session !== "free" || reads === 1 || size === "unknown") {
    return;
  }
  reads += 1;
  session = "reader";
  reader = "began";
  current = false;
};

export const readRows = () => {
  if (reader === "began") {
    reader = "read";
    saw = rows;
  }
};

export const finishReader = () => {
  if (reader === "read") {
    reader = "done";
    session = "free";
    current = !outdatedMeanwhile || variant === "dependsLate";
    outdatedMeanwhile = false;
  }
};

// Once a check has seen every commit, a reader that is current shows what is stored.
export const settledReaderSawTheFile = () =>
  check !== "idle" ||
  sampled !== commits ||
  session !== "free" ||
  !current ||
  saw === rows;

// A check never outdates the readers of a table for the notebook's own commits, which
// told of what they changed.
export const ownCommitsOutdateNothing = () => !blamedOurselves;

export const othersOutdateWhatTheyChanged = () => !blamedForNothing;

export const rest = () => {
  if (
    check === "idle" &&
    sampled === commits &&
    session === "free" &&
    size !== "unknown"
  ) {
    process.exit();
  }
};
