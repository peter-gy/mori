/** The bytes of console text one execution keeps. */
export declare const limit: number;
/**
 * The console entries one execution keeps.
 *
 * An entry costs its host far more than a short text, so a loop that writes to both
 * streams in turn reaches this bound long before {@link limit}.
 */
export declare const maxEntries = 10000;
/** The bytes of text after which an entry is sent. */
export declare const batch: number;
/** How long an entry gathers writes, in milliseconds. */
export declare const interval = 10;
/** Which of an execution's two streams text was written to. */
export type Stream = "stdout" | "stderr";
/** Receives one entry's text. */
export type Report = (executionId: string, stream: Stream, text: string) => void;
/** Counts the console text one execution sent and the entries it started. */
export declare class Budget {
    #private;
    /**
     * The part of `text` to send, where `starts` says whether it begins another entry.
     *
     * The text that passes {@link limit} still leaves, cut close to it, and so does the
     * entry that passes {@link maxEntries}, so the host learns that there was more. Later
     * text answers empty.
     */
    take(text: string, starts: boolean): string;
}
/** The execution text belongs to, with what is left of its budget. */
export interface Execution {
    readonly executionId: string;
    readonly budget: Budget;
}
/** Writes text an execution printed, as far as its budget goes. */
export type Write = (execution: Execution, stream: Stream, text: string) => void;
/** Joins the writes of a process whose output the host reads. */
export interface Merge {
    /** Adds text to the pending entry, or starts another when its source differs. */
    readonly write: Write;
    /** Sends the pending entry now, as before a report of another kind. */
    readonly flush: () => void;
}
/** Joins consecutive writes to one stream of one execution into entries for `report`. */
export declare function merge(report: Report): Merge;
/** Allocates the memory a worker's {@link writer} and its host's {@link reader} share. */
export declare const allocate: () => SharedArrayBuffer;
/**
 * Writes a worker's console text into `shared`, calling `signal` when the host has text
 * to read.
 *
 * It waits while the memory is full, so call it from a worker thread alone.
 */
export declare function writer(shared: SharedArrayBuffer, signal: () => void): Write;
/** The host's side of a worker's console text. */
export interface Reader {
    /**
     * Handles a worker's signal. The first one starts the wait for more text, and
     * another during that wait means the memory is full.
     */
    readonly signal: () => void;
    /**
     * Reports the text written so far, as before the worker's next message or once it was
     * terminated.
     */
    readonly drain: () => void;
}
/**
 * Reads what a worker's {@link writer} put into `shared` as entries for `report`.
 *
 * `broken` is told once when the memory holds something no writer writes, and the reader
 * reports nothing more.
 */
export declare function reader(shared: SharedArrayBuffer, report: Report, broken: (reason: string) => void): Reader;
