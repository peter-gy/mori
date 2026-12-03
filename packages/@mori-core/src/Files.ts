/**
 * The file operations of a host's store, kept inside its project root.
 *
 * Each operation resolves and checks the path inside the project root. Reads and
 * writes through a handle verify that it still names the regular file opened with
 * symlink following disabled. The open retries when an editor replaces the file.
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
    throw new Error("Expected a relative notebook path inside the project");
  }

  const directory = await NodeFs.realpath(NodePath.dirname(full));
  const resolved = NodePath.join(directory, NodePath.basename(full));

  if (!within(NodePath.relative(root, resolved))) {
    throw new Error("The notebook's directory is outside the project");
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
 * meanwhile is opened again, twice at most. A file this open created is never
 * replaced, so a mismatch then fails at once.
 */
async function openVerified(root: string, path: string, flags: number) {
  const retries = (flags & O_CREAT) === 0 ? 2 : 0;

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
      throw new Error("The notebook file kept changing while the host opened it");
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
 * a file is already there.
 */
export async function create(
  root: string,
  path: string,
  text: string,
): Promise<Identity> {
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
 * A synced temporary file beside it is renamed into place, so a reader sees the old file
 * or the new one, never part of either. Answers null when another program changed or
 * created the file first, which keeps their version.
 */
export async function replaceAt(
  full: string,
  text: string,
  base: string | null,
): Promise<Identity | null> {
  try {
    return await writeReplacement(full, text, (temporary) =>
      commitOver(full, temporary, base === null ? null : { text: base }),
    );
  } catch (error) {
    if (isFileChanged(error)) {
      return null;
    }
    throw error;
  }
}

async function writeReplacement(
  full: string,
  text: string,
  commit: (temporary: string, file: Identity) => Promise<void>,
): Promise<Identity> {
  const temporary = `${full}.${NodeCrypto.randomBytes(8).toString("hex")}.tmp`;

  try {
    const handle = await NodeFs.open(
      temporary,
      O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW,
      0o600,
    );
    try {
      await overwrite(handle, text);
      await handle.sync();
      const file = await identity(handle);
      await commit(temporary, file);
      return file;
    } finally {
      await handle.close();
    }
  } finally {
    await NodeFs.rm(temporary, { force: true });
  }
}

/** The notebook's contents and file identity when the store last read or saved it. */
export interface Revision {
  readonly text: string;
  readonly file: Identity;
}

class FileChanged extends Error {
  readonly gone: boolean;

  constructor(gone: boolean) {
    super("The notebook file changed while the host saved it");
    this.gone = gone;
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
 * Renames `temporary` over `full` only while the file there is `base`, and puts back a
 * write that reaches `base` before the rename.
 *
 * The check opens the file at `full` and compares its text, and its identity when `base`
 * names one, with `base`.
 * The rename can only follow, so a program that writes the file in place can still
 * write between the check and the rename. The held file is read again after the rename,
 * and when its text changed, that text is renamed back over `full` and the commit fails
 * with {@link FileChanged}. A program that replaces the file by renaming another over it
 * between the check and the rename is not detected: no POSIX call renames only over a
 * given file.
 *
 * Without a `base`, the temporary file is linked at `full`, which fails when another
 * program created a file there first.
 */
async function commitOver(
  full: string,
  temporary: string,
  base: { readonly text: string; readonly file?: Identity } | null,
) {
  if (base === null) {
    await NodeFs.link(temporary, full).catch((error: unknown) => {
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
    await NodeFs.rename(temporary, full);
    const after = await contents(held);

    if (after !== base.text) {
      await writeReplacement(full, after, (restored) => NodeFs.rename(restored, full));
      throw new FileChanged(false);
    }
  } finally {
    await held.close();
  }
}

/**
 * Saves against the store's last observed revision, or asks the caller to resolve a
 * conflict.
 *
 * The save replaces only the file it read here: a write by another program that lands
 * before the rename makes the save answer a conflict with that write still in the file,
 * including after an `overwrite` decision. See {@link commitOver} for the one ordering it
 * cannot detect.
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
      return { kind: "conflict", gone: onDisk === null } as const;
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
    const file = await writeReplacement(full, text, async (temporary, prepared) => {
      // The receipt names the prepared inode. A later replacement at the path cannot inherit it.
      after = SaveReceipts.fileKey(prepared);
      if (bookmarkState !== undefined && location !== undefined && before && after) {
        await SaveReceipts.prepare(bookmarkState, location, before, after);
      }

      if ((await target(root, path)) !== full) {
        throw new FileChanged(false);
      }
      await commitOver(full, temporary, onDisk);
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
      return { kind: "conflict", gone: error.gone } as const;
    }
    throw error;
  }
}

/**
 * Moves the file at `from` to `to` without replacing another file, while it is still
 * the file `expected` names, and answers whether it moved. It keeps its identity.
 *
 * Answers false, moving nothing, when another program replaced the file at `from`
 * since the store recorded it. Without `expected`, the file at `from` moves.
 * Linking refuses an existing target with code `EEXIST`. When the old name cannot
 * be removed, the new link is removed again, so the file keeps one name.
 */
export async function move(
  root: string,
  from: string,
  to: string,
  expected: Identity | undefined,
): Promise<boolean> {
  const source = await target(root, from);
  const destination = await target(root, to);
  const before = await NodeFs.lstat(source, { bigint: true });

  if (!before.isFile()) {
    throw new Error(from + " is not a regular file");
  }

  if (expected !== undefined && !same(before, expected)) {
    return false;
  }

  await NodeFs.link(source, destination);

  try {
    for (const [path, full] of [
      [to, destination],
      [from, source],
    ] as const) {
      const now = await NodeFs.lstat(full, { bigint: true });

      if ((await target(root, path)) !== full || !same(now, before)) {
        throw new Error("The notebook file was replaced while the host moved it");
      }
    }

    await NodeFs.unlink(source);
  } catch (error) {
    await NodeFs.unlink(destination);
    throw error;
  }

  return true;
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
   * The first attempt records what the deletion owes: the path, its handout, and its
   * file. Every attempt acts on that alone. It removes the file while the path still
   * belongs to that handout and still names that file, and once another notebook took
   * the path, or the file went or was replaced, it removes nothing. An attempt that
   * fails leaves the deletion owed.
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

      if (obligation === undefined && path !== null && entry !== undefined) {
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
