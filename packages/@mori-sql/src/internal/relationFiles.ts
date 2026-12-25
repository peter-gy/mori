/** Owns one directory of immutable result snapshots for a database session. @module */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { Effect } from "effect";
import { attempt } from "./driver.ts";

/** How much of a result a SQL host retains for the viewer. */
export interface Retention {
  rows: number;
  bytes: number;
}

/** A result keeps its first million rows and stops growing past 256 MiB of stored data. */
export const retention: Retention = { rows: 1_000_000, bytes: 256 * 1024 * 1024 };

export const open = Effect.fnUntraced(function* () {
  const root = yield* Effect.acquireRelease(
    attempt(() => Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-results-"))),
    (path) => Effect.promise(() => Fs.rm(path, { recursive: true, force: true })),
  );

  const directory = (revision: string) => {
    if (!/^[\w-]+$/.test(revision)) {
      throw new Error("Invalid SQL result revision");
    }
    return Path.join(root, revision);
  };

  const path = (revision: string) => Path.join(directory(revision), "result.db");
  const release = (revision: string) =>
    Fs.rm(directory(revision), { recursive: true, force: true });

  return {
    /** The directory that goes with the session, for files no one revision owns. */
    root,
    /** Where the session keeps a database of its own, which goes with the results. */
    scratch: Path.join(root, "scratch.db"),
    path,
    release,
    /** Makes room for a revision's files and answers the path to write. */
    async create(revision: string) {
      await Fs.mkdir(directory(revision));
      return path(revision);
    },
  };
});

/** The directory a session's results live in. */
export type Files = Effect.Success<ReturnType<typeof open>>;
