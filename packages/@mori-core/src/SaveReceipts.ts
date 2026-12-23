/**
 * Identifies local notebook files across atomic saves.
 *
 * A save writes a replacement file and exchanges it with the old one, so the file at a
 * path gets a new identity with every save. Before the exchange, {@link prepare} records
 * a receipt that names the replacement's first ancestor, and {@link origin} reads it
 * back, so a link that names the first file still finds the notebook. Receipts live in
 * a private `notebook-sources-v1` directory of the host's state, keyed by hashes, and
 * hold no paths.
 *
 * @module
 */
import * as Crypto from "node:crypto";
import type { BigIntStats, Stats } from "node:fs";
import * as Fs from "node:fs/promises";
import * as Path from "node:path";

/** The fields that distinguish a file or directory from a replacement at its path. */
export type FileIdentity = Pick<BigIntStats, "dev" | "ino" | "birthtimeNs">;

/** Hashes the fields of a local source locator. */
export const hash = (fields: ReadonlyArray<string>) =>
  Crypto.createHash("sha256").update(JSON.stringify(fields)).digest("base64url");

/** Identifies a verified file, or returns undefined when its birth time is unavailable. */
export const fileKey = ({ dev, ino, birthtimeNs }: FileIdentity) =>
  birthtimeNs > 0n ? hash([String(dev), String(ino), String(birthtimeNs)]) : undefined;

/** Identifies a project at its canonical directory. */
export const projectKey = (root: string, { dev, ino, birthtimeNs }: FileIdentity) =>
  birthtimeNs > 0n
    ? hash([root, String(dev), String(ino), String(birthtimeNs)])
    : undefined;

const directory = (stateDir: string) => Path.join(stateDir, "notebook-sources-v1");
const receipt = (stateDir: string, location: string, file: string) =>
  Path.join(directory(stateDir), hash([location, file]));

const isPrivate = (stat: Stats) =>
  stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;

/** Returns the first file in a save lineage, falling back to the current file. */
export async function origin(stateDir: string, location: string, file: string) {
  try {
    const parent = await Fs.lstat(directory(stateDir));
    if (!parent.isDirectory() || !isPrivate(parent)) {
      return file;
    }
    const handle = await Fs.open(
      receipt(stateDir, location, file),
      Fs.constants.O_RDONLY | Fs.constants.O_NOFOLLOW | Fs.constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (stat.isFile() && isPrivate(stat) && stat.size === 43) {
        const bytes = Buffer.alloc(43);
        const { bytesRead } = await handle.read(bytes);
        const value = bytes.toString("ascii");
        if (bytesRead === bytes.length && /^[\w-]{43}$/.test(value)) {
          return value;
        }
      }
    } finally {
      await handle.close();
    }
  } catch {
    return file;
  }
  return file;
}

/**
 * Records the origin of a file prepared for atomic installation at the same path.
 *
 * A save never fails for its receipt. Without one, a link that names an earlier file no
 * longer finds the notebook, and its reader is told so.
 */
export async function prepare(
  stateDir: string,
  location: string,
  before: string,
  after: string,
) {
  const first = await origin(stateDir, location, before);
  try {
    const parent = directory(stateDir);
    await Fs.mkdir(parent, { recursive: true, mode: 0o700 });
    const stat = await Fs.lstat(parent);
    if (!stat.isDirectory() || !isPrivate(stat)) {
      return;
    }
    await Fs.writeFile(receipt(stateDir, location, after), first, {
      flag: "wx",
      mode: 0o600,
    });
  } catch {
    return;
  }
}

/**
 * Discards a receipt once its file will no longer be installed at this path. One that
 * cannot be removed names a file that is gone, so nothing reads it.
 */
export async function forget(stateDir: string, location: string, file: string) {
  try {
    const parent = await Fs.lstat(directory(stateDir));
    if (parent.isDirectory() && isPrivate(parent)) {
      await Fs.rm(receipt(stateDir, location, file), { force: true });
    }
  } catch {
    return;
  }
}
