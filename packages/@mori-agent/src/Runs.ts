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
import { StreamRefused } from "@mori/clients/Client";
import { SessionTimeout } from "@mori/clients/Session";
import type { NotebookState } from "@mori/clients/Session";
import { Context, Effect, Schema } from "effect";
import * as Digest from "./Digest.ts";
import type * as Hosts from "./Hosts.ts";
import * as Waits from "./internal/waits.ts";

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

/**
 * Runs a call whose waits share one {@link Patience}, and `more` milliseconds on top when
 * the call asked for them.
 */
export const within = <A, E, Req>(call: Effect.Effect<A, E, Req>, more = 0) =>
  Effect.flatMap(Patience, (patience) =>
    Effect.provideService(call, Deadline, Date.now() + patience + more),
  );

/**
 * How long a request may take when the call's budget is nearly spent, in milliseconds. A
 * request cut off at once would leave its outcome open for no reason.
 */
const grace = 2500;

/** Sends a request that ends with the call's budget, and then fails with `late`. */
export const answered = <A, E, Req, Late>(
  request: Effect.Effect<A, E, Req>,
  late: () => Late,
) =>
  Effect.flatMap(Deadline, (deadline) =>
    deadline === Infinity
      ? request
      : Effect.timeoutOrElse(request, {
          duration: Math.max(grace, deadline - Date.now()),
          orElse: () => Effect.fail(late()),
        }),
  );

/** How long a change waits for a run it may cause to appear. */
const onset = 1500;

/** Why a wait ran out of time: the host said nothing, or was still out of reach. */
const isLate = Schema.is(Schema.Union([SessionTimeout, StreamRefused]));

/** Whether the notebook's stream ended for good, so that a wait on it hears nothing more. */
const over = ({ session }: Hosts.Watched) => session.state.status === "closed";

/**
 * Waits for `predicate` on the notebook's stream, answering whether it held: for `timeout`
 * at most, and never past the deadline of the call.
 *
 * It answers false at once when the stream ends for good, as {@link finished} tells the
 * agent. A predicate that throws is a defect.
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
          (error: unknown) => {
            if (over(opened) || isLate(error)) {
              return false;
            }
            throw error;
          },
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

/** How long a runtime may take to follow the one that ended, in milliseconds. */
const succession = 500;

/** Whether the notebook's stream starts over while the scope is open. */
const startingOver = ({ session }: Hosts.Watched) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      let reset = session.state.phase !== "live";
      const stop = session.subscribe((_state, event) => {
        reset ||= event?.event === "reset";
      });
      return { stop, happened: () => reset };
    }),
    ({ stop }) => Effect.sync(stop),
  );

/**
 * Waits until the notebook's runtime is ready or over, and answers what it is then.
 *
 * It follows the runtime the notebook has, so one that a person restarts meanwhile counts
 * once its replacement is ready. `previous` is the runtime that was over before.
 */
export const runtime = (opened: Hosts.Watched, previous: string | undefined) =>
  Effect.gen(function* () {
    const over = yield* startingOver(opened);
    let last = previous;
    for (;;) {
      const before = last;
      const settled = yield* until(opened, (state) =>
        Waits.runtimeSettled(state, { previous: before, reset: over.happened() }),
      );
      const now = opened.session.state.runtime;
      const status = now?.state.status;
      if (!settled || status === "ready") {
        return now;
      }
      if (now !== null && status !== "ended") {
        // The next one is on its way already.
        continue;
      }
      const failed =
        now?.state.status === "ended" && now.state.outcome.kind === "failed";
      const replaced =
        !failed &&
        (yield* until(
          opened,
          (state) => state.runtime !== null && state.runtime.id !== now?.id,
          succession,
        ));
      if (!replaced) {
        return opened.session.state.runtime;
      }
      last = now?.id ?? before;
    }
  }).pipe(Effect.scoped);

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

/** Why the notebook's stream ended for good, or null while it goes on. */
export const closed = (opened: Hosts.Watched) => {
  const { error } = opened.session;
  return !over(opened)
    ? null
    : error instanceof Error
      ? error.message
      : "It closes when the host stops or can no longer be found.";
};

/** What to do about a run whose end the notebook's stream closed too early to show. */
const unseen = (opened: Hosts.Watched) =>
  `The notebook's stream closed before the run ended, so what became of the run is unknown. ${closed(opened)} Call notebook_read, which opens the stream again, before you run anything.`;

/**
 * The run's results once it completes or asks for input, or how to follow it. With
 * `brief`, each result is a line and the values it bound.
 *
 * A run whose stream closed under the wait has the status `unknown`, with the results that
 * arrived until then: nobody waits for it any more, so it is not said to go on.
 */
export const finished = (
  opened: Hosts.Watched,
  runId: string,
  options: Digest.RunsOptions = {},
) =>
  Effect.gen(function* () {
    yield* Effect.annotateCurrentSpan("run_id", runId);
    const isDropped = opened.session.dropped(runId);
    yield* until(opened, (state) => settled(state, runId) || isDropped());
    const { state, cursor } = opened.session;
    const record = state.runs.get(runId);
    if (over(opened) && !settled(state, runId)) {
      const shown = record === undefined ? null : Digest.runs(state, [record], options);
      return {
        run: { id: runId, executions: [], ...shown, status: "unknown" },
        cursor,
        next: unseen(opened),
      };
    }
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
    const runs = caused(state, change);
    const run = Digest.runs(state, runs, options);
    return run !== null && over(opened) && !runs.every(({ id }) => settled(state, id))
      ? { run: { ...run, status: "unknown" }, cursor, next: unseen(opened) }
      : { run, cursor, next: next(state, run) };
  });
