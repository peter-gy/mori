/**
 * A host saving a notebook file while another program writes the same file.
 *
 * `Files.save` reads the file and writes the new text to a prepared file under a
 * private name beside it. `commitOver` then checks the file at the path, exchanges the
 * prepared file with it, and inspects what the exchange took. When that is not the
 * checked file holding the base, `yieldPath` looks at the path. While the path still
 * holds the prepared file, it exchanges the two back and inspects what came back.
 * Otherwise, and for whatever came back that is not its own unchanged file, it keeps a
 * conflict copy, and it never changes the path again. Each of those calls is one action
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
 * One limit of the protocol is stated by the rules rather than excluded. A write into a
 * file after the save read it for the last time and before the save removes it is lost
 * with the file, and so is a write into a file that no longer has a name. Both need a
 * descriptor opened before the save let go of the file.
 *
 * @covers packages/@mori-core/src/Files.ts#commitOver 8c5d35010dda8a86
 * @covers packages/@mori-core/src/Files.ts#yieldPath dd549f239fb3ba7b
 * @covers packages/@mori-core/src/Files.ts#writeReplacement b1ea266576465a44
 * @covers packages/@mori-core/src/internal/names.ts#exchange 898885be69f6f1ed
 * @bounds one save, one program that opens the path twice, writes twice, and renames over or removes the path twice
 * @omits creating a file without a base, one exclusive rename that tests/FileSave.test.ts covers
 * @mutation renamesAside pathAlwaysNamesAFile the save would take the file away before it installs its own
 * @mutation skipsInspection noLostWrites the save would remove what it took without looking at it
 * @mutation keepsItsVersion conflictLeavesTheirVersion a save that answers conflict would leave its own text at the path
 * @mutation keepsEveryCopy yieldingLeavesNoTraceOfTheSave a save that gave way would keep a copy of its own text
 * @mutation copiesInsteadOfExchanging inPlaceWriteKeepsIdentity a bookmark would lose a file that was only written in place
 * @mutation answersSaved savedRemovedOnlyTheBase a client would be told its text is saved while their version stands
 * @mutation leavesPrivateFile settledLeavesNoPrivateFile their version would stay under a hidden name nobody is told of
 * @mutation answersGone goneOnlyWhenRemoved a client would be told that a changed file was deleted
 * @mutation skipsLook theirNewestFileStaysAtPath the exchange back would move their newest file off the path
 * @module
 */
const variant = "none" as
  | "none"
  | "renamesAside"
  | "skipsInspection"
  | "keepsItsVersion"
  | "keepsEveryCopy"
  | "copiesInsteadOfExchanging"
  | "answersSaved"
  | "leavesPrivateFile"
  | "answersGone"
  | "skipsLook";

type File = "original" | "prepared" | "first" | "second";
type Name = "path" | "private";
type Text = "base" | "host" | "peer" | "editor";
type Phase =
  | "idle"
  | "checked"
  | "exchanged"
  | "dropping"
  | "yielding"
  | "returning"
  | "returned"
  | "droppingOwn"
  | "keeping"
  | "saved"
  | "conflict"
  | "gone";

const files: ReadonlyArray<File> = ["original", "prepared", "first", "second"];

// The text each file holds. The original holds what the store last read.
const text = new Map<File, Text>([
  ["original", "base"],
  ["prepared", "host"],
  ["first", "editor"],
  ["second", "editor"],
]);
// The entry each name holds: the notebook's path and the save's private name.
const names = new Map<Name, File | "none">([
  ["path", "original"],
  ["private", "prepared"],
]);
// Conflict copies the save kept beside the notebook, each under a name of its own.
const copies = new Set<File>();
let phase: Phase = "idle";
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

// Observations for the rules: files the other program wrote or made, files the save read
// for the last time and is about to remove, files the other program wrote after that
// read, files it wrote with no name left, and files it replaced or removed itself.
const theirs = new Set<File>();
const doomed = new Set<File>();
const late = new Set<File>();
const orphaned = new Set<File>();
const discarded = new Set<File>();

const named = (file: File) =>
  names.get("path") === file ||
  names.get("private") === file ||
  aside === file ||
  copies.has(file);

// Names.exchange(): swaps the entries of the two names in one step.
const exchangeNames = () => {
  const atPath = names.get("path") ?? "none";
  names.set("path", names.get("private") ?? "none");
  names.set("private", atPath);
};

// keepCopy(): renames the entry at the private name to a conflict copy.
const keepCopy = () => {
  const kept = names.get("private") ?? "none";

  if (kept !== "none") {
    copies.add(kept);
  }
  names.set("private", "none");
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
    doomed.add(held);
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
  phase = "saved";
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
    doomed.add(found);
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
  phase = variant === "answersSaved" ? "saved" : answer;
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

  if (doomed.has(opened)) {
    late.add(opened);
  }
  if (!named(opened)) {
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

const settled = () => phase === "saved" || phase === "conflict" || phase === "gone";

// Rules

/**
 * The path names a file at every instant, unless another program removed it, so a reader
 * never misses the notebook.
 */
export const pathAlwaysNamesAFile = () => names.get("path") !== "none" || removed;

/**
 * Every file the other program wrote keeps a name, unless it wrote after the save last
 * read the file, wrote a file that had no name, or replaced or removed the file itself.
 */
export const noLostWrites = () =>
  files.every(
    (file) =>
      !theirs.has(file) ||
      named(file) ||
      late.has(file) ||
      orphaned.has(file) ||
      discarded.has(file),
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

/** A write in place that makes the save answer conflict keeps the file's identity. */
export const inPlaceWriteKeepsIdentity = () =>
  phase !== "conflict" ||
  renames > 0 ||
  removed ||
  theirs.has("prepared") ||
  names.get("path") === "original";

/** A save that answers saved removed only the base. */
export const savedRemovedOnlyTheBase = () =>
  phase !== "saved" ||
  !theirs.has("original") ||
  named("original") ||
  late.has("original");

/** A settled save leaves nothing under its private name. */
export const settledLeavesNoPrivateFile = () =>
  !settled() || names.get("private") === "none";

/** A save answers gone only when another program removed the path. */
export const goneOnlyWhenRemoved = () => phase !== "gone" || removed;

/**
 * A settled save leaves the file the other program last renamed over the path at the
 * path, unless that rename landed where the exchange back could not see it.
 */
export const theirNewestFileStaysAtPath = () =>
  !settled() || newest === "none" || unseen || names.get("path") === newest;

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
