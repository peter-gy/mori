/** The result tables a notebook's runs keep for its readers. @module */
import type * as Backend from "@mori/core/Backend";
import type * as Protocol from "@mori/core/Protocol";
import type * as Relations from "@mori/protocol/Relations";
import { Cause, Effect, Semaphore } from "effect";
import type { Evaluated } from "./session.ts";

/** More concurrent reads of one retained result than any client issues. */
const sharedReads = 1024;

export interface Entry {
  readonly runId: Protocol.RunId;
  readonly relation: Relations.Descriptor;
  readonly source: Evaluated["source"];
  /** The cell that produced it, absent for scratch code. */
  readonly cell?: { readonly id: Protocol.CellId; readonly fingerprint: string };
  /** The session generation it was computed in. */
  readonly generation: number;
}

/**
 * Holds each table until its run is forgotten. A table's files never change, so any
 * number of reads share them, and they are deleted once the last read let go.
 */
export const make = (
  releaseFiles: (revision: string) => Effect.Effect<void, Backend.BackendError>,
) => {
  /** A read takes one permit of its entry, and `forget` takes them all. */
  const entries = new Map<
    Protocol.ExecutionId,
    Entry & { readonly reads: Semaphore.Semaphore }
  >();

  return {
    add: (executionId: Protocol.ExecutionId, entry: Entry) => {
      entries.set(executionId, {
        ...entry,
        reads: Semaphore.makeUnsafe(sharedReads),
      });
    },
    /** Reads an execution's table, or answers null once that revision is gone. */
    read: <A>(
      executionId: Protocol.ExecutionId,
      revision: string,
      use: (entry: Entry) => Effect.Effect<A, Backend.BackendError>,
    ) =>
      Effect.suspend(() => {
        const entry = entries.get(executionId);
        if (entry?.relation.revision !== revision) {
          return Effect.succeed(null);
        }
        return Effect.suspend(() =>
          entries.get(executionId) === entry ? use(entry) : Effect.succeed(null),
        ).pipe(entry.reads.withPermits(1));
      }),
    forget: (runId: Protocol.RunId) =>
      Effect.gen(function* () {
        for (const [executionId, { reads, relation, ...entry }] of entries) {
          if (entry.runId === runId) {
            // Removed first, so that no new read can find it.
            entries.delete(executionId);
            yield* releaseFiles(relation.revision).pipe(
              Effect.catch((error) =>
                Effect.logWarning("mori.sql.release_failed", Cause.fail(error)).pipe(
                  Effect.annotateLogs({ execution_id: executionId }),
                ),
              ),
              reads.withPermits(sharedReads),
            );
          }
        }
      }),
  };
};
