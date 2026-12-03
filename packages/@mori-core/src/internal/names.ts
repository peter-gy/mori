/**
 * Changes to the names in a directory that never replace an entry, and the lock that
 * keeps mori's own changes to one directory apart.
 *
 * Node and Bun rename only over whatever the new name holds, so these calls reach the
 * C library through [koffi](https://koffi.dev), a foreign function interface that
 * runs in both: `renamex_np` on macOS and `renameat2` on Linux. Each call is one
 * system call on the calling thread, which returns as soon as the file system has
 * changed the names.
 *
 * A file system that cannot exchange names or rename without replacing, as some
 * network and FAT volumes, fails the call with code `ENOTSUP`, and nothing changes. A
 * probe on the first call for each file system catches one that accepts the flags but
 * replaces a file instead.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import * as NodeUtil from "node:util";
import { Predicate } from "effect";

type Rename = (from: string, to: string, flags: number) => number;
type Flock = (fd: number, operation: number) => number;

interface Calls {
  readonly rename: Rename;
  readonly flock: Flock;
  readonly errno: () => number;
  readonly exchange: number;
  readonly exclusive: number;
}

let loaded: Promise<Calls> | undefined;

const load = () =>
  (loaded ??= (async () => {
    const { default: koffi } = await import("koffi");

    if (process.platform === "darwin") {
      const libc = koffi.load("libSystem.B.dylib");
      const rename: Rename = libc.func(
        "int renamex_np(const char *from, const char *to, unsigned int flags)",
      );
      const flock: Flock = libc.func("int flock(int fd, int operation)");

      return {
        rename,
        flock,
        errno: () => koffi.errno(),
        // RENAME_SWAP and RENAME_EXCL from <stdio.h>.
        exchange: 0x2,
        exclusive: 0x4,
      };
    }

    if (process.platform === "linux") {
      const libc = koffi.load("libc.so.6");
      const renameat2: (
        fromDirectory: number,
        from: string,
        toDirectory: number,
        to: string,
        flags: number,
      ) => number = libc.func(
        "int renameat2(int olddirfd, const char *from, int newdirfd, const char *to, unsigned int flags)",
      );
      const flock: Flock = libc.func("int flock(int fd, int operation)");
      const AT_FDCWD = -100;

      return {
        rename: (from, to, flags) => renameat2(AT_FDCWD, from, AT_FDCWD, to, flags),
        flock,
        errno: () => koffi.errno(),
        // RENAME_EXCHANGE and RENAME_NOREPLACE from <linux/fs.h>.
        exchange: 0x2,
        exclusive: 0x1,
      };
    }

    throw new Error("Saving notebook files needs macOS or Linux");
  })());

/** A Node-style error for the `errno` a call of `syscall` failed with. */
function failure(errno: number, syscall: string, path: string, dest?: string) {
  const code = NodeUtil.getSystemErrorName(-errno);
  // Linux answers EINVAL for a flag the file system does not implement. Every call
  // here names two entries of one directory, so no other cause applies.
  const unsupported =
    code === "ENOTSUP" ||
    code === "EOPNOTSUPP" ||
    (process.platform === "linux" && code === "EINVAL");

  if (unsupported) {
    return Object.assign(
      new Error(
        `The file system at ${path} cannot ${syscall === "flock" ? "lock a directory" : "exchange or rename files without replacing one"}, which mori needs to save without losing another program's write`,
      ),
      { code: "ENOTSUP", errno, syscall, path },
    );
  }

  return Object.assign(
    new Error(`${code}: ${syscall} ${path}${dest === undefined ? "" : " -> " + dest}`),
    { code, errno, syscall, path },
  );
}

async function call(from: string, to: string, flag: "exchange" | "exclusive") {
  const calls = await load();

  if (calls.rename(from, to, calls[flag]) !== 0) {
    throw failure(calls.errno(), "rename", from, to);
  }
}

const text = (file: string) => NodeFs.readFile(file, "utf8").catch(() => null);

/** The outcome of probing each file system, by device. */
const probes = new Map<bigint, Promise<void>>();

const unsupported = (directory: string) =>
  Object.assign(
    new Error(
      `The file system at ${directory} reports that it exchanges two files but replaces one instead, so mori cannot change notebook files there without risking another program's write`,
    ),
    { code: "ENOTSUP" },
  );

/**
 * Checks once per file system that it exchanges two files and refuses to rename over
 * one, as it reports. Some drivers, such as macOS's FAT driver, accept the flags and
 * rename over the target instead.
 *
 * The probe uses two private files in `directory`, named like a stopped save's, and
 * removes them.
 */
async function probe(directory: string) {
  const { dev } = await NodeFs.stat(directory, { bigint: true });
  let probed = probes.get(dev);

  if (probed === undefined) {
    probed = (async () => {
      const random = NodeCrypto.randomBytes(8).toString("hex");
      const a = NodePath.join(directory, `.mori-probe-a.${random}.tmp`);
      const b = NodePath.join(directory, `.mori-probe-b.${random}.tmp`);

      try {
        await NodeFs.writeFile(a, "a", { flag: "wx", mode: 0o600 });
        await NodeFs.writeFile(b, "b", { flag: "wx", mode: 0o600 });
        await call(a, b, "exchange");

        if ((await text(a)) !== "b" || (await text(b)) !== "a") {
          throw unsupported(directory);
        }
        const refused = await call(a, b, "exclusive").then(
          () => false,
          (error: unknown) =>
            Predicate.hasProperty(error, "code") && error.code === "EEXIST",
        );

        if (!refused || (await text(a)) !== "b") {
          throw unsupported(directory);
        }
      } finally {
        await NodeFs.rm(a, { force: true });
        await NodeFs.rm(b, { force: true });
      }
    })();
    probes.set(dev, probed);
    // A probe that could not run, as in a directory it may not write, tries again later.
    probed.catch((error: unknown) => {
      if (!Predicate.hasProperty(error, "code") || error.code !== "ENOTSUP") {
        probes.delete(dev);
      }
    });
  }

  return probed;
}

async function rename(from: string, to: string, flag: "exchange" | "exclusive") {
  await probe(NodePath.dirname(from));
  await call(from, to, flag);
}

/**
 * Swaps the entries at `a` and `b` in one step, whatever their types. Fails with code
 * `ENOENT` when either name holds nothing.
 */
export const exchange = (a: string, b: string) => rename(a, b, "exchange");

/**
 * Renames the entry at `from` to `to`, whatever its type, and fails with code `EEXIST`
 * when `to` holds an entry.
 */
export const renameExclusive = (from: string, to: string) =>
  rename(from, to, "exclusive");

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_PATIENCE_MS = 30_000;

/** The in-process holder of each directory's lock, as the promise of its release. */
const holders = new Map<string, Promise<void>>();

async function acquire(directory: string): Promise<() => Promise<void>> {
  for (;;) {
    const holder = holders.get(directory);

    if (holder === undefined) {
      break;
    }
    await holder;
  }
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  holders.set(directory, released);

  const unlock = async (handle?: NodeFs.FileHandle) => {
    try {
      await handle?.close();
    } finally {
      holders.delete(directory);
      release();
    }
  };

  let handle: NodeFs.FileHandle | undefined;
  try {
    const calls = await load();
    handle = await NodeFs.open(directory, NodeFs.constants.O_RDONLY);
    const deadline = Date.now() + LOCK_PATIENCE_MS;

    for (let wait = 1; calls.flock(handle.fd, LOCK_EX | LOCK_NB) !== 0;) {
      const errno = calls.errno();

      if (NodeUtil.getSystemErrorName(-errno) !== "EAGAIN") {
        throw failure(errno, "flock", directory);
      }
      if (Date.now() > deadline) {
        throw new Error(`Another program kept ${directory} locked for 30 seconds`);
      }
      await NodeTimers.setTimeout(wait);
      wait = Math.min(wait * 2, 50);
    }
  } catch (error) {
    await unlock(handle);
    throw error;
  }
  const held = handle;

  return () => unlock(held);
}

/**
 * Runs `work` while this process holds the lock of each of `directories`, so no other
 * mori save or move changes their names meanwhile.
 *
 * The lock is an advisory `flock` on each directory, taken in path order, which the
 * system releases when the process ends. Other programs do not take it.
 */
export async function locked<A>(
  directories: ReadonlyArray<string>,
  work: () => Promise<A>,
): Promise<A> {
  const releases: Array<() => Promise<void>> = [];

  try {
    for (const directory of [...new Set(directories)].sort()) {
      releases.push(await acquire(directory));
    }
    return await work();
  } finally {
    for (const release of releases.reverse()) {
      await release();
    }
  }
}
