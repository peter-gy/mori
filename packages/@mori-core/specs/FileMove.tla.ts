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
 * and again before it unlinks it, and gives back a text it was not asked to remove. It keeps
 * a handle on the file, so it also sees a write that landed just before the unlink, and puts
 * that text back in a new file. Each call is one action here, so the other
 * program can act between any two of them.
 *
 * mori's own saves, moves, creations and removals of files in one directory hold its lock,
 * so this spec has one of them. The other program renames an entry of its own over the
 * old name, such as a file, a directory, or a symbolic link, creates an entry at either
 * name, and writes into the notebook file through a descriptor it opened before, wherever
 * the file is by then.
 *
 * @covers packages/@mori-core/src/Files.ts#move 9e402cc19b45598c
 * @covers packages/@mori-core/src/Files.ts#remove 67d291bec2af46b7
 * @covers packages/@mori-core/src/Files.ts#giveBack 2b5710dcc2e4b9df
 * @covers packages/@mori-core/src/internal/names.ts#locked 3e960269bd6e19d6
 * @covers packages/@mori-core/src/internal/names.ts#renameExclusive 1ed36c974fe82f6c
 * @covers packages/@mori-core/src/Files.ts#restore fc45db550c27ce3c
 * @covers packages/@mori-core/src/Files.ts#lateText 32843acf62af2b39
 * @bounds one move or removal, one program that renames over the old name once creates an entry at either name once and writes into the file once
 * @omits another program that deletes the file just after a move renamed it, which leaves nothing to lose and which the move answers as gone
 * @omits the steps that put a late write into its new file, which specs/FileSave.tla.ts describes
 * @mutation replacesTheNewName noEntryLost the rename fails when the new name holds an entry
 * @mutation replacesTheOldName noEntryLost an entry that cannot go back to a taken name becomes a conflict copy
 * @mutation unlinksUnchecked noEntryLost a removal looks at what it took before it unlinks it
 * @mutation movesThroughAPrivateName notebookAlwaysNamed one rename moves the notebook, so a process stopped halfway leaves it visible
 * @mutation skipsRecheck answersForTheCheckedFile a move answers moved only for the file it checked
 * @mutation keepsWhatItTook unmovedLeavesTheNewNameAsFound a refused move gives their entry back
 * @mutation trustsTheFile keepsTheFileItself a removal reads what it took before it unlinks it, and gives the file itself back
 * @mutation neverLooksBack removesOnlyWhatItRead a removal reads the file once more after the unlink
 * @finding writesAfterTheRemoval removesOnlyWhatItRead an editor that keeps the file open after the removal is done writes into a file without a name, which no system call prevents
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
  | "neverLooksBack"
  | "writesAfterTheRemoval";

type Entry = "notebook" | "theirs" | "created" | "restored";
type Name = "from" | "to" | "private";
type Phase =
  | "idle"
  | "renaming"
  | "renamed"
  | "returning"
  | "unlinking"
  | "lookingBack"
  | "restoring"
  | "moved"
  | "removed"
  | "unremoved"
  | "unmoved"
  | "refused";

const entries: ReadonlyArray<Entry> = ["notebook", "theirs", "created", "restored"];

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
// Whether it wrote into the notebook file.
let wrote = false;
// Whether the host unlinked the notebook file, and whether the write landed after the
// removal's last look before that.
let unlinked = false;
let wroteLate = false;

// Entries the other program made, and the ones it replaced itself.
const made = new Set<Entry>();
const discarded = new Set<Entry>();

const named = (entry: Entry) =>
  names.get("from") === entry ||
  names.get("to") === entry ||
  names.get("private") === entry ||
  copies.has(entry);

// move() or remove(): lstat the old name, which must hold the document's regular file. A
// copy with the same text counts as that file, which FileStore.tla.ts describes.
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
    unlinked = true;
  }
  if (variant === "neverLooksBack") {
    phase = "removed";
    return;
  }
  phase = "lookingBack";
};

// remove(): read the file through the handle, and put back a text it did not know.
export const lookBack = () => {
  if (phase !== "lookingBack") {
    return;
  }
  if (!wrote) {
    phase = "removed";
    return;
  }
  if (names.get("from") === "none") {
    names.set("from", "restored");
  } else {
    copies.add("restored");
  }
  made.add("restored");
  phase = "unmoved";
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
    !(
      named("notebook") ||
      (unlinked && phase === "lookingBack") ||
      (unlinked && phase === "removed" && variant === "writesAfterTheRemoval")
    )
  ) {
    return;
  }
  wrote = true;
  wroteLate = phase === "unlinking" || phase === "lookingBack";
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

/**
 * A removal that gives way leaves the file itself, so bookmarks still find it, unless the
 * write landed in the instant between its last look and the unlink.
 */
export const keepsTheFileItself = () => phase !== "unmoved" || !unlinked || wroteLate;

/** A removal takes no text that the host did not read, so nobody's writing goes with it. */
export const removesOnlyWhatItRead = () => phase !== "removed" || !unlinked || !wrote;

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
