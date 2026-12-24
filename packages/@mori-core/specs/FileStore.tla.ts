/**
 * The documents of one host and the files they hold, while clients create, save, move and
 * delete them, an engine fails to load, the disk refuses a deletion, and another program
 * removes files, replaces them or writes into them.
 *
 * `FileStore` remembers for each document which file it holds and where, and changes one
 * file at a time. Each `Files` operation is one action here, because `FileSave.tla.ts` and
 * `FileMove.tla.ts` describe its steps and the store's semaphore keeps the next change
 * out until it ends. `Host` lists a document once its engine loaded and drops it after the
 * store took its deletion, so a save can still arrive in between.
 *
 * A deletion that finds another text or file than the document knows is refused, and the
 * document stays, unless another document took the path. A document that already left has
 * nobody to ask, so the store lets its file be.
 *
 * Two documents name one path once another program removed the file of the first and a
 * client created the second there.
 *
 * @covers packages/@mori-core/src/FileStore.ts#make eb02869c88768c92
 * @covers packages/@mori-core/src/Files.ts#remove c5047564d2439f54
 * @covers packages/@mori-core/src/Host.ts#make.discard b886d661b9210fc8
 * @covers packages/@mori-core/src/Host.ts#make.removeEntry 2c1d01a09fea5cd0
 * @covers packages/@mori-core/src/Host.ts#make.retryDeletion 6f2d2d015ce29918
 * @covers packages/@mori-core/src/Host.ts#keeps 0da52c20e1087688
 * @covers packages/@mori-core/src/Host.ts#make.host.create 5afaca06d6d2f351
 * @bounds two documents, two paths, one other program that acts twice, of removing, replacing and writing into a file, one refused deletion
 * @omits reloading, which writes no file and is covered by tests/Reload.test.ts
 * @mutation holdsByPath neverTouchesAnothersFile a document changes only the file it holds, whatever its path names now
 * @mutation deletesUnread neverTouchesAnothersFile a deletion compares the file with the text the document knows
 * @mutation savesDeleted leavesNothingBehind a save that waited for the deletion fails and writes nothing
 * @mutation keepsFailedCreate leavesNothingBehind the store takes back the file of a document whose engine failed to load
 * @mutation forgetsRefused leavesNothingBehind a deletion the disk refused is asked for again
 * @mutation overwritesAnything overwritesOnlyWhatItAskedAbout the decision names the version the client was asked about
 * @module
 */
const variant = "none" as
  | "none"
  | "overwritesAnything"
  | "holdsByPath"
  | "deletesUnread"
  | "savesDeleted"
  | "keepsFailedCreate"
  | "forgetsRefused";

type Doc = "older" | "newer";
type Path = "a" | "b";
/** A file by who wrote it. A save makes a new file, so each document has two in turn. */
type File = "older1" | "older2" | "newer1" | "newer2" | "theirs";
type Stage = "absent" | "stored" | "listed" | "deleting" | "gone";

const docs: ReadonlyArray<Doc> = ["older", "newer"];
const paths: ReadonlyArray<Path> = ["a", "b"];

const disk = new Map<Path, File | "none">([
  ["a", "none"],
  ["b", "none"],
]);
// FileStore's `files`: the file each document holds.
const held = new Map<Doc, { readonly path: Path; readonly file: File }>();
// Each writer writes one text here, so a decision names the version it is about by its
// writer.
type Writer = Doc | "they" | "nobody";
// Whether an overwrite replaced a version nobody was asked about.
let overwroteUnasked = false;
// Where the catalog has each document, and the path its record names.
const stage = new Map<Doc, Stage>([
  ["older", "absent"],
  ["newer", "absent"],
]);
const listed = new Map<Doc, Path>();
// Documents that left while the store still owes their deletion.
const owed = new Set<Doc>();
let refused = false;
let removed = false;
let replaced = false;
let wrote = false;
// Whether the other program did two of the three.
const spent = () => [removed, replaced, wrote].filter(Boolean).length === 2;
// Files the other program wrote into, which keep their identity.
const edited = new Set<File>();
// Whether a change nobody chose touched a file its document did not write.
let touchedAnothers = false;

const writer = (file: File | "none"): Writer =>
  file === "none"
    ? "nobody"
    : file === "older1" || file === "older2"
      ? "older"
      : file === "newer1" || file === "newer2"
        ? "newer"
        : "they";

/** Whose text the file at `path` holds. */
const writtenAt = (path: Path): Writer => {
  const file = disk.get(path) ?? "none";

  return file !== "none" && edited.has(file) ? "they" : writer(file);
};

/** A change of `doc` replaces, moves or removes the file at `path`. */
const touch = (doc: Doc, path: Path) => {
  const file = disk.get(path) ?? "none";

  if (file !== "none" && (writer(file) !== doc || edited.has(file))) {
    touchedAnothers = true;
  }
};

/** What the store thinks `doc` holds, which must still be at its path to be changed. */
const holding = (doc: Doc) => {
  const own = held.get(doc);

  if (own === undefined || variant !== "holdsByPath") {
    return own;
  }
  const file = disk.get(own.path) ?? "none";

  return file === "none" ? own : { path: own.path, file };
};

const fresh = (doc: Doc): File => {
  const [first, second]: readonly [File, File] =
    doc === "older" ? ["older1", "older2"] : ["newer1", "newer2"];

  return held.get(doc)?.file === first ? second : first;
};

// Host.create, up to the store's Files.create, which fails when the path holds a file.
export const create = (doc: Doc) => {
  if (stage.get(doc) !== "absent" || disk.get("a") !== "none") {
    return;
  }
  // Nothing tells the two apart but their order.
  if (doc === "newer" && stage.get("older") === "absent") {
    return;
  }
  const file = fresh(doc);

  disk.set("a", file);
  held.set(doc, { path: "a", file });
  stage.set(doc, "stored");
};

// Host.register: the engine loaded, and the catalog lists the document.
export const register = (doc: Doc) => {
  if (stage.get(doc) !== "stored") {
    return;
  }
  stage.set(doc, "listed");
  listed.set(doc, held.get(doc)?.path ?? "a");
};

// Whether another document that is still listed has the path.
const taken = (doc: Doc, path: Path) => {
  const other: Doc = doc === "older" ? "newer" : "older";
  const at = stage.get(other);

  return (at === "listed" || at === "deleting") && held.get(other)?.path === path;
};

// Whether the path holds the file and the text `doc` knows.
const knows = (own: { readonly path: Path; readonly file: File }) =>
  disk.get(own.path) === own.file && !edited.has(own.file);

// FileStore.delete and Files.remove(): a file goes only as the document knows it. Answers
// false for a deletion that has to ask first.
const removeHeld = (doc: Doc) => {
  const own = holding(doc);

  if (own !== undefined) {
    const there = disk.get(own.path) ?? "none";

    if (knows(own) || (variant === "deletesUnread" && there === own.file)) {
      touch(doc, own.path);
      disk.set(own.path, "none");
      edited.delete(own.file);
    } else if (
      there !== "none" &&
      stage.get(doc) === "listed" &&
      !taken(doc, own.path)
    ) {
      return false;
    }
  }
  held.delete(doc);
  return true;
};

// Host.discard: the engine failed to load, and the store takes the document back.
export const registerFails = (doc: Doc, answer: "works" | "refuses") => {
  if (stage.get(doc) !== "stored" || (answer === "refuses" && refused)) {
    return;
  }
  stage.set(doc, "gone");

  if (variant === "keepsFailedCreate") {
    return;
  }
  if (answer === "refuses") {
    refused = true;
    owed.add(doc);
  } else {
    removeHeld(doc);
  }
};

// Host.removeEntry: the store's turn, which the disk may refuse. The document is listed
// until `leave`.
export const remove = (doc: Doc, answer: "works" | "refuses") => {
  if (stage.get(doc) !== "listed" || (answer === "refuses" && refused)) {
    return;
  }
  if (answer === "works") {
    if (removeHeld(doc)) {
      stage.set(doc, "deleting");
    }
    return;
  }
  stage.set(doc, "deleting");
  refused = true;

  if (variant !== "forgetsRefused") {
    owed.add(doc);
  }
};

// Host.removeEntry: the catalog drops the document.
export const leave = (doc: Doc) => {
  if (stage.get(doc) === "deleting") {
    stage.set(doc, "gone");
  }
};

// Host.retryDeletion.
export const retry = (doc: Doc) => {
  if (stage.get(doc) === "gone" && owed.has(doc)) {
    removeHeld(doc);
    owed.delete(doc);
  }
};

// FileStore.save: it asks unless the path holds the file the document holds, or the client
// decided to overwrite the version there.
export const save = (doc: Doc, decision: "none" | Writer) => {
  if (stage.get(doc) !== "listed" && stage.get(doc) !== "deleting") {
    return;
  }
  const path = listed.get(doc) ?? "a";
  const own =
    holding(doc) ??
    (variant === "savesDeleted" && disk.get(path) === "none"
      ? { path, file: "none" as const }
      : undefined);

  if (own === undefined) {
    return;
  }
  const found = writtenAt(own.path);
  const changed =
    disk.get(own.path) !== own.file || (own.file !== "none" && edited.has(own.file));

  if (
    changed &&
    (decision === "none" || (decision !== found && variant !== "overwritesAnything"))
  ) {
    return;
  }
  if (decision === "none") {
    touch(doc, own.path);
  } else if (changed && decision !== found) {
    overwroteUnasked = true;
  }
  const file = fresh(doc);

  edited.delete(file);
  disk.set(own.path, file);
  held.set(doc, { path: own.path, file });
};

// FileStore.update: Files.move refuses a file that is not the document's, or a name
// that is taken, and the catalog then lists the new path.
export const move = (doc: Doc, to: Path) => {
  const own = holding(doc);

  if (
    stage.get(doc) !== "listed" ||
    own === undefined ||
    own.path === to ||
    disk.get(to) !== "none" ||
    disk.get(own.path) !== own.file
  ) {
    return;
  }
  if (writer(own.file) !== doc) {
    touchedAnothers = true;
  }
  disk.set(to, own.file);
  disk.set(own.path, "none");
  held.set(doc, { path: to, file: own.file });
  listed.set(doc, to);
};

// Another program removes a file.
export const theyRemove = (path: Path) => {
  if (removed || spent() || disk.get(path) === "none") {
    return;
  }
  disk.set(path, "none");
  removed = true;
};

// Another program renames a file of its own over a document's.
export const theyReplace = (path: Path) => {
  if (replaced || spent() || disk.get(path) === "none") {
    return;
  }
  disk.set(path, "theirs");
  replaced = true;
};

// Another program writes into a file, which stays the same file.
export const theyWrite = (path: Path) => {
  const file = disk.get(path) ?? "none";

  if (wrote || spent() || file === "none" || writer(file) === "they") {
    return;
  }
  edited.add(file);
  wrote = true;
};

// Rules

/** No save, move or deletion touches a file of another document or program unasked. */
export const neverTouchesAnothersFile = () => !touchedAnothers;

/** An overwrite replaces only the version the client was asked about. */
export const overwritesOnlyWhatItAskedAbout = () => !overwroteUnasked;

/**
 * A document that left, or never opened, leaves no file once its deletion is through,
 * apart from one that another program wrote into.
 */
export const leavesNothingBehind = () =>
  docs.every(
    (doc) =>
      stage.get(doc) !== "gone" ||
      owed.has(doc) ||
      paths.every((path) => {
        const file = disk.get(path) ?? "none";

        return file === "none" || writer(file) !== doc || edited.has(file);
      }),
  );

const writtenBy = (path: Path) => {
  const file = disk.get(path) ?? "none";

  return file === "none" ? null : edited.has(file) ? "they" : writer(file);
};

/** Whose text is where the document's file should be, which a refused save asks about. */
export const writerAt = (doc: Doc): Writer => writtenAt(held.get(doc)?.path ?? "a");

/**
 * Who wrote the file at each path, which a property test compares with a real directory.
 * It returns a record, not a boolean, so tla-ts evaluates it without treating it as a rule.
 */
export const observe = () => ({ a: writtenBy("a"), b: writtenBy("b") });

export const stops = () => {
  if (
    docs.every((doc) => {
      const at = stage.get(doc);

      return at === "absent" || (at === "gone" && !owed.has(doc));
    })
  ) {
    process.exit();
  }
};
