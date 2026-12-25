/**
 * The file operations of a host's store, kept inside its project root.
 *
 * Each operation resolves and checks the path inside the project root. Reads and
 * writes through a handle verify that it still names the regular file opened with
 * symlink following disabled. The open retries when an editor replaces the file.
 *
 * Saves and moves change the names in a directory only by exchanging two entries or by
 * renaming one without replacing another, so a notebook's path names a whole file at
 * every instant, and mori's own saves and moves in one directory take turns under a
 * lock. Saving needs a file system that implements both, which macOS and Linux local
 * file systems do. See {@link save} and {@link move}.
 *
 * Serve roots that you and trusted local processes control. Path checks and filesystem
 * mutations are separate operations, so write access to parent directories grants
 * control over name resolution while an operation runs.
 *
 * A store records the {@link Identity} of each file it creates, reads, or replaces,
 * from the handle it used, so a later deletion acts only on that file:
 *
 * ```ts
 * const file = await Files.create(root, "model.js", text);
 * // ...
 * await Files.remove(root, "model.js", { file, text }); // a conflict once either changed
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import * as Names from "./internal/names.ts";
import * as SaveReceipts from "./SaveReceipts.ts";
import { Predicate, Schema } from "effect";

const { O_RDONLY, O_RDWR, O_CREAT, O_EXCL, O_NOFOLLOW } = NodeFs.constants;

const errorCode = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") ? cause.code : undefined;

const within = (relative: string) =>
  relative !== "" &&
  relative !== ".." &&
  !relative.startsWith(".." + NodePath.sep) &&
  !NodePath.isAbsolute(relative);

/** A file as the store last held it, told apart from any later file at its name. */
export type Identity = SaveReceipts.FileIdentity;

/** The identity of the file `handle` holds. */
export async function identity(handle: NodeFs.FileHandle): Promise<Identity> {
  const { dev, ino, birthtimeNs } = await handle.stat({ bigint: true });
  return { dev, ino, birthtimeNs };
}

const same = (a: Identity, b: Identity) =>
  a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;

/** Resolves a notebook path inside `root`, refusing paths that leave it. */
export async function target(root: string, path: string): Promise<string> {
  const full = NodePath.resolve(root, path);

  if (
    !path.trim() ||
    NodePath.isAbsolute(path) ||
    !within(NodePath.relative(root, full))
  ) {
    throw new Error("Expected a relative document path inside the project");
  }

  const directory = await NodeFs.realpath(NodePath.dirname(full));
  const resolved = NodePath.join(directory, NodePath.basename(full));

  if (!within(NodePath.relative(root, resolved))) {
    throw new Error("The document's directory is outside the project");
  }

  return resolved;
}

const absent = (error: unknown) => {
  if (errorCode(error) === "ENOENT") {
    return null;
  }

  throw error;
};

/**
 * Opens `path` to read, refusing a symbolic link, and answers the handle once the path,
 * resolved again, still names the regular file it opened. A file replaced meanwhile, as
 * by a save that races the open, is opened again, eight times at most.
 */
async function openVerified(root: string, path: string) {
  for (let attempt = 0; ; attempt++) {
    const handle = await NodeFs.open(
      await target(root, path),
      O_RDONLY | O_NOFOLLOW,
    ).catch((error: unknown) => {
      throw errorCode(error) === "ELOOP"
        ? new Error(path + " is a symbolic link, which the host does not write through")
        : error;
    });

    try {
      const opened = await handle.stat({ bigint: true });

      if (!opened.isFile()) {
        throw new Error(path + " is not a regular file");
      }

      const named = await NodeFs.lstat(await target(root, path), {
        bigint: true,
      }).catch(absent);

      if (named !== null && same(named, opened)) {
        return handle;
      }
    } catch (error) {
      await handle.close();
      throw error;
    }

    await handle.close();

    if (attempt >= 8) {
      throw new Error("The document's file kept changing while the host opened it");
    }
  }
}

/**
 * The text of the notebook file at `path` and its identity, read through one handle,
 * or null when it is gone.
 *
 * With `accept`, it also answers null, reading no further, when the first `headBytes` bytes
 * (64 by default) as text fail `accept`, so a scan can pass over files of another kind.
 */
export async function read(
  root: string,
  path: string,
  accept?: (head: string) => boolean,
  headBytes = 64,
): Promise<Revision | null> {
  const handle = await openVerified(root, path).catch(absent);

  if (handle === null) {
    return null;
  }

  try {
    if (accept !== undefined) {
      const head = Buffer.alloc(headBytes);
      const { bytesRead } = await handle.read(head, 0, head.length, 0);

      if (!accept(head.subarray(0, bytesRead).toString("utf8"))) {
        return null;
      }
    }

    // A read at an explicit position leaves the handle's own position at the start.
    return { text: await handle.readFile("utf8"), file: await identity(handle) };
  } finally {
    await handle.close();
  }
}

/** Writes `text` over the contents of a file opened to write. */
async function overwrite(handle: NodeFs.FileHandle, text: string) {
  const data = Buffer.from(text, "utf8");

  await handle.truncate(0);

  for (let offset = 0; offset < data.length;) {
    const { bytesWritten } = await handle.write(
      data,
      offset,
      data.length - offset,
      offset,
    );

    offset += bytesWritten;
  }
}

/**
 * Writes a new file at `path` and answers its identity. Fails with code `EEXIST` when
 * a file is already there, and with an error {@link isReservedName} accepts when the
 * path names a {@link reserved} file or directory.
 *
 * The file takes its name with its whole text, so a create that fails or a process that
 * stops halfway leaves nothing at the path.
 */
export async function create(
  root: string,
  path: string,
  text: string,
): Promise<Identity> {
  const full = await target(root, path);

  refuseReserved(root, full);

  return writeReplacement(full, text, (prepared) =>
    Names.locked([NodePath.dirname(full)], async () => {
      if ((await target(root, path)) !== full) {
        throw new Error("The document's directory changed while the host created it");
      }
      await Names.renameExclusive(prepared.name, full);
    }),
  );
}

/**
 * Replaces the file at the absolute path `full` with `text` while it still holds `base`,
 * the text the caller last read there, and answers the new file's identity. A null
 * `base` creates the file when none is there.
 *
 * A synced temporary file beside it is installed in its place, so a reader always finds
 * a whole file at the path. Answers a {@link Conflict}, whose copies are absolute paths,
 * when another program changed or created the file first, which keeps their version.
 * See {@link commitOver} for the steps and their limits.
 */
export async function replaceAt(
  full: string,
  text: string,
  base: string | null,
): Promise<{ readonly kind: "replaced"; readonly file: Identity } | Conflict> {
  return replacing(full, text, (prepared) =>
    commitOver(full, prepared, base === null ? null : { text: base }),
  );
}

/** Installs `text` at `full` with `commit`, which holds the lock of its directory. */
async function replacing(
  full: string,
  text: string,
  commit: (prepared: Prepared) => Promise<Identity | null | void>,
): Promise<{ readonly kind: "replaced"; readonly file: Identity } | Conflict> {
  try {
    const file = await writeReplacement(full, text, async (prepared) => {
      await Names.locked([NodePath.dirname(full)], () => commit(prepared));
    });
    return { kind: "replaced", file };
  } catch (error) {
    if (isFileChanged(error)) {
      return { kind: "conflict", gone: error.gone, copies: error.copies };
    }
    throw error;
  }
}

/**
 * A save or move that left another program's version in place, with the conflict copies
 * it kept of the versions it could not leave at the path.
 *
 * A copy may hold the only version of someone's work, so callers show every one.
 */
export interface Conflict {
  readonly kind: "conflict";
  /** Whether another program removed the file. */
  readonly gone: boolean;
  /** Where the copies are, empty when the save or move kept none. */
  readonly copies: ReadonlyArray<string>;
}

const RESERVED = /^(?:\..+\.[0-9a-f]{16}\.tmp|.+\.[0-9a-f]{16}\.conflict)$/s;

/**
 * Whether `name` has the shape of a name that saves and moves give the files they keep
 * beside a notebook, so no notebook or directory of notebooks may take it.
 *
 * A save or move that loses a race keeps another program's version as a conflict copy
 * named `<name>.<random>.conflict`, where `<random>` is 16 hexadecimal digits. A process
 * stopped in the middle of a save can leave its private file `.<name>.<random>.tmp`,
 * which may hold the only copy of a version another program wrote. Discovery passes
 * over both before it looks inside, so no host lists one as a notebook, and nothing
 * removes them. {@link create} and {@link move} refuse these names.
 *
 * @example
 * ```ts
 * Files.reserved("book.js.0123456789abcdef.conflict"); // true
 * Files.reserved(".book.js.0123456789abcdef.tmp"); // true
 * Files.reserved("book.0123456789abcdef.tmp"); // false
 * ```
 */
export const reserved = (name: string) => RESERVED.test(name);

class ReservedName extends Error {
  constructor(name: string) {
    super(
      `${name} has the shape of a name saves give the conflict copies and temporary files they keep beside a document, which hosts never list. Choose another name.`,
    );
  }
}

/**
 * Whether `error` refused a create or move whose path names a {@link reserved} file or
 * directory.
 */
export const isReservedName = Schema.is(Schema.instanceOf(ReservedName));

/** Fails with a reserved name error when a name on `full`'s path inside `root` is reserved. */
function refuseReserved(root: string, full: string) {
  const name = NodePath.relative(root, full).split(NodePath.sep).find(reserved);

  if (name !== undefined) {
    throw new ReservedName(name);
  }
}

/**
 * A {@link reserved} name beside `full`: `prefix`, the notebook's name, a random part and
 * `suffix`. The notebook's name is cut at a character boundary when the whole would pass
 * the 255 bytes APFS and ext4 allow in one name, so a notebook with a long name still
 * gets its temporary file and conflict copies.
 */
const beside = (full: string, prefix: string, suffix: string) => {
  const random = NodeCrypto.randomBytes(8).toString("hex");
  const characters = Array.from(NodePath.basename(full));
  const room = 255 - Buffer.byteLength(`${prefix}..${random}${suffix}`);

  while (Buffer.byteLength(characters.join("")) > room) {
    characters.pop();
  }
  return NodePath.join(
    NodePath.dirname(full),
    `${prefix}${characters.join("")}.${random}${suffix}`,
  );
};

/** A private name beside `full`, which no other program knows. */
const privateName = (full: string) => beside(full, ".", ".tmp");

/** The file a save wrote beside the notebook, ready to install. */
interface Prepared {
  /** The private name that holds it until the commit installs it. */
  readonly name: string;
  readonly file: Identity;
  readonly text: string;
  /** The text the file holds now, which another program may have written into it. */
  readonly read: () => Promise<string>;
  /** Gives the file the permissions of the one it replaces. */
  readonly permit: (mode: number) => Promise<void>;
}

/**
 * Writes `text` to a private file beside `full`, syncs it, and hands it to `commit`.
 *
 * The private file goes away afterwards only while it still holds that text, so an entry
 * a failed commit left there stays.
 */
async function writeReplacement(
  full: string,
  text: string,
  commit: (prepared: Prepared) => Promise<void>,
): Promise<Identity> {
  const name = privateName(full);
  const handle = await NodeFs.open(name, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  let file: Identity | undefined;

  try {
    await overwrite(handle, text);
    await handle.sync();
    file = await identity(handle);
    await commit({
      name,
      file,
      text,
      read: () => contents(handle),
      permit: (mode) => handle.chmod(mode),
    });
    return file;
  } finally {
    await handle.close();
    if (file === undefined || (await holds(name, { file, text }))) {
      await NodeFs.rm(name, { force: true });
    }
  }
}

/** The notebook's contents and file identity when the store last read or saved it. */
export interface Revision {
  readonly text: string;
  readonly file: Identity;
}

/** What a save, move or removal takes the file at its path to be. */
export interface Expected extends Revision {
  /**
   * Whether only the file itself counts. Otherwise another file with the same text does
   * too, as an editor that saves by renaming or a version control checkout leaves one.
   * Defaults to false.
   */
  readonly exact?: boolean;
}

/** Whether `found`, a file that holds `text`, is what `expected` describes. */
const meets = (expected: Expected, found: Identity, text: string) =>
  text === expected.text && (expected.exact !== true || same(found, expected.file));

class FileChanged extends Error {
  readonly gone: boolean;
  /** The absolute paths of the conflict copies the commit kept. */
  readonly copies: ReadonlyArray<string>;

  constructor(gone: boolean, copies: ReadonlyArray<string> = []) {
    super("The document's file changed while the host saved it");
    this.gone = gone;
    this.copies = copies;
  }
}

const isFileChanged = Schema.is(Schema.instanceOf(FileChanged));

/** The whole text of the file `handle` holds, read from its start. */
async function contents(handle: NodeFs.FileHandle) {
  const chunks: Array<Buffer> = [];

  for (let position = 0; ;) {
    const chunk = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);

    if (bytesRead === 0) {
      return Buffer.concat(chunks).toString("utf8");
    }
    chunks.push(chunk.subarray(0, bytesRead));
    position += bytesRead;
  }
}

/**
 * The text another program wrote into a removed file since it held `known`, or null when
 * it wrote none. An editor may be in the middle of its write, so the answer waits until two
 * reads 20 ms apart agree, a second at most.
 */
async function lateText(read: () => Promise<string>, known: string) {
  let text = await read();

  if (text === known) {
    return null;
  }
  for (let attempt = 0; attempt < 50; attempt++) {
    await NodeTimers.setTimeout(20);
    const next = await read();

    if (next === text) {
      break;
    }
    text = next;
  }

  return text;
}

/** Whether `name` names the prepared file, still holding the text the save wrote. */
async function holds(name: string, prepared: Pick<Prepared, "file" | "text">) {
  const handle = await NodeFs.open(name, O_RDONLY | O_NOFOLLOW).catch(() => null);

  if (handle === null) {
    return false;
  }
  try {
    const found = await handle.stat({ bigint: true });

    return (
      found.isFile() &&
      same(found, prepared.file) &&
      (await contents(handle)) === prepared.text
    );
  } finally {
    await handle.close();
  }
}

/**
 * Renames the entry at the private name `name` to a conflict copy beside `full`, where
 * the user sees it and discovery passes over it, and answers the copy's path.
 */
async function keepCopy(name: string, full: string) {
  const copy = beside(full, "", ".conflict");

  await Names.renameExclusive(name, copy);
  return copy;
}

/**
 * Renames the entry at `name` back to `full`, whatever its type. When another entry took
 * `full` meanwhile, it keeps the returned one as a conflict copy and answers its path.
 */
const giveBack = (name: string, full: string): Promise<ReadonlyArray<string>> =>
  Names.renameExclusive(name, full).then(
    () => [],
    async (error: unknown) => {
      if (errorCode(error) !== "EEXIST") {
        throw error;
      }
      return [await keepCopy(name, full)];
    },
  );

/**
 * Installs `prepared` at `full` only while the file there is `base`, and keeps every
 * version another program writes meanwhile. Fails with {@link FileChanged} on any
 * outcome other than a clean install.
 *
 * The commit holds the lock of the notebook's directory, so mori's own saves and moves
 * there take turns, and acts in four steps, each one system call:
 *
 * 1. It opens the file at `full` and checks its text, and its identity when `base` names
 *    one. The prepared file takes the permissions of that file.
 * 2. It exchanges the prepared file with the entry at `full`. The path now holds the
 *    prepared file, and the private name holds whatever the path held, which is the
 *    checked file unless another program renamed its own over the path since the check.
 * 3. When the private name holds the checked file and its text is still the base, the
 *    commit removes it, reads it once more through the handle it kept, and the save is
 *    done. A write that landed just before the removal goes back to the path in a file of
 *    its own, or stays as a conflict copy once the path holds something else.
 * 4. Otherwise it gives the path back. When the path no longer holds the prepared file,
 *    because another program renamed a file of its own over it or removed it since the
 *    exchange, the commit leaves the path alone and keeps the version it took as a
 *    conflict copy. Otherwise it exchanges the two entries back, so the path holds their
 *    version again with its identity, and inspects what came back to the private name.
 *    When that is its own file, still holding its text, it removes it, and keeps a write
 *    that landed just before the removal as a conflict copy. Anything else, a
 *    write into the prepared file or a file another program renamed over the path just
 *    before the exchange back, stays as a conflict copy.
 *
 * Once the commit exchanged back, it never changes the path again, so a file another
 * program puts there afterwards stays. The order of a file that came back and a file at
 * the path is unknown then, so the commit keeps both and the conflict names the copy.
 *
 * The path names a file at every instant, so a reader never finds the notebook missing
 * while it saves. The commit never renames over an entry, and removes only a file whose
 * text it just read as the base or as its own.
 *
 * One limit remains. A program that holds a descriptor to the file and writes through it
 * after the save is done writes to a file that no longer has a name. Every save that
 * replaces a file shares that limit.
 *
 * Without a `base`, the prepared file is renamed to `full` unless an entry is already
 * there.
 */
async function commitOver(
  full: string,
  prepared: Prepared,
  base: { readonly text: string; readonly file?: Identity } | null,
) {
  if (base === null) {
    await Names.renameExclusive(prepared.name, full).catch((error: unknown) => {
      throw errorCode(error) === "EEXIST" ? new FileChanged(false) : error;
    });
    return;
  }
  const held = await NodeFs.open(full, O_RDONLY | O_NOFOLLOW).catch(
    (error: unknown) => {
      throw errorCode(error) === "ENOENT" ? new FileChanged(true) : error;
    },
  );

  try {
    const found = await held.stat({ bigint: true });

    if (
      !found.isFile() ||
      (base.file !== undefined && !same(found, base.file)) ||
      (await contents(held)) !== base.text
    ) {
      throw new FileChanged(false);
    }
    await prepared.permit(Number(found.mode & 0o777n));

    await Names.exchange(prepared.name, full).catch((error: unknown) => {
      throw errorCode(error) === "ENOENT" ? new FileChanged(true) : error;
    });

    // Only this commit knows the private name, so it names the entry the path held.
    const swapped = await NodeFs.lstat(prepared.name, { bigint: true });

    if (same(swapped, found) && (await contents(held)) === base.text) {
      await NodeFs.unlink(prepared.name);
      const theirs = await lateText(() => contents(held), base.text);

      if (theirs !== null) {
        throw await restore(full, theirs, prepared);
      }
      return;
    }
    throw await yieldPath(full, prepared);
  } finally {
    await held.close();
  }
}

/** How often {@link commitAny} follows a file that comes and goes at the path. */
const followTries = 20;

/**
 * Installs `prepared` at `full` whatever file is there, and answers the identity of the one
 * it took, or null when there was none.
 *
 * One exchange puts the prepared file at the path, so no program is fast enough to keep it
 * from there, and the file it took goes unread. A path without a file takes a rename that
 * replaces nothing, and when a file appeared meanwhile, the exchange has its turn again.
 *
 * Only a regular file is taken. Anything else, such as a directory, stays, or goes back
 * when it came just before the exchange, and the commit fails.
 */
async function commitAny(full: string, prepared: Prepared): Promise<Identity | null> {
  const refused = () => new Error(NodePath.basename(full) + " is not a regular file");

  for (let tries = 1; tries <= followTries; tries++) {
    const there = await NodeFs.lstat(full, { bigint: true }).catch(absent);

    if (there !== null && !there.isFile()) {
      throw refused();
    }
    if (there !== null) {
      await prepared.permit(Number(there.mode & 0o777n));
    }

    if (await swap(prepared.name, full)) {
      const taken = await NodeFs.lstat(prepared.name, { bigint: true });

      if (taken.isFile()) {
        await NodeFs.unlink(prepared.name);
        return taken;
      }
      const yielded = await yieldPath(full, prepared);
      throw yielded.copies.length > 0 ? yielded : refused();
    }

    const created = await Names.renameExclusive(prepared.name, full).then(
      () => true,
      (error: unknown) => {
        if (errorCode(error) !== "EEXIST") {
          throw error;
        }
        return false;
      },
    );

    if (created) {
      return null;
    }
  }
  throw new FileChanged(false);
}

/**
 * Writes `text`, which another program wrote into a file as it was removed, to a new file
 * at `full`, and answers the conflict. The new file takes the place of `installed` when
 * that is still there as the save wrote it, or an empty path. When the path holds anything
 * else, the text stays beside it as a conflict copy.
 */
async function restore(
  full: string,
  text: string,
  installed: Pick<Prepared, "file" | "text"> | null,
): Promise<FileChanged> {
  const placed = await writeReplacement(full, text, (prepared) =>
    commitOver(full, prepared, installed),
  ).then(
    () => new FileChanged(false),
    (error: unknown) => {
      if (isFileChanged(error)) {
        return error;
      }
      throw error;
    },
  );

  if ((await NodeFs.readFile(full, "utf8").catch(absent)) === text) {
    return placed;
  }

  return new FileChanged(placed.gone, [...placed.copies, await writeCopy(full, text)]);
}

/** Writes `text` to a conflict copy beside `full` and answers the copy's path. */
async function writeCopy(full: string, text: string) {
  let copy = "";

  await writeReplacement(full, text, async (prepared) => {
    copy = await keepCopy(prepared.name, full);
  });

  return copy;
}

/**
 * Exchanges the entries at the private name `name` and at `full`, and answers false
 * when the path names nothing because another program removed it.
 */
const swap = (name: string, full: string) =>
  Names.exchange(name, full).then(
    () => true,
    (error: unknown) => {
      if (errorCode(error) !== "ENOENT") {
        throw error;
      }
      return false;
    },
  );

/**
 * Gives the path back after a commit that found another program's version, keeps every
 * version it cannot leave at the path as a conflict copy, and answers the conflict. See
 * step 4 of {@link commitOver}.
 */
async function yieldPath(full: string, prepared: Prepared) {
  const atPath = await NodeFs.lstat(full, { bigint: true }).catch(absent);

  if (atPath === null || !same(atPath, prepared.file)) {
    return new FileChanged(atPath === null, [await keepCopy(prepared.name, full)]);
  }
  if (!(await swap(prepared.name, full))) {
    return new FileChanged(true, [await keepCopy(prepared.name, full)]);
  }
  if (await holds(prepared.name, prepared)) {
    await NodeFs.unlink(prepared.name);
    const theirs = await lateText(prepared.read, prepared.text);

    return new FileChanged(
      false,
      theirs === null ? [] : [await writeCopy(full, theirs)],
    );
  }
  return new FileChanged(false, [await keepCopy(prepared.name, full)]);
}

/**
 * The decision to save over the version of a file whose text is `found`, or to write the
 * file again with null for one that is gone.
 *
 * It names the version, because another program can write a later one while a person
 * decides, and each person may have been asked about another.
 */
export const overwriting = (found: string | null): string =>
  `overwrite-${found === null ? "deleted" : SaveReceipts.hash([found]).slice(0, 12)}`;

/**
 * The decision to save over whatever the file holds at that moment, or to write it again.
 *
 * It takes a version nobody saw, so a store offers it only to someone whose decision came
 * too late, as with a program that writes the file faster than a person can answer.
 */
export const overwritingAny = "overwrite-any";

/** When the file at the absolute path `full` last changed, or null when it is gone. */
export const changedAt = (full: string): Promise<Date | null> =>
  NodeFs.stat(full).then(
    ({ mtime }) => mtime,
    () => null,
  );

/**
 * Replaces whatever file is at the absolute path `full` with `text`, or creates one, as
 * {@link overwritingAny} asks. See {@link commitAny}.
 */
export async function overwriteAt(
  full: string,
  text: string,
): Promise<{ readonly kind: "replaced"; readonly file: Identity } | Conflict> {
  return replacing(full, text, (prepared) => commitAny(full, prepared));
}

/**
 * Saves against the store's last observed revision, or asks the caller to resolve a
 * conflict. Another file with the same text is no conflict unless `expected` is `exact`.
 *
 * The save replaces only the file it read here: a write or a replacement by another
 * program that lands while the save commits makes it answer a {@link Conflict} with
 * their version at the path, including after the decision to overwrite. A file they wrote
 * in place keeps its identity. The conflict's copies are paths inside `root`. See
 * {@link commitOver} for the steps and their limits.
 *
 * A conflict also answers with `found`, the text at the path or null for no file. The
 * `decision` to replace that version is {@link overwriting} of it, {@link overwritingAny}
 * replaces whatever is there, and `reload` takes the file as it is.
 */
export async function save(
  root: string,
  path: string,
  text: string,
  expected: Expected | undefined,
  decision: string | undefined,
  bookmarkState?: string,
) {
  const any = decision === overwritingAny;
  // The choice of whatever is there needs no text, and a busy program could keep the host
  // from reading a whole one.
  const onDisk = any ? null : await read(root, path);
  const found = onDisk?.text ?? null;
  const there = any
    ? await NodeFs.lstat(await target(root, path), { bigint: true }).catch(absent)
    : (onDisk?.file ?? null);
  const continues =
    there !== null && expected !== undefined && same(there, expected.file);

  if (
    !any &&
    expected !== undefined &&
    (onDisk === null || !meets(expected, onDisk.file, onDisk.text))
  ) {
    if (decision === "reload" && onDisk !== null) {
      return { kind: "reloaded", ...onDisk } as const;
    }

    if (decision !== overwriting(found)) {
      return { kind: "conflict", gone: onDisk === null, copies: [], found } as const;
    }
  }

  const full = await target(root, path);
  const project =
    bookmarkState !== undefined && continues && full === NodePath.join(root, path)
      ? SaveReceipts.projectKey(root, await NodeFs.lstat(root, { bigint: true }))
      : undefined;
  const location =
    project === undefined ? undefined : SaveReceipts.hash([project, path]);
  const before = continues ? SaveReceipts.fileKey(there) : undefined;
  let after: string | undefined;
  const dropReceipt = async (file: string) => {
    if (bookmarkState !== undefined && location !== undefined) {
      await SaveReceipts.forget(bookmarkState, location, file);
    }
  };

  try {
    const file = await writeReplacement(full, text, async (prepared) => {
      // The receipt names the prepared inode. A later replacement at the path cannot inherit it.
      after = SaveReceipts.fileKey(prepared.file);
      if (bookmarkState !== undefined && location !== undefined && before && after) {
        await SaveReceipts.prepare(bookmarkState, location, before, after);
      }

      await Names.locked([NodePath.dirname(full)], async () => {
        if ((await target(root, path)) !== full) {
          throw new FileChanged(false);
        }
        if (!any) {
          return commitOver(full, prepared, onDisk);
        }
        const taken = await commitAny(full, prepared);

        // The receipt was for the file at the path before, which another one replaced.
        if (
          after !== undefined &&
          (taken === null || there === null || !same(taken, there))
        ) {
          await dropReceipt(after);
        }
      });
    });
    if (bookmarkState !== undefined && location !== undefined && before && after) {
      await SaveReceipts.forget(bookmarkState, location, before);
    }
    return { kind: "saved", file, text } as const;
  } catch (error) {
    if (after !== undefined) {
      await dropReceipt(after);
    }
    if (isFileChanged(error)) {
      return {
        kind: "conflict",
        gone: error.gone,
        copies: error.copies.map((copy) => NodePath.relative(root, copy)),
        // The copies are named even when the path holds nothing the host can read now.
        found: (await read(root, path).catch(() => null))?.text ?? null,
      } as const;
    }
    throw error;
  }
}

/**
 * Moves the file at `from` to `to` without replacing another entry, while it is still
 * the file `expected` names or, unless that is `exact`, another one with its text. It
 * keeps its identity, which the move answers. A text another program wrote into the
 * expected file moves with it.
 *
 * The move holds the locks of both directories, so mori's own saves and moves there
 * take turns. It refuses an entry at `from` that is not a regular file before changing
 * anything, then renames the entry at `from` to `to` in one step, which fails with code
 * `EEXIST` when an entry is there. Another program can replace the file at `from`
 * between the check and the rename, so the move checks the entry it renamed once more.
 * When that is not the checked file, it renames the entry back to `from` as it is, a
 * symbolic link or directory included. When another entry took `from` meanwhile, the
 * returned entry stays beside it as a conflict copy, which discovery passes over.
 *
 * The notebook has a visible name at every instant, so a process stopped during a move
 * leaves it at `from` or at `to`.
 *
 * Answers a {@link Conflict}, moving nothing, when another program replaced the file at
 * `from` since the store recorded it or during the move, or removed it. Its copies are paths inside
 * `root`. Without `expected`, the file at `from` moves. Fails with an error
 * {@link isReservedName} accepts, moving nothing, when `to` names a {@link reserved} file
 * or directory.
 */
export async function move(
  root: string,
  from: string,
  to: string,
  expected: Expected | undefined,
): Promise<{ readonly kind: "moved"; readonly file: Identity } | Conflict> {
  const source = await target(root, from).catch(absent);

  if (source === null) {
    return { kind: "conflict", gone: true, copies: [] };
  }
  const destination = await target(root, to);

  refuseReserved(root, destination);

  return Names.locked(
    [NodePath.dirname(source), NodePath.dirname(destination)],
    async () => {
      const checked = await NodeFs.lstat(source, { bigint: true }).catch(absent);

      if (checked === null) {
        return { kind: "conflict", gone: true, copies: [] };
      }

      if (!checked.isFile()) {
        throw new Error(from + " is not a regular file");
      }

      if (expected !== undefined && !same(checked, expected.file)) {
        const there = expected.exact === true ? null : await read(root, from);

        if (
          there === null ||
          !same(there.file, checked) ||
          !meets(expected, there.file, there.text)
        ) {
          return { kind: "conflict", gone: false, copies: [] };
        }
      }

      if ((await target(root, to)) !== destination) {
        throw new Error("The document's new directory changed while the host moved it");
      }

      try {
        await Names.renameExclusive(source, destination);
      } catch (error) {
        if (errorCode(error) === "EEXIST") {
          throw Object.assign(new Error("A file already exists at " + to), {
            code: "EEXIST",
          });
        }
        // The new directory may have gone too, which is no change to the document's file.
        if (
          errorCode(error) === "ENOENT" &&
          (await NodeFs.lstat(source).catch(absent)) === null
        ) {
          return { kind: "conflict", gone: true, copies: [] };
        }
        throw error;
      }
      const found = await NodeFs.lstat(destination, { bigint: true }).catch(absent);

      if (found === null) {
        return { kind: "conflict", gone: true, copies: [] };
      }

      if (same(found, checked)) {
        const { dev, ino, birthtimeNs } = checked;

        return { kind: "moved", file: { dev, ino, birthtimeNs } };
      }

      const copies = await giveBack(destination, source);

      return {
        kind: "conflict",
        gone: false,
        copies: copies.map((copy) => NodePath.relative(root, copy)),
      };
    },
  );
}

/**
 * Removes the file at `path` while it holds the text of `base`. The file itself has to be
 * the one `base` names only when `base` is `exact` or has no text. A path that names
 * nothing counts as removed.
 *
 * Answers a {@link Conflict}, removing nothing, when another program changed the text, so
 * nobody's work goes with a document its reader never saw it in.
 *
 * The removal holds the lock of the file's directory, so it takes turns with mori's own
 * saves and moves there. It checks the file, renames the entry to a private name, checks
 * what it took once more and only then unlinks it. Anything else it took goes back to the
 * path. When another entry took the path meanwhile, the one it took stays beside it as a
 * conflict copy. A file the disk refuses to unlink goes back too, and the removal fails.
 * A text another program wrote just before the unlink, which the handle the removal kept
 * still shows, goes back to the path in a new file.
 *
 * One limit remains, which every removal shares. A program that opened the file before and
 * writes into it after the removal is done writes to a file that no longer has a name.
 */
export async function remove(
  root: string,
  path: string,
  base: Expected | { readonly file: Identity; readonly text?: undefined },
): Promise<{ readonly kind: "removed" } | Conflict> {
  const full = await target(root, path).catch(absent);

  if (full === null) {
    return { kind: "removed" };
  }
  const conflict = (copies: ReadonlyArray<string> = []): Conflict => ({
    kind: "conflict",
    gone: false,
    copies: copies.map((copy) => NodePath.relative(root, copy)),
  });

  const outcome = await Names.locked([NodePath.dirname(full)], async () => {
    const found = await NodeFs.lstat(full, { bigint: true }).catch(absent);

    if (found === null) {
      return null;
    }
    if (
      !found.isFile() ||
      ((base.text === undefined || base.exact === true) && !same(base.file, found))
    ) {
      return conflict();
    }
    const held =
      base.text === undefined
        ? undefined
        : await NodeFs.open(full, O_RDONLY | O_NOFOLLOW);

    try {
      // The file the handle holds is the one the text was read from.
      const file = held === undefined ? base.file : await identity(held);
      const unchanged = async () =>
        same(file, found) &&
        (held === undefined || (await contents(held)) === base.text);

      if (!(await unchanged())) {
        return conflict();
      }
      const name = privateName(full);

      await Names.renameExclusive(full, name);

      if (
        !same(await NodeFs.lstat(name, { bigint: true }), file) ||
        !(await unchanged())
      ) {
        return conflict(await giveBack(name, full));
      }
      try {
        await NodeFs.unlink(name);
      } catch (error) {
        await giveBack(name, full);
        throw error;
      }
      if (held !== undefined && base.text !== undefined) {
        const theirs = await lateText(() => contents(held), base.text);

        if (theirs !== null) {
          return conflict((await restore(full, theirs, null)).copies);
        }
      }
      return null;
    } finally {
      await held?.close();
    }
  }).catch(absent);

  return outcome ?? { kind: "removed" };
}
