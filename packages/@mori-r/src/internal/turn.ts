/**
 * Whose turn the R process works on, which decides when it may be signalled and when
 * it may receive the next request.
 *
 * `SIGINT` names a process rather than a request, and one sent just before the process
 * answered arrives after the answer. So once a signalled request was answered, the
 * engine asks the process to `sync`, which uses up what is left of the signal, and
 * sends the next request only after it did.
 *
 * The module imports nothing, so `specs/Interrupt.tla.ts` checks this code.
 *
 * @module
 */

/** The process waits for a request. */
interface Idle {
  readonly _tag: "Idle";
}

/** The process works on request `id`. */
interface Busy {
  readonly _tag: "Busy";
  readonly id: number;
  /** Whether a `SIGINT` was sent since the request was. */
  readonly signalled: boolean;
}

/** The process uses up a signal that may have come after its last answer. */
interface Syncing {
  readonly _tag: "Syncing";
}

export type Turn = Idle | Busy | Syncing;

export const idle: Turn = { _tag: "Idle" };

/** Whether the process may receive a request. */
export const free = (turn: Turn): boolean => turn._tag === "Idle";

/** The turn of the request that was just sent. */
export const begin = (id: number): Turn => ({ _tag: "Busy", id, signalled: false });

/** Whether a signal sent now interrupts request `id`. */
export const holds = (turn: Turn, id: number): boolean =>
  turn._tag === "Busy" && turn.id === id;

/** Records that the process was sent a signal. */
export const signal = (turn: Turn): Turn =>
  turn._tag === "Busy" ? { _tag: "Busy", id: turn.id, signalled: true } : turn;

/** Whether the request the process works on was signalled, so its answer is no result. */
export const signalled = (turn: Turn): boolean =>
  turn._tag === "Busy" && turn.signalled;

/** Ends the turn of a request the process answered. */
export const answer = (turn: Turn): Turn =>
  signalled(turn) ? { _tag: "Syncing" } : idle;

/** Ends the wait for a signal to be used up. */
export const synced = (turn: Turn): Turn => (turn._tag === "Syncing" ? idle : turn);
