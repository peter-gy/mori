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
 * from the handle it used, in its {@link Ledger}, so a later deletion acts only on that
 * file:
 *
 * ```ts
 * const ledger = Files.ledger();
 *
 * ledger.own("model.js", await Files.create(root, "model.js", text));
 * // ...
 * await ledger.delete(root, notebookId, "model.js"); // removes nothing once another file took the name
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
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
 * Opens `path` with `flags`, refusing a symbolic link, and answers the handle once
 * the path, resolved again, still names the regular file it opened. A file replaced
 * meanwhile, as by a save that races the open, is opened again, eight times at most. A
 * file this open created is never replaced, so a mismatch then fails at once.
 */
async function openVerified(root: string, path: string, flags: number) {
  const retries = (flags & O_CREAT) === 0 ? 8 : 0;

  for (let attempt = 0; ; attempt++) {
    const handle = await NodeFs.open(
      await target(root, path),
      flags | O_NOFOLLOW,
      0o600,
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

    if (attempt >= retries) {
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
  const handle = await openVerified(root, path, O_RDONLY).catch(absent);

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
 */
export async function create(
  root: string,
  path: string,
  text: string,
): Promise<Identity> {
  refuseReserved(root, await target(root, path));
  const handle = await openVerified(root, path, O_RDWR | O_CREAT | O_EXCL);

  try {
    await overwrite(handle, text);
    await handle.sync();

    return await identity(handle);
  } finally {
    await handle.close();
  }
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
  try {
    const file = await writeReplacement(full, text, (prepared) =>
      Names.locked([NodePath.dirname(full)], () =>
        commitOver(full, prepared, base === null ? null : { text: base }),
      ),
    );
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
    await commit({ name, file, text });
    return file;
  } finally {
    await handle.close();
    if (file === undefined || (await holds(name, { name, file, text }))) {
      await NodeFs.rm(name, { force: true });
    }
  }
}

/** The notebook's contents and file identity when the store last read or saved it. */
export interface Revision {
  readonly text: string;
  readonly file: Identity;
}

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

/** Whether `name` names the prepared file, still holding the text the save wrote. */
async function holds(name: string, prepared: Prepared) {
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
 * Installs `prepared` at `full` only while the file there is `base`, and keeps every
 * version another program writes meanwhile. Fails with {@link FileChanged} on any
 * outcome other than a clean install.
 *
 * The commit holds the lock of the notebook's directory, so mori's own saves and moves
 * there take turns, and acts in four steps, each one system call:
 *
 * 1. It opens the file at `full` and checks its text, and its identity when `base` names
 *    one.
 * 2. It exchanges the prepared file with the entry at `full`. The path now holds the
 *    prepared file, and the private name holds whatever the path held, which is the
 *    checked file unless another program renamed its own over the path since the check.
 * 3. When the private name holds the checked file and its text is still the base, the
 *    commit removes it and the save is done.
 * 4. Otherwise it gives the path back. When the path no longer holds the prepared file,
 *    because another program renamed a file of its own over it or removed it since the
 *    exchange, the commit leaves the path alone and keeps the version it took as a
 *    conflict copy. Otherwise it exchanges the two entries back, so the path holds their
 *    version again with its identity, and inspects what came back to the private name.
 *    When that is its own file, still holding its text, it removes it. Anything else, a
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
 * One limit remains. A program that holds a descriptor to a file and writes through it
 * after the commit last read that file, as the commit removes it, writes to a file that
 * no longer has a name. Every save that replaces a file shares that limit.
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

    await Names.exchange(prepared.name, full).catch((error: unknown) => {
      throw errorCode(error) === "ENOENT" ? new FileChanged(true) : error;
    });

    // Only this commit knows the private name, so it names the entry the path held.
    const swapped = await NodeFs.lstat(prepared.name, { bigint: true });

    if (same(swapped, found) && (await contents(held)) === base.text) {
      await NodeFs.unlink(prepared.name);
      return;
    }
    throw await yieldPath(full, prepared);
  } finally {
    await held.close();
  }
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
    return new FileChanged(false);
  }
  return new FileChanged(false, [await keepCopy(prepared.name, full)]);
}

/**
 * Saves against the store's last observed revision, or asks the caller to resolve a
 * conflict.
 *
 * The save replaces only the file it read here: a write or a replacement by another
 * program that lands while the save commits makes it answer a {@link Conflict} with
 * their version at the path, including after an `overwrite` decision. A file they wrote
 * in place keeps its identity. The conflict's copies are paths inside `root`. See
 * {@link commitOver} for the steps and their limits.
 */
export async function save(
  root: string,
  path: string,
  text: string,
  expected: Revision | undefined,
  decision: string | undefined,
  bookmarkState?: string,
) {
  const onDisk = await read(root, path);
  const continues =
    onDisk !== null && expected !== undefined && same(onDisk.file, expected.file);

  if (expected !== undefined && (!continues || onDisk?.text !== expected.text)) {
    if (decision === "reload" && onDisk !== null) {
      return { kind: "reloaded", ...onDisk } as const;
    }

    if (decision !== "overwrite") {
      return { kind: "conflict", gone: onDisk === null, copies: [] } as const;
    }
  }

  const full = await target(root, path);
  const project =
    bookmarkState !== undefined && continues && full === NodePath.join(root, path)
      ? SaveReceipts.projectKey(root, await NodeFs.lstat(root, { bigint: true }))
      : undefined;
  const location =
    project === undefined ? undefined : SaveReceipts.hash([project, path]);
  const before = continues ? SaveReceipts.fileKey(onDisk.file) : undefined;
  let after: string | undefined;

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
        await commitOver(full, prepared, onDisk);
      });
    });
    if (bookmarkState !== undefined && location !== undefined && before && after) {
      await SaveReceipts.forget(bookmarkState, location, before);
    }
    return { kind: "saved", file, text } as const;
  } catch (error) {
    if (bookmarkState !== undefined && location !== undefined && after) {
      await SaveReceipts.forget(bookmarkState, location, after);
    }
    if (isFileChanged(error)) {
      return {
        kind: "conflict",
        gone: error.gone,
        copies: error.copies.map((copy) => NodePath.relative(root, copy)),
      } as const;
    }
    throw error;
  }
}

/**
 * Moves the file at `from` to `to` without replacing another entry, while it is still
 * the file `expected` names. It keeps its identity.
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
 * `from` since the store recorded it or during the move. Its copies are paths inside
 * `root`. Without `expected`, the file at `from` moves. Fails with an error
 * {@link isReservedName} accepts, moving nothing, when `to` names a {@link reserved} file
 * or directory.
 */
export async function move(
  root: string,
  from: string,
  to: string,
  expected: Identity | undefined,
): Promise<{ readonly kind: "moved" } | Conflict> {
  const source = await target(root, from);
  const destination = await target(root, to);

  refuseReserved(root, destination);

  return Names.locked(
    [NodePath.dirname(source), NodePath.dirname(destination)],
    async () => {
      const checked = await NodeFs.lstat(source, { bigint: true });

      if (!checked.isFile()) {
        throw new Error(from + " is not a regular file");
      }

      if (expected !== undefined && !same(checked, expected)) {
        return { kind: "conflict", gone: false, copies: [] };
      }

      if ((await target(root, to)) !== destination) {
        throw new Error("The document's new directory changed while the host moved it");
      }

      await Names.renameExclusive(source, destination).catch((error: unknown) => {
        throw errorCode(error) === "EEXIST"
          ? Object.assign(new Error("A file already exists at " + to), {
              code: "EEXIST",
            })
          : error;
      });
      const found = await NodeFs.lstat(destination, { bigint: true });

      if (same(found, checked)) {
        return { kind: "moved" };
      }

      const copies = await Names.renameExclusive(destination, source).then(
        () => [],
        async (error: unknown) => {
          if (errorCode(error) !== "EEXIST") {
            throw error;
          }
          return [NodePath.relative(root, await keepCopy(destination, source))];
        },
      );

      return { kind: "conflict", gone: false, copies };
    },
  );
}

/**
 * Removes the file at `path` while it is still the file `file` names, without
 * following a symbolic link. Answers false, removing nothing, when the path names no
 * file or another one, as after the file went and a new one took its name.
 */
export async function remove(root: string, path: string, file: Identity) {
  const full = await target(root, path).catch(absent);

  if (full === null) {
    return false;
  }

  const found = await NodeFs.lstat(full, { bigint: true }).catch(absent);

  if (found === null || !same(file, found)) {
    return false;
  }

  await NodeFs.unlink(full).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
  });

  return true;
}

/**
 * The files a store gave its notebooks, by path, and the deletions it still owes, by
 * notebook id.
 *
 * Each handout of a path gets a token of its own, so a deletion of one notebook never
 * acts on a later notebook at the same path. A path leaves the ledger once its
 * deletion settles or its file moves, so the ledger holds only what the store holds.
 */
export interface Ledger {
  /** Records `file` as a new handout of `path`. */
  readonly own: (path: string, file: Identity) => void;
  /** Records `file` as the file at `path`, which the store wrote or read again. */
  readonly refresh: (path: string, file: Identity) => void;
  /** Hands the file at `from` out again at `to`, which it moved to keeping its identity. */
  readonly move: (from: string, to: string) => void;
  /**
   * Deletes the file the store recorded for `notebookId`, and answers the path the
   * deletion released, or null when it released none.
   *
   * `path` is the notebook's path while the catalog lists it, and null once it left.
   * An attempt with a path records what the deletion owes: the path, its handout, and the
   * file there now, which a save or a move may have changed since an earlier attempt.
   * One without a path acts on what the last such attempt recorded. An attempt removes
   * the file while the path still belongs to that handout and still names that file, and
   * once another notebook took the path, or the file went or was replaced, it removes
   * nothing. An attempt that fails leaves the deletion owed.
   */
  readonly delete: (
    root: string,
    notebookId: string,
    path: string | null,
  ) => Promise<string | null>;
}

/** Makes an empty {@link Ledger}. */
export function ledger(): Ledger {
  const owned = new Map<string, { readonly token: number; file: Identity }>();
  const owed = new Map<
    string,
    { readonly path: string; readonly token: number; readonly file: Identity }
  >();
  let handouts = 0;

  const own = (path: string, file: Identity) => {
    handouts += 1;
    owned.set(path, { token: handouts, file });
  };

  return {
    own,
    refresh: (path, file) => {
      const entry = owned.get(path);

      if (entry === undefined) {
        own(path, file);
      } else {
        entry.file = file;
      }
    },
    move: (from, to) => {
      const moved = owned.get(from);

      owned.delete(from);

      if (moved !== undefined) {
        own(to, moved.file);
      }
    },
    delete: async (root, notebookId, path) => {
      let obligation = owed.get(notebookId);
      const entry = path === null ? undefined : owned.get(path);

      if (path !== null && entry !== undefined) {
        obligation = { path, token: entry.token, file: entry.file };
        owed.set(notebookId, obligation);
      }

      if (obligation === undefined) {
        return null;
      }

      const settled = obligation;
      const released = owned.get(settled.path)?.token === settled.token;

      if (released) {
        await remove(root, settled.path, settled.file);
        owned.delete(settled.path);
      }
      owed.delete(notebookId);

      return released ? settled.path : null;
    },
  };
}
