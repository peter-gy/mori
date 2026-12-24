/**
 * Reads the discovery records in a directory, as marimo's own discovery accepts them.
 *
 * A record counts while it is a regular file in a private directory, belongs to this user
 * alone, and names a loopback URL. Whether its process runs is a separate question.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { Option, Predicate, Schema } from "effect";
import { Schemas } from "../Protocol.ts";
import type * as Protocol from "../Protocol.ts";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schemas.HostRecord));

/** Answers undefined for a file that is gone, and passes any other failure on. */
const absent = (error: unknown): undefined => {
  if (!Predicate.hasProperty(error, "code") || error.code !== "ENOENT") {
    throw error;
  }
};

const isPrivate = ({ uid, mode }: { readonly uid: number; readonly mode: number }) =>
  uid === process.getuid?.() && (mode & 0o077) === 0;

/** The files with a record in `directory`: each one's path by a name for its content. */
export async function list(directory: string): Promise<ReadonlyMap<string, string>> {
  const files = new Map<string, string>();
  const folder = await NodeFs.lstat(directory).catch(absent);

  if (folder?.isDirectory() !== true || !isPrivate(folder)) {
    return files;
  }
  const names = (await NodeFs.readdir(directory).catch(absent)) ?? [];

  await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => {
        const path = NodePath.join(directory, name);
        const stat = await NodeFs.lstat(path).catch(absent);

        if (stat?.isFile() === true && isPrivate(stat)) {
          // A file that was replaced is another one.
          files.set(`${stat.ino} ${stat.mtimeMs} ${name}`, path);
        }
      }),
  );

  return files;
}

/**
 * Whether `url` names an API on this machine and nothing else. It checks the text, since
 * parsing reads other spellings of an address as this one.
 */
const isLoopback = (url: string) =>
  /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[^\\\s?#]*)?$/.test(url) &&
  URL.canParse(url);

/** The record in the file at `path`, or undefined when it holds none. */
export async function read(path: string): Promise<Protocol.HostRecord | undefined> {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFs.constants;

  try {
    const file = await NodeFs.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);

    try {
      const stat = await file.stat();
      const record =
        stat.isFile() && isPrivate(stat)
          ? decode(await file.readFile("utf8"))
          : Option.none();

      return Option.getOrUndefined(Option.filter(record, ({ url }) => isLoopback(url)));
    } finally {
      await file.close();
    }
  } catch {
    // One unreadable file says nothing about the others.
    return undefined;
  }
}
