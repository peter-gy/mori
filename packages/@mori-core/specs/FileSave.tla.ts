/**
 * A host saving a notebook file while another program writes the same file.
 *
 * `Files.save` reads the file and writes the new text to a prepared file under a
 * private name beside it. `commitOver` then checks the file at the path, exchanges the
 * prepared file with it, and inspects what the exchange took. When that is not the
 * checked file holding the base, `yieldPath` looks at the path. While the path still
 * holds the prepared file, it exchanges the two back and inspects what came back.
 * Otherwise, and for whatever came back that is not its own unchanged file, it keeps a
 * conflict copy, and it never changes the path again. The save keeps a handle on each file
 * it removes and reads it once more afterwards. A write that landed in between goes to a
 * new file, at the path while the save's own file is there and unchanged, and beside it as
 * a conflict copy otherwise. Each of those calls is one action
 * here, so the other actors can act between any two of them.
 *
 * mori's own saves and moves of files in one directory hold its lock, so this spec has
 * one save. The other program writes in three ways. It opens the file its path names
 * and later writes into the file it opened, as an editor that saves in place does. It
 * can rename a file of its own over the path, as an editor that saves atomically does,
 * or remove the path, twice in all. A reader opens whatever the path names, so the path
 * has to name a whole file at every instant.
 *
 * The exchange back cannot see a file renamed over the path between the save's look and
 * the exchange, so that file comes back to the private name and stays as a conflict
 * copy. Every other file the other program renamed last stays at the path.
 *
 * A person may choose to save over whatever is there. `commitAny` then compares nothing:
 * it exchanges the prepared file with the entry at the path and removes what it took,
 * unread. An empty path takes an exclusive rename, and the exchange again when an entry
 * appeared meanwhile.
 *
 * One limit of the protocol is stated by the rules rather than excluded. A program that
 * opened a file before the save let go of it, and writes into it once the save is done with
 * it, writes into a file that no longer has a name.
 *
 * @covers packages/@mori-core/src/Files.ts#commitOver a448f1d959d01620
 * @covers packages/@mori-core/src/Files.ts#commitAny dcf8c0278c35b88c
 * @covers packages/@mori-core/src/Files.ts#yieldPath bba9bb80b91c5553
 * @covers packages/@mori-core/src/Files.ts#writeReplacement dc49dad17997bdaf
 * @covers packages/@mori-core/src/internal/names.ts#exchange 898885be69f6f1ed
 * @covers packages/@mori-core/src/Files.ts#holds 3305c078c61f8a0f
 * @covers packages/@mori-core/src/Files.ts#restore fc45db550c27ce3c
 * @covers packages/@mori-core/src/Files.ts#writeCopy cc807a4cf559ed94
 * @covers packages/@mori-core/src/Files.ts#keepCopy 114ff5864c4291ee
 * @covers packages/@mori-core/src/Files.ts#lateText 32843acf62af2b39
 * @bounds one save, one program that opens the path twice, writes twice, and renames over or removes the path twice
 * @omits an entry that is no regular file, which no save takes and tests/FileSave.test.ts covers
 * @omits the steps that put a late write into its new file, which are the commit's own over again, and creating a file without a base, one exclusive rename that tests/FileSave.test.ts covers
 * @mutation renamesAside pathAlwaysNamesAFile the save exchanges its file with the old one in one step
 * @mutation comparesAnyway anyChoiceEndsWithTheSave the choice of whatever is there compares nothing with what the save read
 * @mutation skipsInspection noLostWrites the save looks at what it took before it removes it
 * @mutation neverLooksBack noLostWrites the save reads a file once more after it removed it
 * @mutation keepsItsVersion conflictLeavesTheirVersion a save that answers conflict gives the path back
 * @mutation keepsEveryCopy yieldingLeavesNoTraceOfTheSave a save that gave way removes its own unchanged file
 * @mutation copiesInsteadOfExchanging inPlaceWriteKeepsIdentity their file goes back itself, so a bookmark still finds it
 * @mutation answersSaved savedRemovedOnlyTheBase a save that gave way answers conflict or gone
 * @mutation leavesPrivateFile settledLeavesNoPrivateFile their version gets a visible name that the answer tells
 * @mutation answersGone goneOnlyWhenRemoved only a missing file counts as deleted
 * @mutation skipsLook theirNewestFileStaysAtPath the save looks at the path before it exchanges back, and leaves their newest file there
 * @module
 */
const variant = "none" as
  | "none"
  | "renamesAside"
  | "comparesAnyway"
  | "skipsInspection"
  | "neverLooksBack"
  | "keepsItsVersion"
  | "keepsEveryCopy"
  | "copiesInsteadOfExchanging"
  | "answersSaved"
  | "leavesPrivateFile"
  | "answersGone"
  | "skipsLook";

type File = "original" | "prepared" | "first" | "second" | "restored";
type Name = "path" | "private";
type Text = "base" | "host" | "peer" | "editor";
type Phase =
  | "idle"
  | "taking"
  | "creating"
  | "took"
  | "checked"
  | "exchanged"
  | "dropping"
  | "lookingBack"
  | "lookingBackAtOwn"
  | "yielding"
  | "returning"
  | "returned"
  | "droppingOwn"
  | "keeping"
  | "saved"
  | "conflict"
  | "gone";

const files: ReadonlyArray<File> = [
  "original",
  "prepared",
  "first",
  "second",
  "restored",
];

// The text each file holds. The original holds what the store last read.
const text = new Map<File, Text>([
  ["original", "base"],
  ["prepared", "host"],
  ["first", "editor"],
  ["second", "editor"],
  ["restored", "peer"],
]);
// The entry each name holds: the notebook's path and the save's private name.
const names = new Map<Name, File | "none">([
  ["path", "original"],
  ["private", "prepared"],
]);
// Conflict copies the save kept beside the notebook, each under a name of its own.
const copies = new Set<File>();
let phase: Phase = "idle";
// Whether the person chose to save over whatever is there, the files that choice took, and
// whether the save's file ever stood at the path.
let any = false;
const chosen = new Set<File>();
let placed = false;
// `held`, the descriptor the commit opened for its check.
let held: File | "none" = "none";
// What the save answers once it removed its own file or kept a copy.
let answer: "conflict" | "gone" = "conflict";

// The other program: the file it opened, how often it opened and wrote, how often it
// renamed over the path, and whether it removed the path.
let opened: File | "none" = "none";
let opens = 0;
let writes = 0;
let renames = 0;
let removed = false;
// The file the other program last renamed over the path, or none once it removed the
// path after, and whether that rename landed after the save's look at the path and
// before its exchange back, which cannot see it.
let newest: File | "none" = "none";
let unseen = false;

// Only the variant that renames the file aside uses this name.
let aside: File | "none" = "none";

// Observations for the rules: files the other program wrote or made, files the save looks
// at once more after it removed them, files it wrote with no name left that nobody looks
// at any more, and files it replaced or removed itself.
const theirs = new Set<File>();
const watched = new Set<File>();
const orphaned = new Set<File>();
const discarded = new Set<File>();

const named = (file: File) =>
  names.get("path") === file ||
  names.get("private") === file ||
  aside === file ||
  copies.has(file);

const settled = () => phase === "saved" || phase === "conflict" || phase === "gone";

// Names.exchange(): swaps the entries of the two names in one step.
const exchangeNames = () => {
  const atPath = names.get("path") ?? "none";
  names.set("path", names.get("private") ?? "none");
  names.set("private", atPath);
  placed = placed || names.get("path") === "prepared";
};

// keepCopy(): renames the entry at the private name to a conflict copy.
const keepCopy = () => {
  const kept = names.get("private") ?? "none";

  if (kept !== "none") {
    copies.add(kept);
  }
  names.set("private", "none");
};

// The person chooses to save over whatever is there.
export const chooseAny = () => {
  if (phase !== "idle" || any) {
    return;
  }
  any = true;
  phase = variant === "comparesAnyway" ? "idle" : "taking";
};

// commitAny(): exchange the prepared file with whatever the path holds.
export const take = () => {
  if (phase !== "taking") {
    return;
  }
  if (names.get("path") === "none") {
    phase = "creating";
    return;
  }
  exchangeNames();
  phase = "took";
};

// commitAny(): rename the prepared file to a path that holds nothing.
export const create = () => {
  if (phase !== "creating") {
    return;
  }
  if (names.get("path") !== "none") {
    phase = "taking";
    return;
  }
  names.set("path", "prepared");
  names.set("private", "none");
  placed = true;
  phase = "saved";
};

// commitAny(): unlink what the exchange took.
export const dropTaken = () => {
  const taken = names.get("private") ?? "none";

  if (phase !== "took" || taken === "none") {
    return;
  }
  chosen.add(taken);
  names.set("private", "none");
  phase = "saved";
};

// commitOver(): open the file at the path and check its identity and text.
export const check = () => {
  if (phase !== "idle") {
    return;
  }
  held = names.get("path") ?? "none";

  if (held === "original" && text.get(held) === "base") {
    phase = "checked";
    return;
  }
  // writeReplacement() removes the prepared file, which no other program has seen.
  answer = held === "none" || variant === "answersGone" ? "gone" : "conflict";
  phase = "droppingOwn";
};

// commitOver(): exchange the prepared file with the path. An empty path fails ENOENT.
export const exchange = () => {
  if (phase !== "checked") {
    return;
  }
  if (names.get("path") === "none") {
    answer = "gone";
    phase = "droppingOwn";
    return;
  }
  if (variant === "renamesAside" && aside === "none") {
    aside = names.get("path") ?? "none";
    names.set("path", "none");
    return;
  }
  exchangeNames();
  phase = "exchanged";
};

// commitOver(): lstat the private name and read the checked file once more.
export const inspect = () => {
  if (phase !== "exchanged" || held === "none") {
    return;
  }
  if (
    variant === "skipsInspection" ||
    (names.get("private") === held && text.get(held) === "base")
  ) {
    watched.add(held);
    phase = "dropping";
    return;
  }
  phase = "yielding";
};

// commitOver(): unlink the checked file.
export const drop = () => {
  if (phase !== "dropping") {
    return;
  }
  names.set("private", "none");
  phase = variant === "neverLooksBack" ? "saved" : "lookingBack";
};

// commitOver(): read the removed file through the handle the save kept. A write that
// landed since the last read goes to the path, or beside it once the path holds something
// else than the save's file.
export const lookBack = () => {
  if (phase !== "lookingBack") {
    return;
  }
  watched.delete("original");

  if (text.get("original") === "base") {
    phase = "saved";
    return;
  }
  const found = names.get("path") ?? "none";
  theirs.add("restored");
  theirs.delete("original");

  if (found === "prepared" && text.get(found) === "host") {
    names.set("path", "restored");
  } else {
    copies.add("restored");
  }
  phase = found === "none" ? "gone" : "conflict";
};

// yieldPath(): lstat the path. Unless it still holds the prepared file, the path stays
// as the other program left it, and the taken version is kept.
export const look = () => {
  if (phase !== "yielding") {
    return;
  }
  const found = names.get("path") ?? "none";

  if (variant === "keepsItsVersion") {
    phase = "keeping";
    return;
  }
  if (found === "prepared" || variant === "skipsLook") {
    phase = "returning";
    return;
  }
  answer = found === "none" ? "gone" : "conflict";
  phase = "keeping";
};

// yieldPath(): exchange back. When the path names nothing, the taken version is kept.
export const exchangeBack = () => {
  if (phase !== "returning") {
    return;
  }
  if (names.get("path") === "none") {
    answer = "gone";
    phase = "keeping";
    return;
  }
  if (variant === "copiesInsteadOfExchanging" && names.get("private") === "original") {
    text.set("prepared", text.get("original") ?? "base");
    phase = "keeping";
    return;
  }
  exchangeNames();
  phase = "returned";
};

// yieldPath(): holds() opens the private name and checks identity and text.
export const inspectReturned = () => {
  if (phase !== "returned") {
    return;
  }
  const found = names.get("private") ?? "none";

  if (
    variant !== "keepsEveryCopy" &&
    found === "prepared" &&
    text.get(found) === "host"
  ) {
    watched.add(found);
    phase = "droppingOwn";
    return;
  }
  phase = "keeping";
};

// yieldPath() or writeReplacement(): unlink the prepared file.
export const dropOwn = () => {
  if (phase !== "droppingOwn") {
    return;
  }
  names.set("private", "none");
  // Only a file that was at the path can hold another program's write.
  phase =
    variant === "answersSaved"
      ? "saved"
      : watched.has("prepared")
        ? "lookingBackAtOwn"
        : answer;
};

// yieldPath(): read the save's own removed file, and keep a write into it as a copy.
export const lookBackAtOwn = () => {
  if (phase !== "lookingBackAtOwn") {
    return;
  }
  watched.delete("prepared");

  if (text.get("prepared") !== "host") {
    theirs.add("restored");
    theirs.delete("prepared");
    copies.add("restored");
  }
  phase = answer;
};

// yieldPath(): keepCopy() of whatever the private name holds.
export const keep = () => {
  if (phase !== "keeping") {
    return;
  }
  if (variant !== "leavesPrivateFile") {
    keepCopy();
  }
  phase = variant === "answersSaved" ? "saved" : answer;
};

// The other program opens the file its path names.
export const peerOpens = () => {
  const found = names.get("path") ?? "none";

  if (opens >= 2 || found === "none") {
    return;
  }
  opened = found;
  opens += 1;
};

// The other program writes into the file it opened.
export const peerWrites = () => {
  if (opened === "none" || writes >= 2) {
    return;
  }
  text.set(opened, "peer");
  theirs.add(opened);
  writes += 1;

  if (!named(opened) && (settled() || !watched.has(opened))) {
    orphaned.add(opened);
  }
};

// The other program renames a new file of its own over the path, or creates it there.
export const editorRenames = () => {
  if (renames + (removed ? 1 : 0) >= 2) {
    return;
  }
  const file: File = renames === 0 ? "first" : "second";
  const found = names.get("path") ?? "none";
  names.set("path", file);

  if (found !== "none" && !named(found)) {
    discarded.add(found);
  }
  theirs.add(file);
  renames += 1;
  newest = file;
  unseen = phase === "returning";
};

// The other program removes the path.
export const editorRemoves = () => {
  const found = names.get("path") ?? "none";

  if (renames + (removed ? 1 : 0) >= 2 || found === "none") {
    return;
  }
  names.set("path", "none");

  if (!named(found)) {
    discarded.add(found);
  }
  removed = true;
  newest = "none";
};

// Rules

/**
 * The path names a file at every instant, unless another program removed it, so a reader
 * never misses the notebook.
 */
export const pathAlwaysNamesAFile = () => names.get("path") !== "none" || removed;

/**
 * Every file the other program wrote keeps a name, or its text gets a file of its own,
 * unless it wrote a file without a name that the save was done with, or replaced or
 * removed the file itself, or the person chose to save over whatever is there.
 */
export const noLostWrites = () =>
  files.every(
    (file) =>
      !theirs.has(file) ||
      named(file) ||
      (!settled() && watched.has(file)) ||
      orphaned.has(file) ||
      discarded.has(file) ||
      chosen.has(file),
  );

/** A save that answers conflict leaves their version at the path, never its own. */
export const conflictLeavesTheirVersion = () => {
  const found = names.get("path") ?? "none";

  return phase !== "conflict" || found === "none" || text.get(found) !== "host";
};

/** A save that does not keep its file leaves no copy of its own text. */
export const yieldingLeavesNoTraceOfTheSave = () =>
  (phase !== "conflict" && phase !== "gone") ||
  files.every((file) => !named(file) || text.get(file) !== "host");

/**
 * A write in place that makes the save answer conflict keeps the file's identity, unless it
 * landed in the instant between the save's last look and the removal.
 */
export const inPlaceWriteKeepsIdentity = () =>
  phase !== "conflict" ||
  renames > 0 ||
  removed ||
  theirs.has("prepared") ||
  theirs.has("restored") ||
  names.get("path") === "original";

/** A save that answers saved removed only the base, unless the person chose anything. */
export const savedRemovedOnlyTheBase = () =>
  phase !== "saved" ||
  any ||
  !theirs.has("original") ||
  named("original") ||
  orphaned.has("original");

/** A settled save leaves nothing under its private name. */
export const settledLeavesNoPrivateFile = () =>
  !settled() || names.get("private") === "none";

/** A save answers gone only when another program removed the path. */
export const goneOnlyWhenRemoved = () => phase !== "gone" || removed;

/**
 * A settled save leaves the file the other program last renamed over the path at the
 * path, unless that rename landed where the exchange back could not see it, or the person
 * chose to save over whatever is there.
 */
export const theirNewestFileStaysAtPath = () =>
  !settled() ||
  newest === "none" ||
  unseen ||
  chosen.has(newest) ||
  names.get("path") === newest;

/**
 * The choice of whatever is there ends with the person's text in the file's place, however
 * the other program goes on writing.
 */
export const anyChoiceEndsWithTheSave = () =>
  !any || !settled() || (phase === "saved" && placed);

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
