/**
 * The runs an agent's call waits for: the one it started, or the ones its change caused.
 *
 * A host tags a run with the `Idempotency-Key` of the request that made it. A run
 * without one is the runtime's own, as when a reactive runtime reruns the readers of a
 * value that changed. {@link caused} counts the runs that carry the change's key and the
 * runtime's own runs of the cells the change reaches, and leaves out every run another
 * request made, so an agent never reports a person's run as its own.
 *
 * @module
 */
import type { NotebookState } from "@mori/clients/Session";
import { Context, Effect } from "effect";
import * as Digest from "./Digest.ts";
import type * as Hosts from "./Hosts.ts";

/**
 * How long one call waits in all, for a runtime, a run, and whatever else, in
 * milliseconds. MCP clients give a call 60 seconds by default, and the answer has to
 * arrive within them.
 */
export const Patience = Context.Reference<number>("@mori/agent/Runs/Patience", {
  defaultValue: () => 48_000,
});

/** When the call that is running stops waiting, in milliseconds since the epoch. */
const Deadline = Context.Reference<number>("@mori/agent/Runs/Deadline", {
  defaultValue: () => Infinity,
});

/** Runs a call whose waits share one {@link Patience}. */
export const within = <A, E, Req>(call: Effect.Effect<A, E, Req>) =>
  Effect.flatMap(Patience, (patience) =>
    Effect.provideService(call, Deadline, Date.now() + patience),
  );

/** How long a change waits for a run it may cause to appear. */
const onset = 1500;

/**
 * Waits for `predicate` on the notebook's stream, answering whether it held in time: for
 * `timeout` at most, and never past the deadline of the call.
 */
export const until = (
  opened: Hosts.Watched,
  predicate: (state: NotebookState) => boolean,
  timeout = 48_000,
) =>
  Effect.flatMap(Deadline, (deadline) =>
    Effect.promise((signal) =>
      opened.session
        .waitFor(
          predicate,
          Math.max(0, Math.min(timeout, deadline - Date.now())),
          signal,
        )
        .then(
          () => true,
          () => false,
        ),
    ),
  );

/** Whether one of the run's executions waits for an answer. */
const asking = (state: NotebookState, runId: string) =>
  state.inputs
    .values()
    .some(
      (input) =>
        input.status === "pending" &&
        state.executions.get(input.execution_id)?.run_id === runId,
    );

const settled = (state: NotebookState, runId: string) =>
  state.runs.get(runId)?.state.status === "completed" || asking(state, runId);

/** What to do about the run a reply shows, or null when nothing is left. */
const next = (state: NotebookState, run: ReturnType<typeof Digest.runs>) => {
  if (run === null) {
    return null;
  }
  if (run.status !== "completed") {
    return asking(state, run.id)
      ? "The run waits for input. Answer it with notebook_interact (`input`) and an id from `pending_inputs`."
      : "The run is still going. Call notebook_read (`changes`) with this cursor and run to wait for it.";
  }
  if (run.more !== undefined) {
    return "Call notebook_read (`cells`) with `more` for the results shown as one `line`.";
  }
  return run.executions.some((execution) => "line" in execution)
    ? "Call notebook_read (`cells`) for a whole result."
    : null;
};

/**
 * The run's results once it completes or asks for input, or how to follow it. With
 * `brief`, each result is a line and the values it bound.
 */
export const finished = (
  opened: Hosts.Watched,
  runId: string,
  options: Digest.RunsOptions = {},
) =>
  Effect.gen(function* () {
    yield* Effect.annotateCurrentSpan("run_id", runId);
    yield* until(opened, (state) => settled(state, runId));
    const { state, cursor } = opened.session;
    const record = state.runs.get(runId);
    if (record === undefined) {
      return {
        run: { id: runId, status: "unknown", executions: [] },
        cursor,
        next: "The host no longer keeps the run. Call notebook_read for the cells' results.",
      };
    }
    const run = Digest.runs(state, [record], options);
    return { run, cursor, next: next(state, run) };
  });

/** A change an agent made. */
export interface Change {
  /** The runs there were before it. */
  readonly before: ReadonlySet<string>;
  /** The key the host took it under. */
  readonly requestId: string | null;
  /** The cells it changed, and the ones that read them. */
  readonly cells: ReadonlySet<string>;
}

/**
 * The runs that began before a commit, which `before` names. A host answers a commit with
 * a rerun of the same cells that still waits, and that run reads the new value.
 */
export const begun = ({ runs }: Pick<NotebookState, "runs">): ReadonlySet<string> =>
  new Set(
    runs
      .values()
      .filter((run) => run.state.status !== "queued")
      .map((run) => run.id),
  );

/** The runs `change` caused so far, oldest first. */
export const caused = (
  state: Pick<NotebookState, "runs" | "requests" | "executions">,
  { before, requestId, cells }: Change,
) =>
  [...state.runs.values()].filter((run) => {
    if (before.has(run.id)) {
      return false;
    }
    const key = state.requests.get(run.id);
    return key === undefined
      ? run.origin.kind === "runtime" &&
          state.executions
            .values()
            .some(
              ({ run_id, cell_id }) =>
                run_id === run.id && cell_id !== null && cells.has(cell_id),
            )
      : key === requestId;
  });

/** The runs `change` causes on a host that reruns cells itself, as one run, or null. */
export const followups = (
  opened: Hosts.Watched,
  change: Change,
  options: Digest.RunsOptions = {},
) =>
  Effect.gen(function* () {
    const { session } = opened;
    const started =
      session.state.runtime?.state.status === "ready" &&
      (yield* until(opened, (state) => caused(state, change).length > 0, onset));
    if (started) {
      yield* until(opened, (state) =>
        caused(state, change).every((run) => settled(state, run.id)),
      );
    }
    const { state, cursor } = session;
    const run = Digest.runs(state, caused(state, change), options);
    return { run, cursor, next: next(state, run) };
  });
