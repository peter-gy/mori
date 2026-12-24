/**
 * When a call that waits for a runtime has nothing left to wait for.
 *
 * A person can replace the runtime a call waits for, and a host can forget it. Neither
 * says so by name, so a call that waited for one id would go on until its budget is gone.
 * What became of a run is the session's to say, through `NotebookSession.dropped`.
 *
 * This module has no runtime imports, so `specs/RuntimeWait.tla.ts` checks it as it ships.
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
