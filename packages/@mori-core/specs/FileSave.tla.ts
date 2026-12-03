/**
 * A host saving a notebook file while another program writes the same file.
 *
 * `Files.save` reads the file and writes the new text to a prepared file beside it.
 * `commitOver` then checks the file at the path, renames it to a private name, links
 * the prepared file at the path, and reads the checked file once more. When that read
 * finds a write, `takeBack` renames the installed file to a second private name and
 * links the checked file back. Each of those calls is one action here, so the other
 * program can act between any two of them.
 *
 * The other program writes in two ways. It opens the file its path names and later
 * writes into the file it opened, as an editor that saves in place does, and it can
 * rename a file of its own over the path, or create one where the path names none, as
 * an editor that saves atomically does.
 *
 * Two limits of the protocol are stated by the rules rather than excluded. A write into
 * a file after the save read it for the last time and before the save removes it is
 * lost with the file, and so is a write into a file that no longer has a name. Both
 * need a descriptor opened before the save let go of the file.
 *
 * Linking a file back and removing its private name are one action. Another program
 * that renames over the path between those two calls replaces the file there, as it
 * would without the save.
 *
 * @covers packages/@mori-core/src/Files.ts 6a0beefce4bfa651
 * @covers packages/@mori-core/src/FileStore.ts 5805f8c9423b4d42
 * @bounds one save, one other program that opens the path twice, writes twice and renames once
 * @module
 */
type File = "original" | "prepared" | "editor";
type Name = "path" | "displaced" | "installed";
type Text = "base" | "host" | "peer" | "editor";
type Phase =
  | "idle"
  | "checked"
  | "foreign"
  | "displaced"
  | "refused"
  | "installed"
  | "dropping"
  | "takingBack"
  | "inspecting"
  | "restoring"
  | "dropInstalled"
  | "saved"
  | "conflict";

const files: ReadonlyArray<File> = ["original", "prepared", "editor"];

// The text each file holds. The original holds what the store last read.
const text = new Map<File, Text>([
  ["original", "base"],
  ["prepared", "host"],
  ["editor", "editor"],
]);
// The file each name holds: the notebook's path and the commit's two private names.
const names = new Map<Name, File | "none">([
  ["path", "original"],
  ["displaced", "none"],
  ["installed", "none"],
]);
let phase: Phase = "idle";
// The phase a removal of the displaced file leads to.
let after: "saved" | "conflict" = "saved";
// `held`, the descriptor the commit opened for its check.
let held: File | "none" = "none";

// The other program: the file it opened, and how often it opened and wrote.
let opened: File | "none" = "none";
let opens = 0;
let writes = 0;
let renamed = false;

// Observations for the rules: files the other program wrote or made, files the save read
// for the last time and is about to remove, files the other program wrote after that
// read, files it wrote with no name left, and files it replaced at the path itself.
const theirs = new Set<File>();
const doomed = new Set<File>();
const late = new Set<File>();
const orphaned = new Set<File>();
const replaced = new Set<File>();

const named = (file: File) =>
  names.get("path") === file ||
  names.get("displaced") === file ||
  names.get("installed") === file;

// putBack(): link the file at `name` back at the path unless a file took it, then
// remove the private name. A file that cannot go back keeps its private name.
const putBack = (name: Name) => {
  if (names.get("path") !== "none") {
    return;
  }
  names.set("path", names.get(name) ?? "none");
  names.set(name, "none");
};

// commitOver(): open the file at the path and check its identity and text.
export const check = () => {
  if (phase !== "idle") {
    return;
  }
  held = names.get("path") ?? "none";
  phase = held === "original" && text.get(held) === "base" ? "checked" : "conflict";
};

// commitOver(): rename the file at the path to the private name, then lstat it.
export const displace = () => {
  if (phase !== "checked") {
    return;
  }
  const found = names.get("path") ?? "none";

  if (found === "none") {
    phase = "conflict";
    return;
  }
  names.set("displaced", found);
  names.set("path", "none");
  phase = found === held ? "displaced" : "foreign";
};

// commitOver(): the displaced file is not the checked one, so it goes back.
export const restoreForeign = () => {
  if (phase !== "foreign") {
    return;
  }
  putBack("displaced");
  phase = "conflict";
};

// commitOver(): link the prepared file at the path, which fails when a file is there.
export const install = () => {
  if (phase !== "displaced") {
    return;
  }
  if (names.get("path") !== "none") {
    phase = "refused";
    return;
  }
  names.set("path", "prepared");
  phase = "installed";
};

// commitOver(): after a refused link, the checked file goes only while it holds the base.
export const settleRefused = () => {
  if (phase !== "refused" || held === "none") {
    return;
  }
  if (text.get(held) === "base") {
    doomed.add(held);
    after = "conflict";
    phase = "dropping";
    return;
  }
  phase = "conflict";
};

// commitOver(): read the checked file once more after the link.
export const recheck = () => {
  if (phase !== "installed" || held === "none") {
    return;
  }
  if (text.get(held) === "base") {
    doomed.add(held);
    after = "saved";
    phase = "dropping";
    return;
  }
  phase = "takingBack";
};

// commitOver(): unlink the displaced file.
export const dropDisplaced = () => {
  if (phase !== "dropping") {
    return;
  }
  names.set("displaced", "none");
  phase = after;
};

// takeBack(): rename the file at the path to the second private name.
export const takeBack = () => {
  if (phase !== "takingBack") {
    return;
  }
  const found = names.get("path") ?? "none";

  if (found === "none") {
    putBack("displaced");
    phase = "conflict";
    return;
  }
  names.set("installed", found);
  names.set("path", "none");
  phase = "inspecting";
};

// takeBack(): the installed file is the commit's own while it has its identity and text.
export const inspect = () => {
  if (phase !== "inspecting") {
    return;
  }
  const found = names.get("installed") ?? "none";

  if (found === "prepared" && text.get(found) === "host") {
    doomed.add(found);
    phase = "restoring";
    return;
  }
  putBack("installed");
  phase = "conflict";
};

// takeBack(): link the checked file back, then remove the commit's own.
export const restore = () => {
  if (phase !== "restoring") {
    return;
  }
  putBack("displaced");
  phase = "dropInstalled";
};

export const dropInstalled = () => {
  if (phase !== "dropInstalled") {
    return;
  }
  names.set("installed", "none");
  phase = "conflict";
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

// The other program renames a file of its own over the path, or creates it there.
export const editorRenames = () => {
  if (renamed) {
    return;
  }
  const found = names.get("path") ?? "none";

  if (found !== "none") {
    names.set("path", "none");

    if (!named(found)) {
      replaced.add(found);
    }
  }
  names.set("path", "editor");
  theirs.add("editor");
  renamed = true;
};

/** @terminating */
export const settled = () => phase === "saved" || phase === "conflict";

// Rules

/**
 * Every file the other program wrote keeps a name, unless it wrote after the save last
 * read the file, wrote a file that had no name, or replaced the file itself.
 */
export const noLostWrites = () =>
  files.every(
    (file) =>
      !theirs.has(file) ||
      named(file) ||
      late.has(file) ||
      orphaned.has(file) ||
      replaced.has(file),
  );

/** A save that answers conflict leaves their version at the path, never its own. */
export const conflictLeavesTheirVersion = () => {
  const found = names.get("path") ?? "none";

  return phase !== "conflict" || found === "none" || text.get(found) !== "host";
};

/** A write in place that makes the save answer conflict keeps the file's identity. */
export const inPlaceWriteKeepsIdentity = () =>
  phase !== "conflict" ||
  renamed ||
  theirs.has("prepared") ||
  names.get("path") === "original";

/** A save that answers saved removed only the base. */
export const savedRemovedOnlyTheBase = () =>
  phase !== "saved" ||
  !theirs.has("original") ||
  named("original") ||
  late.has("original");
