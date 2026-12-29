/**
 * Keeps a DuckDB database open until the last call on it has settled.
 *
 * DuckDB runs a call on a thread of its own, and closing a connection or an instance
 * under a call can crash the process. The owner of a database runs all work on its
 * connections through one {@link Calls} and closes them in {@link Calls.close}.
 *
 * @module
 */
import { Effect } from "effect";
import type * as Backend from "@mori/core/Backend";
import { settled } from "./internal/driver.ts";

/** The work in progress on one DuckDB database. */
export interface Calls {
  /**
   * Runs work that waits for every call it makes. Its signal aborts with `signal` and once
   * the database closes, after which other work is refused.
   */
  readonly run: <A>(
    work: (signal: AbortSignal) => Promise<A>,
    signal?: AbortSignal,
  ) => Promise<A>;
  /** Runs work as an effect, which waits for the work also when it is interrupted. */
  readonly settled: <A>(
    work: (signal: AbortSignal) => Promise<A>,
  ) => Effect.Effect<A, Backend.BackendError>;
  /** Whether the database closes or has closed. */
  readonly closing: () => boolean;
  /**
   * Refuses new work, aborts the work in progress, and runs `release` once that has
   * settled. Waits for it no longer than the limit, and work that never settles leaves
   * the database open.
   */
  readonly close: (release: () => void) => Effect.Effect<void>;
}

/** Makes the calls of one database, whose close waits at most `limit` milliseconds. */
export const make = (limit = 1000): Calls => {
  const ended = new AbortController();
  const open = new Set<Promise<unknown>>();

  const run: Calls["run"] = async (work, signal) => {
    if (ended.signal.aborted) {
      throw new Error("The database is closed");
    }
    const running = work(
      signal === undefined ? ended.signal : AbortSignal.any([signal, ended.signal]),
    );

    open.add(running);
    try {
      return await running;
    } finally {
      open.delete(running);
    }
  };

  return {
    run,
    settled: (work) => settled((signal) => run(work, signal)),
    closing: () => ended.signal.aborted,
    close: (release) =>
      Effect.suspend(() => {
        ended.abort();
        const released = Promise.allSettled(open).then(release);

        return Effect.promise(() => released).pipe(
          Effect.interruptible,
          Effect.timeoutOption(limit),
          Effect.asVoid,
        );
      }),
  };
};
