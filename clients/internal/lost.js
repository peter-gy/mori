/**
 * Which runs a host no longer keeps, as its stream tells.
 *
 * A run a caller waits for may not have arrived yet, since a reply can overtake the
 * run's events, so its absence alone says nothing. It is lost once the stream removed
 * it, once a snapshot left out a run the stream had shown, or once the records are
 * complete on a connection that was requested after the host had accepted the run. A
 * session that hears nothing asks for the run, and notes the host's answer as a removal.
 *
 * @module
 */
export const empty = { requested: 0, complete: 0, gone: [] };
/** How many dropped runs a ledger names. A wait starts soon after its run did. */
const remembered = 1000;
/** The stream asks for another connection. */
export const request = (ledger) => ({
    ...ledger,
    requested: ledger.requested + 1,
});
/** The host removed runs. */
export const drop = (ledger, runs) => runs.length === 0
    ? ledger
    : { ...ledger, gone: [...ledger.gone, ...runs].slice(-remembered) };
/** The records are complete. `before` are the runs shown until now, and `now` those kept. */
export const complete = (ledger, before, now) => ({
    ...drop(ledger, before.filter((run) => !now.includes(run))),
    complete: ledger.requested,
});
/**
 * Whether the host dropped `run`, which the records do not hold and which it accepted
 * when `asked` connections had been requested.
 */
export const lost = (ledger, run, asked) => ledger.gone.includes(run) || ledger.complete > asked;
