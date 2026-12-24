/**
 * The documents of one host and the files they hold, while clients create, save, move and
 * delete them, an engine fails to load, the disk refuses a deletion, and another program
 * removes or replaces files.
 *
 * `FileStore` remembers for each document which file it holds and where, and changes one
 * file at a time. Each `Files` operation is one action here, because `FileSave.tla.ts` and
 * `FileMove.tla.ts` describe its steps and the store's semaphore keeps the next change
 * out until it ends. `Host` lists a document once its engine loaded and drops it after the
 * store took its deletion, so a save can still arrive in between.
 *
 * Two documents name one path once another program removed the file of the first and a
 * client created the second there.
 *
 * @covers packages/@mori-core/src/FileStore.ts#make 7b2738b565ee3fc4
 * @covers packages/@mori-core/src/Files.ts#remove 0b89b779dc175570
 * @covers packages/@mori-core/src/Host.ts#make.discard b886d661b9210fc8
 * @covers packages/@mori-core/src/Host.ts#make.removeEntry 2c1d01a09fea5cd0
 * @bounds two documents, two paths, one other program that removes and replaces one file, one refused deletion
 * @omits reloading, which writes no file and is covered by tests/Reload.test.ts
 * @mutation holdsByPath neverTouchesAnothersFile a document changes only the file it holds, whatever its path names now
 * @mutation savesDeleted leavesNothingBehind a save that waited for the deletion fails and writes nothing
 * @mutation keepsFailedCreate leavesNothingBehind the store takes back the file of a document whose engine failed to load
 * @mutation forgetsRefused leavesNothingBehind a deletion the disk refused is asked for again
 * @module
 */
const variant = "none" as
  | "none"
  | "holdsByPath"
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
// Whether a change nobody chose touched a file its document did not write.
let touchedAnothers = false;

const writer = (file: File) =>
  file === "older1" || file === "older2"
    ? "older"
    : file === "newer1" || file === "newer2"
      ? "newer"
      : "they";

/** A change of `doc` replaces, moves or removes the file at `path`. */
const touch = (doc: Doc, path: Path) => {
  const file = disk.get(path) ?? "none";

  if (file !== "none" && writer(file) !== doc) {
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

// Files.remove(): only the file the document holds goes.
const removeHeld = (doc: Doc) => {
  const own = holding(doc);

  if (own !== undefined && disk.get(own.path) === own.file) {
    touch(doc, own.path);
    disk.set(own.path, "none");
  }
  held.delete(doc);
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
  stage.set(doc, "deleting");

  if (answer === "refuses") {
    refused = true;

    if (variant !== "forgetsRefused") {
      owed.add(doc);
    }
  } else {
    removeHeld(doc);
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

// FileStore.save: it asks unless the path holds the file the document holds.
export const save = (doc: Doc, decision: "none" | "overwrite") => {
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
  if (disk.get(own.path) !== own.file && decision === "none") {
    return;
  }
  if (decision === "none") {
    touch(doc, own.path);
  }
  const file = fresh(doc);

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
  touch(doc, own.path);
  disk.set(to, own.file);
  disk.set(own.path, "none");
  held.set(doc, { path: to, file: own.file });
  listed.set(doc, to);
};

// Another program removes a file.
export const theyRemove = (path: Path) => {
  if (removed || disk.get(path) === "none") {
    return;
  }
  disk.set(path, "none");
  removed = true;
};

// Another program renames a file of its own over a document's.
export const theyReplace = (path: Path) => {
  if (replaced || disk.get(path) === "none") {
    return;
  }
  disk.set(path, "theirs");
  replaced = true;
};

// Rules

/** No save, move or deletion touches a file of another document or program unasked. */
export const neverTouchesAnothersFile = () => !touchedAnothers;

/** A document that left, or never opened, leaves no file once its deletion is through. */
export const leavesNothingBehind = () =>
  docs.every(
    (doc) =>
      stage.get(doc) !== "gone" ||
      owed.has(doc) ||
      paths.every((path) => {
        const file = disk.get(path) ?? "none";

        return file === "none" || writer(file) !== doc;
      }),
  );

const writtenBy = (path: Path) => {
  const file = disk.get(path) ?? "none";

  return file === "none" ? null : writer(file);
};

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
