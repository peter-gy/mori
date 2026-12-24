/**
 * When a call that follows a runtime or a run has nothing left to wait for.
 *
 * A person can replace the runtime a call waits for, and a host can stop keeping the run
 * it follows. Neither says so by name, so a call that waited for one id would go on until
 * its budget is gone.
 *
 * This module has no runtime imports, so `specs/RunWait.tla.ts` checks it as it ships.
 *
 * @module
 */

/** A runtime as the agent's stream shows it. */
interface Runtime {
  readonly id: string;
  readonly state: { readonly status: string };
}

/** What a call remembers of the runtime it waits for. */
export interface Awaited {
  /** The runtime that was over before, which the stream still shows for a moment. */
  readonly previous: string | undefined;
  /** Whether the stream started over since the call began to wait. */
  readonly reset: boolean;
}

/**
 * Whether the runtime a call waits for is ready, over, or gone.
 *
 * Any runtime but the previous one counts, since a person who restarts the runtime leaves
 * the call the new one. A host shows no runtime for a moment between two of them. It has
 * forgotten the runtime only when its stream started over and is complete without one, as
 * after the host itself restarted.
 */
export const runtimeSettled = (
  { phase, runtime }: { readonly phase: string; readonly runtime: Runtime | null },
  { previous, reset }: Awaited,
): boolean =>
  runtime === null
    ? reset && phase === "live"
    : runtime.id !== previous &&
      (runtime.state.status === "ready" || runtime.state.status === "ended");

/** What a call remembers of the run it follows. */
export interface Followed {
  readonly id: string;
  /** The runtime the host runs it in, or undefined when the call does not know. */
  readonly runtime: string | undefined;
  /** Whether the stream has shown the run. */
  readonly seen: boolean;
  /** Whether the stream has shown its runtime, which it does before the run. */
  readonly reached: boolean;
  /** Whether the stream started over since the host took the run. */
  readonly reset: boolean;
}

/** The part of a notebook's state that says what became of a run. */
interface Shown {
  readonly phase: string;
  readonly runtime: { readonly id: string } | null;
  readonly runs: ReadonlyMap<string, { readonly state: { readonly status: string } }>;
}

/** What the call remembers after the stream showed `state`. */
export const following = (state: Shown, run: Followed): Followed => ({
  ...run,
  seen: run.seen || state.runs.has(run.id),
  reached: run.reached || (state.runtime !== null && state.runtime.id === run.runtime),
});

/**
 * Whether the host no longer keeps the run: a complete state lacks it, though the stream
 * has shown it, or has started over, or has gone on to another runtime. Until then the
 * run may still arrive, also in a runtime that the stream has yet to show.
 */
export const runLost = (
  state: Shown,
  { id, runtime, seen, reached, reset }: Followed,
): boolean =>
  state.phase === "live" &&
  !state.runs.has(id) &&
  (seen ||
    reset ||
    (reached && state.runtime !== null && state.runtime.id !== runtime));

/** Whether the run completed or will never show that it did. */
export const runOver = (state: Shown, run: Followed): boolean =>
  state.runs.get(run.id)?.state.status === "completed" || runLost(state, run);
