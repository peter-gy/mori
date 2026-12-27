/**
 * Reads a value of a stock marimo notebook, which has no operation for it.
 *
 * A scratch run executes the code of {@link Python.exporting}, which writes the value into
 * a file of the spool. marimo runs one thing at a time and shows a run's bindings before
 * the run ends, so the code sees the revision that the stream shows as its execution
 * starts. A name that holds another revision once the run ended was bound meanwhile.
 *
 * The composite's own Python engine and the sampler of a link both read this way, each
 * through its own stream.
 *
 * @module
 */
import type * as Transfer from "@mori/core/Transfer";
import type { Capture } from "@mori/core/Value";
import type { Scope } from "effect";
import { Effect } from "effect";
import * as Python from "./Python.ts";
import type * as Spool from "./Spool.ts";

/** A revision, as any stream carries it. */
interface Revision {
  readonly execution_id: string;
  readonly update: number;
}

/** What a read needs to know of an execution. */
interface Execution {
  readonly run_id: string | null;
  readonly state:
    | { readonly status: "queued" | "running" }
    | {
        readonly status: "completed";
        readonly started_at: string | null;
        readonly outcome: {
          readonly kind: string;
          readonly error?: { readonly message: string };
        };
      };
}

/** Whether both are known and name one revision. */
export const same = (a: Revision | undefined, b: Revision | undefined) =>
  a !== undefined &&
  b !== undefined &&
  a.execution_id === b.execution_id &&
  a.update === b.update;

/** A notebook as somebody who follows its stream sees it. */
export interface Place<E> {
  /** The scratch executions that the stream showed and did not remove. */
  readonly executions: () => Iterable<Execution>;
  readonly revision: (name: string) => Revision | undefined;
  /** Calls `changed` after each record, until the function it answers is called. */
  readonly watch: (changed: () => void) => () => void;
  /** Waits until a record makes `test` true. */
  readonly until: (test: () => boolean) => Effect.Effect<void, E>;
  /** Submits scratch code and answers its run. The run is given up with the scope. */
  readonly submit: (code: string) => Effect.Effect<string, E, Scope.Scope>;
}

/** What came of a read. */
export type Answer =
  | {
      readonly _tag: "Value";
      readonly value: Capture;
      readonly revision: Revision;
      readonly at: string | null;
    }
  /** The name was bound anew, from the revision the code saw, when that is known. */
  | { readonly _tag: "Moved"; readonly from: Revision | undefined }
  | { readonly _tag: "Refused"; readonly message: string }
  /** Somebody stopped the run. */
  | { readonly _tag: "Stopped" };

/** Reads what `name` holds in `place` through `file`. */
export const read = Effect.fnUntraced(function* <E>(
  place: Place<E>,
  name: string,
  file: Spool.Export,
): Effect.fn.Return<Answer, E | Transfer.TransferError, Scope.Scope> {
  /** What the name held as each run started, since a start can come before its run's id. */
  const starts = new Map<string, Revision | undefined>();
  const note = () => {
    for (const { run_id: run, state } of place.executions()) {
      if (run !== null && state.status !== "queued" && !starts.has(run)) {
        // A connection that dropped can show the execution only once it completed, when
        // the name may already be bound again.
        starts.set(run, state.status === "running" ? place.revision(name) : undefined);
      }
    }
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      note();

      return place.watch(note);
    }),
    (unwatch) => Effect.sync(unwatch),
  );
  const run = yield* place.submit(Python.exporting(name, file));
  const state = () => {
    for (const execution of place.executions()) {
      if (execution.run_id === run) {
        return execution.state;
      }
    }

    return undefined;
  };

  // A cell can take any time before the read's turn comes, so nothing here bounds it.
  yield* place.until(() => state()?.status === "completed");
  const ended = state();
  const from = starts.get(run);

  if (ended?.status !== "completed" || ended.outcome.kind === "cancelled") {
    return { _tag: "Stopped" };
  }
  if (from === undefined || !same(from, place.revision(name))) {
    return { _tag: "Moved", from };
  }
  if (ended.outcome.kind !== "succeeded") {
    return {
      _tag: "Refused",
      message: ended.outcome.error?.message ?? `The run was ${ended.outcome.kind}`,
    };
  }

  return {
    _tag: "Value",
    value: yield* file.receive,
    revision: from,
    at: ended.started_at,
  };
});
