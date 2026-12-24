/**
 * A host moving or removing a notebook file while another program replaces the file or
 * takes a name.
 *
 * `Files.move` checks the entry at the old name, renames it to the new name without
 * replacing an entry there, and checks the entry it renamed once more. When that is not
 * the checked file, it renames the entry back without replacing one, and keeps it as a
 * conflict copy when another entry took the old name. `Files.remove` takes the same steps
 * to a private name, which no other program knows, and then unlinks what it took. An
 * unlink the disk refuses gives the file back. A removal reads the file before it takes it
 * and again before it unlinks it, and gives back a text it was not asked to remove. Each call is one action here, so the other
 * program can act between any two of them.
 *
 * mori's own saves, moves, creations and removals of files in one directory hold its lock,
 * so this spec has one of them. The other program renames an entry of its own over the
 * old name, such as a file, a directory, or a symbolic link, creates an entry at either
 * name, and writes into the notebook file through a descriptor it opened before, wherever
 * the file is by then.
 *
 * @covers packages/@mori-core/src/Files.ts#move f31dd9e3da32d391
 * @covers packages/@mori-core/src/Files.ts#remove ac8bb3e8f85232b7
 * @covers packages/@mori-core/src/Files.ts#giveBack 2b5710dcc2e4b9df
 * @covers packages/@mori-core/src/internal/names.ts#locked 3e960269bd6e19d6
 * @bounds one move or removal, one program that renames over the old name once creates an entry at either name once and writes into the file once
 * @omits what a program writes into a file without a name, which no one can read again
 * @mutation replacesTheNewName noEntryLost the rename fails when the new name holds an entry
 * @mutation replacesTheOldName noEntryLost an entry that cannot go back to a taken name becomes a conflict copy
 * @mutation unlinksUnchecked noEntryLost a removal looks at what it took before it unlinks it
 * @mutation movesThroughAPrivateName notebookAlwaysNamed one rename moves the notebook, so a process stopped halfway leaves it visible
 * @mutation skipsRecheck answersForTheCheckedFile a move answers moved only for the file it checked
 * @mutation keepsWhatItTook unmovedLeavesTheNewNameAsFound a refused move gives their entry back
 * @mutation trustsTheFile removesOnlyWhatItRead a removal reads what it took before it unlinks it
 * @finding writesAfterTheLastLook removesOnlyWhatItRead no system call removes a file on the condition of its text, so a write in the instant between the last read and the unlink goes with the file
 * @mutation dropsRefusedUnlink refusedRemovalKeepsTheFile a removal the disk refuses gives the file back
 * @module
 */
const variant = "none" as
  | "none"
  | "replacesTheNewName"
  | "replacesTheOldName"
  | "unlinksUnchecked"
  | "movesThroughAPrivateName"
  | "skipsRecheck"
  | "keepsWhatItTook"
  | "dropsRefusedUnlink"
  | "trustsTheFile"
  | "writesAfterTheLastLook";

type Entry = "notebook" | "theirs" | "created";
type Name = "from" | "to" | "private";
type Phase =
  | "idle"
  | "renaming"
  | "renamed"
  | "returning"
  | "unlinking"
  | "restoring"
  | "moved"
  | "removed"
  | "unremoved"
  | "unmoved"
  | "refused";

const entries: ReadonlyArray<Entry> = ["notebook", "theirs", "created"];

// The entry each name holds. The notebook is the regular file the store recorded.
const names = new Map<Name, Entry | "none">([
  ["from", "notebook"],
  ["to", "none"],
  ["private", "none"],
]);
// Conflict copies the move kept beside the old name.
const copies = new Set<Entry>();
let phase: Phase = "idle";
let task: "move" | "remove" = "move";
// The name the operation renames the entry to.
const target = (): Name => (task === "move" ? "to" : "private");

// The other program: whether it already renamed over the old name or created an entry.
let replaced = false;
let created = false;
// Whether it wrote into the notebook file, and whether that went with a removal.
let wrote = false;
let writeLost = false;

// Entries the other program made, and the ones it replaced itself.
const made = new Set<Entry>();
const discarded = new Set<Entry>();

const named = (entry: Entry) =>
  names.get("from") === entry ||
  names.get("to") === entry ||
  names.get("private") === entry ||
  copies.has(entry);

// move() or remove(): lstat the old name, which must hold the recorded regular file.
export const check = (asked: "move" | "remove") => {
  if (phase !== "idle") {
    return;
  }
  task = asked;
  phase =
    names.get("from") === "notebook" && !(asked === "remove" && wrote)
      ? "renaming"
      : "refused";
};

// Names.renameExclusive(from, target), which fails EEXIST when the target holds an entry
// and ENOENT when `from` holds none.
export const rename = () => {
  if (phase !== "renaming") {
    return;
  }
  const found = names.get("from") ?? "none";
  const taken = names.get(target()) !== "none" && variant !== "replacesTheNewName";

  if (found === "none" || taken) {
    phase = "refused";
    return;
  }
  names.set(variant === "movesThroughAPrivateName" ? "private" : target(), found);
  names.set("from", "none");
  phase = "renamed";
};

// lstat the entry at its new name, which is the checked file unless it was replaced.
export const recheck = () => {
  if (phase !== "renamed") {
    return;
  }
  const checked = names.get(target()) === "notebook";

  if (task === "remove") {
    const taken = checked || variant === "unlinksUnchecked";
    const unchanged = !wrote || variant === "trustsTheFile";
    phase = taken && unchanged ? "unlinking" : "returning";
    return;
  }
  phase = checked || variant === "skipsRecheck" ? "moved" : "returning";
};

// remove(): unlink the private name, which the disk may refuse.
export const unlink = (answer: "works" | "refuses") => {
  if (phase !== "unlinking") {
    return;
  }
  if (answer === "refuses") {
    phase = variant === "dropsRefusedUnlink" ? "unremoved" : "restoring";
    return;
  }
  const found = names.get("private") ?? "none";

  names.set("private", "none");

  if (found === "notebook") {
    discarded.add(found);
    writeLost = wrote;
  }
  phase = "removed";
};

// giveBack(): rename the entry back, or keep it as a conflict copy when `from` is taken.
export const giveBack = () => {
  if (phase !== "returning" && phase !== "restoring") {
    return;
  }
  const returned = names.get(target()) ?? "none";

  if (returned !== "none" && !(variant === "keepsWhatItTook" && task === "move")) {
    if (names.get("from") === "none" || variant === "replacesTheOldName") {
      names.set("from", returned);
    } else {
      copies.add(returned);
    }
    names.set(target(), "none");
  }
  phase = phase === "restoring" ? "unremoved" : "unmoved";
};

// The other program renames an entry of its own over the old name.
export const theyReplace = () => {
  if (replaced) {
    return;
  }
  const found = names.get("from") ?? "none";
  names.set("from", "theirs");

  if (found !== "none" && !named(found)) {
    discarded.add(found);
  }
  made.add("theirs");
  replaced = true;
};

// The other program creates an entry at a name that holds none.
export const theyCreate = (name: "from" | "to") => {
  if (created || names.get(name) !== "none") {
    return;
  }
  names.set(name, "created");
  made.add("created");
  created = true;
};

// The other program writes into the file through a descriptor it opened before.
export const theyWrite = () => {
  if (
    wrote ||
    !named("notebook") ||
    (phase === "unlinking" && variant !== "writesAfterTheLastLook")
  ) {
    return;
  }
  wrote = true;
};

const settled = () =>
  phase === "moved" ||
  phase === "removed" ||
  phase === "unmoved" ||
  phase === "unremoved" ||
  phase === "refused";

// Rules

/** Every entry keeps a name, unless its own program replaced it or the host removed it. */
export const noEntryLost = () =>
  entries.every(
    (entry) =>
      (entry !== "notebook" && !made.has(entry)) ||
      named(entry) ||
      discarded.has(entry),
  );

/** A move keeps a visible name for the notebook at every instant, so a stopped one leaves it found. */
export const notebookAlwaysNamed = () =>
  task === "remove" ||
  discarded.has("notebook") ||
  names.get("from") === "notebook" ||
  names.get("to") === "notebook";

/** A move that answers moved leaves the checked file at the new name. */
export const answersForTheCheckedFile = () =>
  phase !== "moved" || names.get("to") === "notebook";

/** A move that does not move leaves no entry of the other program at the new name. */
export const unmovedLeavesTheNewNameAsFound = () =>
  phase !== "unmoved" || names.get("to") !== "theirs";

/**
 * A removal the disk refused leaves the file where people and programs find it, until
 * another program replaces it.
 */
export const refusedRemovalKeepsTheFile = () =>
  phase !== "unremoved" ||
  discarded.has("notebook") ||
  names.get("from") === "notebook" ||
  copies.has("notebook");

/** A removal takes no text that the host did not read, so nobody's writing goes with it. */
export const removesOnlyWhatItRead = () => !writeLost;

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
