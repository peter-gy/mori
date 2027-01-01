/**
 * The lifecycle of a notebook's runtime, which is in exactly one {@link State}.
 *
 * Each state holds what exists only in it: the preparation that starts share, what a
 * live runtime keeps until it ends, and the replacement a restart reserved. A
 * transition is a plain function that takes the states it may leave and answers a
 * {@link Step}: the state it enters, what the stream shows of it, and what no runtime
 * keeps any more. The notebook decides which commands and reports apply, runs the
 * fibers, and calls the backend.
 *
 * `P` is the notebook's handle on a preparation, and `R` on what a live runtime keeps.
 * The module imports only types, so `specs/RunDispatch.tla.ts` checks this code.
 *
 * @module
 */
import type * as Bindings from "../../protocol/extensions/bindings.js";
import type * as Protocol from "../Protocol.js";
type Status = Protocol.RuntimeState["status"];
/** A runtime's record in one status. */
type In<S extends Status> = Protocol.Runtime & {
    readonly state: Extract<Protocol.RuntimeState, {
        readonly status: S;
    }>;
};
/** Why a runtime ended. */
export type Outcome = In<"ended">["state"]["outcome"];
/** A client's answers to what a backend asked before a start, by decision id. */
export type Decisions = Readonly<Record<string, string>> | undefined;
/** No runtime is published. */
export interface None {
    readonly _tag: "None";
}
/** The last runtime ended and stays published until another starts. */
export interface Ended {
    readonly _tag: "Ended";
    readonly runtime: In<"ended">;
}
/** The backend prepares a runtime that no client sees yet. */
export interface Preparing<P> {
    readonly _tag: "Preparing";
    readonly previous: None | Ended;
    readonly preparation: P;
}
/** The notebook is being deleted and starts no runtime, unless the deletion fails. */
interface Deleting<P> {
    readonly _tag: "Deleting";
    readonly from: None | Ended | Preparing<P>;
}
/** The runtime is published and not ready. */
export interface Starting<R> {
    readonly _tag: "Starting";
    readonly runtime: In<"starting">;
    /** The key of the request that started it. */
    readonly request: string | null;
    /**
     * Whether the backend's `start` is still to go out, as while a replacement prepares.
     * The backend does not know the runtime until then.
     */
    readonly owed: boolean;
    readonly decisions: Decisions;
    readonly resources: R;
}
/** The runtime takes runs. */
export interface Ready<R> {
    readonly _tag: "Ready";
    readonly runtime: In<"ready">;
    /** The decisions it started with, which a replacement reuses. */
    readonly decisions: Decisions;
    readonly resources: R;
}
/** The runtime takes no more runs and ends once the backend says so. */
export interface Stopping<R> {
    readonly _tag: "Stopping";
    readonly runtime: In<"stopping">;
    /** Whether it was ready before, so nobody waits for it to start any more. */
    readonly started: boolean;
    /** The key of the last request to stop it. */
    readonly request: string | null;
    readonly resources: R;
}
/** The runtime is stopping, and `next` takes over once it has ended. */
export interface Replacing<R> {
    readonly _tag: "Replacing";
    readonly runtime: In<"stopping">;
    /** The key of the restart, which the end and the replacement both carry. */
    readonly request: string | null;
    readonly resources: R;
    readonly decisions: Decisions;
    readonly next: Reserved<R>;
}
/** The notebook is gone. */
export interface Closed {
    readonly _tag: "Closed";
}
/** A runtime that has not ended. */
export type Live<R> = Starting<R> | Ready<R> | Stopping<R> | Replacing<R>;
/** Where a notebook's runtime is. */
export type State<P, R> = None | Ended | Preparing<P> | Deleting<P> | Live<R> | Closed;
/** A runtime about to be published, with what it keeps while it is live. */
export interface Reserved<R> {
    readonly runtime: In<"starting">;
    readonly resources: R;
}
/** One change to what the stream shows of the runtime. */
export type Publication = {
    readonly _tag: "Put";
    readonly runtime: Protocol.Runtime;
    /** The bindings a runtime that became ready declared. */
    readonly bindings: ReadonlyArray<Bindings.Binding>;
    readonly request: string | null;
} | {
    readonly _tag: "Removed";
    readonly id: Protocol.RuntimeId;
    readonly request: string | null;
};
/** What a transition leads to. */
export interface Step<S, R> {
    readonly state: S;
    /** What to publish, in order. */
    readonly published: ReadonlyArray<Publication>;
    /** What no runtime keeps any more. */
    readonly released: ReadonlyArray<R>;
}
/** The state of a notebook that never started a runtime. */
export declare const none: None;
/** The runtime when it has not ended. */
export declare function live<P, R>(state: State<P, R>): Live<R> | null;
/** The runtime's record as the stream shows it, kept after it ended. */
export declare function runtime<P, R>(state: State<P, R>): Protocol.Runtime | null;
/** The preparation under way, which no runtime adopted. */
export declare function preparation<P, R>(state: State<P, R>): P | null;
/** Whether runtime `id` became ready, has ended, or left before it did either. */
export declare function settled<P, R>(state: State<P, R>, id: string): boolean;
/** Whether runtime `id` has ended or left the notebook. */
export declare const ended: <P, R>(state: State<P, R>, id: string) => boolean;
/** Begins a preparation, which the starts that arrive while it runs share. */
export declare const prepare: <P>(previous: None | Ended, preparation: P) => Preparing<P>;
/** Gives up the preparation under way, if there is one. */
export declare function abandon<P, R>(state: State<P, R>): State<P, R>;
/** Publishes the runtime that adopts a finished preparation, in place of the last one. */
export declare const adopt: <P, R>({ previous }: Preparing<P>, next: Reserved<R>, decisions: Decisions, request: string | null) => Step<Starting<R>, R>;
/** Takes on sending the `start` a prepared replacement is owed. */
export declare const claim: <R>(state: Starting<R>) => Starting<R>;
/** Ends a runtime whose `start` never went out, for a stop, so no backend is asked to. */
export declare function withdraw<R>({ runtime, resources }: Starting<R>, request: string | null, at: Protocol.Timestamp): Step<Ended, R>;
/** Publishes how far a start has come. */
export declare function progress<R>(state: Starting<R>, message: string | null): Step<Starting<R>, R>;
/** Publishes the runtime ready, with the bindings it declares when it first is. */
export declare function ready<R>(state: Starting<R> | Ready<R>, version: string | null, bindings: ReadonlyArray<Bindings.Binding>): Step<Ready<R>, R>;
/** Stops the runtime, which drops the replacement a restart reserved. */
export declare function stop<R>(state: Live<R>, request: string | null): Step<Stopping<R>, R>;
/** Stops a ready runtime and reserves the one that takes over. */
export declare function restart<R>({ runtime, resources, decisions }: Ready<R>, next: Reserved<R>, request: string | null): Step<Replacing<R>, R>;
/**
 * Ends the runtime. The replacement a restart reserved takes over at once and prepares,
 * and the backend is owed its `start` until then.
 */
export declare function end<R>(state: Live<R>, outcome: Outcome, at: Protocol.Timestamp): Step<Ended | Starting<R>, R>;
/** Ends a ready runtime that lost its namespace, and `next` takes over at once. */
export declare const reset: <R>(state: Ready<R>, message: string, at: Protocol.Timestamp, next: Reserved<R>) => Step<Ended | Starting<R>, R>;
/** Closes the notebook, which publishes no runtime afterwards. */
export declare function close<P, R>(state: State<P, R>, request: string | null): Step<Closed, R>;
export {};
