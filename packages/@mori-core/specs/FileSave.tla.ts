/**
 * A host saving a notebook file while another program writes the same file in place.
 *
 * `Files.save` reads the file, writes the new text to a temporary file, then commits:
 * it opens the file at the path, checks that it is still the file and the text it read,
 * renames the temporary file over it, and reads the file it held once more. A write
 * that reached the held file before that last read is put back at the path, and the save
 * answers a conflict.
 *
 * The other program opens the file by its path and later writes into the file it
 * opened, as an editor that saves in place does.
 *
 * @covers packages/@mori-core/src/Files.ts
 * @covers packages/@mori-core/src/FileStore.ts
 * @sync 6f5c55d
 * @bounds one save, one in-place writer that writes once, the original file and the save's temporary file
 * @module
 */
type File = "original" | "temporary" | "restored";
type Text = "base" | "host" | "peer";
type Phase = "idle" | "prepared" | "checked" | "renamed" | "saved" | "conflict";

// The text each file holds. The original holds what the store last read.
const text = new Map<File, Text>([
  ["original", "base"],
  ["temporary", "host"],
  ["restored", "peer"],
]);
// The file the notebook's path names.
let path: File = "original";
let phase: Phase = "idle";
// The file the save opened for its check, which it reads again after the rename.
let held: File | "none" = "none";
// The file the other program opened by path, and whether it wrote.
let peer: File | "none" = "none";
let wrote = false;
// Observation: the text the rename replaced, as it was at that instant.
let replaced: Text | "none" = "none";

// Files.save: read() finds the text the store expects, and the replacement is written.
export const prepare = () => {
  if (phase !== "idle") {
    return;
  }
  phase = text.get(path) === "base" ? "prepared" : "conflict";
};

// commit(): open the file at the path and check its identity and text.
export const check = () => {
  if (phase !== "prepared") {
    return;
  }
  held = path;
  phase = path === "original" && text.get(held) === "base" ? "checked" : "conflict";
};

// commit(): rename the temporary file over the path.
export const rename = () => {
  if (phase !== "checked") {
    return;
  }
  replaced = text.get(path) ?? "none";
  path = "temporary";
  phase = "renamed";
};

// commit(): read the held file again, and put a write that reached it back.
export const recheck = () => {
  if (phase !== "renamed" || held === "none") {
    return;
  }
  const now = text.get(held);

  if (now === "base") {
    phase = "saved";
    return;
  }
  text.set("restored", now ?? "base");
  path = "restored";
  phase = "conflict";
};

// The other program opens the file its path names.
export const peerOpens = () => {
  if (peer !== "none") {
    return;
  }
  peer = path;
};

// The other program writes into the file it opened.
export const peerWrites = () => {
  if (peer === "none" || wrote) {
    return;
  }
  text.set(peer, "peer");
  wrote = true;
};

/** @terminating */
export const settled = () => phase === "saved" || phase === "conflict";

// Rules

/** A save that answers saved replaced only the text the store had read. */
export const noSilentLoss = () => phase !== "saved" || replaced === "base";

/** A save that answers conflict leaves the other program's write at the path. */
export const conflictKeepsTheirWrite = () =>
  phase !== "conflict" || !wrote || text.get(path) === "peer" || peer !== "original";
