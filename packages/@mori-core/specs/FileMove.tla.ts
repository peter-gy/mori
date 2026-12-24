/**
 * A host moving a notebook file while another program replaces the file or takes the
 * new name.
 *
 * `Files.move` checks the entry at the old name, renames it to the new name without
 * replacing an entry there, and checks the entry it renamed once more. When that is not
 * the checked file, it renames the entry back without replacing one, and keeps it as a
 * conflict copy when another entry took the old name. Each call is one action here, so
 * the other program can act between any two of them.
 *
 * mori's own saves and moves of files in one directory hold its lock, so this spec has
 * one move. The other program renames an entry of its own over the old name, such as a
 * file, a directory, or a symbolic link, and creates an entry at either name.
 *
 * @covers packages/@mori-core/src/Files.ts 4a5b2cabaaa06ffd
 * @covers packages/@mori-core/src/internal/names.ts 7703b1b6308fb68b
 * @bounds one move, one program that renames over the old name once and creates an entry at either name once
 * @module
 */
type Entry = "notebook" | "theirs" | "created";
type Name = "from" | "to";
type Phase =
  | "idle"
  | "renaming"
  | "renamed"
  | "returning"
  | "moved"
  | "unmoved"
  | "refused";

const entries: ReadonlyArray<Entry> = ["notebook", "theirs", "created"];

// The entry each name holds. The notebook is the regular file the store recorded.
const names = new Map<Name, Entry | "none">([
  ["from", "notebook"],
  ["to", "none"],
]);
// Conflict copies the move kept beside the old name.
const copies = new Set<Entry>();
let phase: Phase = "idle";

// The other program: whether it already renamed over the old name or created an entry.
let replaced = false;
let created = false;

// Entries the other program made, and the ones it replaced itself.
const made = new Set<Entry>();
const discarded = new Set<Entry>();

const named = (entry: Entry) =>
  names.get("from") === entry || names.get("to") === entry || copies.has(entry);

// move(): lstat the old name, which must hold the recorded regular file.
export const check = () => {
  if (phase !== "idle") {
    return;
  }
  phase = names.get("from") === "notebook" ? "renaming" : "refused";
};

// move(): Names.renameExclusive(from, to), which fails EEXIST when `to` holds an entry
// and ENOENT when `from` holds none.
export const rename = () => {
  if (phase !== "renaming") {
    return;
  }
  const found = names.get("from") ?? "none";

  if (found === "none" || names.get("to") !== "none") {
    phase = "refused";
    return;
  }
  names.set("to", found);
  names.set("from", "none");
  phase = "renamed";
};

// move(): lstat the new name, which holds the checked file unless it was replaced.
export const recheck = () => {
  if (phase !== "renamed") {
    return;
  }
  phase = names.get("to") === "notebook" ? "moved" : "returning";
};

// move(): rename the entry back, or keep it as a conflict copy when `from` is taken.
export const giveBack = () => {
  if (phase !== "returning") {
    return;
  }
  const returned = names.get("to") ?? "none";

  if (returned !== "none") {
    if (names.get("from") === "none") {
      names.set("from", returned);
    } else {
      copies.add(returned);
    }
  }
  names.set("to", "none");
  phase = "unmoved";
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
export const theyCreate = (name: Name) => {
  if (created || names.get(name) !== "none") {
    return;
  }
  names.set(name, "created");
  made.add("created");
  created = true;
};

const settled = () => phase === "moved" || phase === "unmoved" || phase === "refused";

// Rules

/** Every entry keeps a name, unless the other program replaced it itself. */
export const noEntryLost = () =>
  entries.every(
    (entry) =>
      (entry !== "notebook" && !made.has(entry)) ||
      named(entry) ||
      discarded.has(entry),
  );

/** The notebook has a visible name at every instant, so a stopped move leaves it found. */
export const notebookAlwaysNamed = () =>
  discarded.has("notebook") ||
  names.get("from") === "notebook" ||
  names.get("to") === "notebook";

/** A move that answers moved leaves the checked file at the new name. */
export const movedTheCheckedFile = () =>
  phase !== "moved" || names.get("to") === "notebook";

/** A move that does not move leaves no entry of the other program at the new name. */
export const unmovedLeavesTheNewNameAsFound = () =>
  phase !== "unmoved" || names.get("to") !== "theirs";

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
