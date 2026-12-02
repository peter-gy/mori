/** Owns one directory of immutable result snapshots for a database session. @module */
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import { Effect } from "effect";
import { attempt } from "./session.ts";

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
    path,
    release,
    async capture<A>(revision: string, write: (path: string) => Promise<A>) {
      await Fs.mkdir(directory(revision));
      try {
        return await write(path(revision));
      } catch (error) {
        await release(revision);
        throw error;
      }
    },
  };
});
