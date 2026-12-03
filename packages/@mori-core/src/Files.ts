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
 * A synced temporary file beside it is installed in its place, so a reader never sees
 * part of either file. Answers null when another program changed or created the file
 * first, which keeps their version. See {@link commitOver} for the steps and their
 * limits.
 */
export async function replaceAt(
  full: string,
  text: string,
  base: string | null,
): Promise<Identity | null> {
  try {
    return await writeReplacement(full, text, (temporary, prepared) =>
      commitOver(
        full,
        { name: temporary, file: prepared, text },
        base === null ? null : { text: base },
      ),
    );
  } catch (error) {
    if (isFileChanged(error)) {
      return null;
    }
    throw error;
  }
}

/** A private name beside `full`, which no other program knows. */
const beside = (full: string, kind: "tmp" | "displaced") =>
  `${full}.${NodeCrypto.randomBytes(8).toString("hex")}.${kind}`;

async function writeReplacement(
  full: string,
  text: string,
  commit: (temporary: string, file: Identity) => Promise<void>,
): Promise<Identity> {
  const temporary = beside(full, "tmp");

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

/** Links `file` at `full` unless a file is already there, and answers whether it did. */
async function link(file: string, full: string) {
  try {
    await NodeFs.link(file, full);
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") {
      return false;
    }
    throw error;
  }
}

/**
 * Moves the file at the private name `name` back to `full` unless another file took
 * `full` meanwhile, keeping its identity. A file that cannot go back stays at `name`,
 * beside the file that took its place.
 */
async function putBack(name: string, full: string) {
  if (await link(name, full)) {
    await NodeFs.unlink(name);
  }
}

/** The file the save wrote beside the notebook, ready to install. */
interface Prepared {
  readonly name: string;
  readonly file: Identity;
  readonly text: string;
}

/**
 * Installs `prepared` at `full` only while the file there is `base`, and keeps every
 * version another program writes meanwhile. Fails with {@link FileChanged} on any
 * outcome other than a clean install.
 *
 * The commit opens the file at `full` and checks its text, and its identity when `base`
 * names one. It then renames the file at `full` to a private name and links the prepared
 * file at `full`. The rename moves whatever is there, so a file another editor renamed
 * into place after the check is moved aside instead of destroyed, and the commit links it
 * back. The link fails when another program created a file at `full` meanwhile, and then
 * their file stays.
 *
 * After the link, the commit reads the file it checked once more. A write that reached
 * it since the check makes the commit take its own file away again and link the checked
 * file back, so it keeps its identity and bookmarks keep finding it. When another
 * program wrote the commit's own file or took `full` during that, both versions stay:
 * one at `full` and the other beside it under its private name, which ends in
 * `.displaced`. The commit never renames over a file and removes only a file whose text
 * it just read as the base or as its own.
 *
 * Two limits remain. Between the rename and the link, `full` names no file, so a
 * program that opens it then without creating it finds nothing. A program that holds a
 * descriptor to a file and writes after the commit last read it, as the commit removes
 * that file, writes to a file that no longer has a name. Every save that replaces a
 * file shares that limit with this one.
 *
 * Without a `base`, the prepared file is linked at `full`, which fails when another
 * program created a file there first.
 */
async function commitOver(
  full: string,
  prepared: Prepared,
  base: { readonly text: string; readonly file?: Identity } | null,
) {
  if (base === null) {
    if (!(await link(prepared.name, full))) {
      throw new FileChanged(false);
    }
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
    const displaced = beside(full, "displaced");

    await NodeFs.rename(full, displaced).catch((error: unknown) => {
      throw errorCode(error) === "ENOENT" ? new FileChanged(true) : error;
    });

    // Only this commit knows the private name, so it still names the file the rename moved.
    if (!same(await NodeFs.lstat(displaced, { bigint: true }), found)) {
      await putBack(displaced, full);
      throw new FileChanged(false);
    }

    const installed = await link(prepared.name, full).catch(async (error: unknown) => {
      await putBack(displaced, full);
      throw error;
    });

    if (!installed) {
      if ((await contents(held)) === base.text) {
        await NodeFs.unlink(displaced);
      }
      throw new FileChanged(false);
    }

    if ((await contents(held)) === base.text) {
      await NodeFs.unlink(displaced);
      return;
    }
    await takeBack(full, displaced, prepared);
    throw new FileChanged(false);
  } finally {
    await held.close();
  }
}

/**
 * Takes the prepared file away from `full` again and links the file at `displaced` back,
 * after another program wrote that file in place during the commit.
 */
async function takeBack(full: string, displaced: string, prepared: Prepared) {
  const installed = beside(full, "displaced");

  try {
    await NodeFs.rename(full, installed);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      throw error;
    }
    await putBack(displaced, full);
    return;
  }
  const handle = await NodeFs.open(installed, O_RDONLY | O_NOFOLLOW);
  let ours: boolean;

  try {
    ours =
      same(await handle.stat({ bigint: true }), prepared.file) &&
      (await contents(handle)) === prepared.text;
  } finally {
    await handle.close();
  }

  if (ours) {
    await putBack(displaced, full);
    await NodeFs.unlink(installed);
  } else {
    // Another program wrote the installed file or replaced it. Theirs is the newer version.
    await putBack(installed, full);
  }
}

/**
 * Saves against the store's last observed revision, or asks the caller to resolve a
 * conflict.
 *
 * The save replaces only the file it read here: a write or a replacement by another
 * program that lands while the save commits makes it answer a conflict with their
 * version at the path, including after an `overwrite` decision. A file they wrote in
 * place keeps its identity. See {@link commitOver} for the steps and their limits.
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
      await commitOver(full, { name: temporary, file: prepared, text }, onDisk);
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

const random = () => NodeCrypto.randomBytes(8).toString("hex");

/**
 * Renames the entry at the private name `name` to a conflict copy beside `full`, where
 * the user sees it.
 */
const keepCopy = (name: string, full: string) =>
  Names.renameExclusive(name, `${full}.${random()}.conflict`);

/**
 * Moves the file at `from` to `to` without replacing another entry, while it is still
 * the file `expected` names, and answers whether it moved. It keeps its identity.
 *
 * The move holds the locks of both directories, so mori's own saves and moves there
 * take turns. It refuses an entry at `from` that is not a regular file before changing
 * anything, then renames the entry at `from` to `to` in one step, which fails with code
 * `EEXIST` when an entry is there. Another program can replace the file at `from`
 * between the check and the rename, so the move checks the entry it renamed once more.
 * When that is not the checked file, it renames the entry back to `from` as it is, a
 * symbolic link or directory included. When another entry took `from` meanwhile, the
 * returned entry stays beside it as a conflict copy.
 *
 * The notebook has a visible name at every instant, so a process stopped during a move
 * leaves it at `from` or at `to`.
 *
 * Answers false, moving nothing, when another program replaced the file at `from`
 * since the store recorded it or during the move. Without `expected`, the file at
 * `from` moves.
 */
export async function move(
  root: string,
  from: string,
  to: string,
  expected: Identity | undefined,
): Promise<boolean> {
  const source = await target(root, from);
  const destination = await target(root, to);

  return Names.locked(
    [NodePath.dirname(source), NodePath.dirname(destination)],
    async () => {
      const checked = await NodeFs.lstat(source, { bigint: true });

      if (!checked.isFile()) {
        throw new Error(from + " is not a regular file");
      }

      if (expected !== undefined && !same(checked, expected)) {
        return false;
      }

      if ((await target(root, to)) !== destination) {
        throw new Error("The notebook's new directory changed while the host moved it");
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
        return true;
      }

      await Names.renameExclusive(destination, source).catch((error: unknown) => {
        if (errorCode(error) !== "EEXIST") {
          throw error;
        }
        return keepCopy(destination, source);
      });

      return false;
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
