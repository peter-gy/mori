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
/** What a stream has said about runs that are gone. */
export interface Ledger {
    /** How many connections the stream has requested. */
    readonly requested: number;
    /** The last of those whose records were complete, at its latest `ready`. */
    readonly complete: number;
    /** The runs the host dropped, the latest last. */
    readonly gone: ReadonlyArray<string>;
}
export declare const empty: Ledger;
/** The stream asks for another connection. */
export declare const request: (ledger: Ledger) => Ledger;
/** The host removed runs. */
export declare const drop: (ledger: Ledger, runs: ReadonlyArray<string>) => Ledger;
/** The records are complete. `before` are the runs shown until now, and `now` those kept. */
export declare const complete: (ledger: Ledger, before: ReadonlyArray<string>, now: ReadonlyArray<string>) => Ledger;
/**
 * Whether the host dropped `run`, which the records do not hold and which it accepted
 * when `asked` connections had been requested.
 */
export declare const lost: (ledger: Ledger, run: string, asked: number) => boolean;
