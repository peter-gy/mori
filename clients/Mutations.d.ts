import { Context } from "effect";
import { HttpClient } from "effect/http";
/**
 * What each kind of request does, which decides what an identical one asks for later.
 *
 * - `work` happens once, whatever else the notebook does: a new notebook, a custom
 *   event, an answer to an input, a value for a binding.
 * - `change` is an edit, a save or a configuration, after which earlier changes and
 *   runs mean something else. `configuration` covers the settings of a marimo host.
 * - `run` is ended by an interrupt, and `start` by a stop or a restart.
 * - `rename` and `breakpoints` replace what the last one of their kind set.
 * - `cancel`, `interrupt` and `halt`, which is a stop or a restart, act on whatever is
 *   there, so each asks anew.
 */
export declare const intents: {
    readonly work: {
        readonly subject: null;
        readonly ends: readonly [];
        readonly anew: false;
    };
    readonly change: {
        readonly subject: "document";
        readonly ends: readonly ["document", "runs"];
        readonly anew: false;
    };
    readonly configuration: {
        readonly subject: "configuration";
        readonly ends: readonly ["configuration", "runs"];
        readonly anew: false;
    };
    readonly run: {
        readonly subject: "runs";
        readonly ends: readonly [];
        readonly anew: false;
    };
    readonly start: {
        readonly subject: "runtime";
        readonly ends: readonly [];
        readonly anew: false;
    };
    readonly rename: {
        readonly subject: "name";
        readonly ends: readonly ["name"];
        readonly anew: false;
    };
    readonly breakpoints: {
        readonly subject: "breakpoints";
        readonly ends: readonly ["breakpoints"];
        readonly anew: false;
    };
    readonly cancel: {
        readonly subject: null;
        readonly ends: readonly [];
        readonly anew: true;
    };
    readonly interrupt: {
        readonly subject: null;
        readonly ends: readonly ["runs"];
        readonly anew: true;
    };
    readonly halt: {
        readonly subject: null;
        readonly ends: readonly ["runs", "runtime"];
        readonly anew: true;
    };
};
/** The kind of the requests an effect sends, one of {@link intents}. */
export declare const Intents: Context.Reference<"run" | "interrupt" | "start" | "cancel" | "breakpoints" | "configuration" | "work" | "change" | "rename" | "halt">;
/**
 * Hears the key each request goes out under, before it leaves.
 *
 * An identical request in doubt gives its key to the next one, which then goes out under
 * a key its caller did not name.
 */
export declare const Sent: Context.Reference<(key: string) => void>;
/**
 * Whether a host that answered `status` may have done the work it was asked for.
 *
 * A 5xx leaves that open, except 501, which says the host does not offer the operation.
 */
export declare const mayHaveRun: (status: number) => boolean;
/** An HTTP client that follows this module's policy. */
export interface Mutations {
    /** Sends requests with a key until their outcome is known. Reads pass through. */
    readonly http: HttpClient.HttpClient;
    /** Notes that a stream showed a record of the request that carried `key`. */
    readonly saw: (key: string) => void;
}
/** Wraps `http` so its keyed requests follow this module's policy. */
export declare function make(http: HttpClient.HttpClient): Mutations;
