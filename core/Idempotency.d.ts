import { Context, Duration, Effect, Scope } from "effect";
import { Problems } from "./Protocol.js";
/** One mutation request. */
export interface Request {
    /** The operation id, such as `notebook.edit`. */
    readonly operation: string;
    /** The notebook the route names, or null for catalog operations. */
    readonly notebookId: string | null;
    /** The request's `Idempotency-Key`. */
    readonly key: string;
    /** Everything else that identifies the request, such as its path parameters and body. */
    readonly payload: unknown;
}
/**
 * Called when a retry is answered with work that later work undid.
 *
 * The reply says that the request landed, which stays true. A caller that asks for the
 * change anew, and only took an old key because its first answer was lost, learns here
 * that this reply made no change. Defaults to telling nobody.
 */
export declare const Superseded: Context.Reference<() => void>;
/** How an accepted mutation keeps answering retries. */
export interface Hooks<A> {
    /**
     * Completes when the receipt may start its retention window.
     *
     * Lifecycle operations settle when their runtime is ready or has ended, and runs
     * settle when they complete. Without it, the receipt settles with the reply.
     */
    readonly settled?: ((reply: A) => Effect.Effect<void>) | undefined;
    /** Answers a retry, as a retried run answers with the run as it is now. */
    readonly current?: ((reply: A) => Effect.Effect<A>) | undefined;
    /**
     * Whether what the work changed is still as it left it, which a retry reports through
     * {@link Superseded}. Without it, the work counts as standing.
     */
    readonly stands?: ((reply: A) => Effect.Effect<boolean>) | undefined;
}
/** Why {@link check} refuses an operation. */
export type Refusal = Problems.UnsupportedOperationProblem | Problems.ForbiddenProblem;
/** The failures {@link Interface.execute} adds to the work's own. */
export type Rejection = Refusal | Problems.InvalidRequestProblem | Problems.ConflictProblem;
/** Runs each mutation once per key. */
interface Interface {
    readonly execute: <A, E>(request: Request, work: Effect.Effect<A, E>, hooks?: Hooks<A>) => Effect.Effect<A, E | Rejection>;
}
/** What a host offers and what each notebook permits. */
export interface Options {
    /** The host's operations. */
    readonly operations: () => ReadonlyArray<string>;
    /** The notebook's operations, or undefined for a notebook the host does not have. */
    readonly permits: (notebookId: string) => ReadonlyArray<string> | undefined;
    /** How long a settled receipt answers retries. Defaults to 300 seconds. */
    readonly window?: Duration.Input | undefined;
}
/**
 * Checks a request's capabilities and key in protocol order without running it.
 *
 * Transports that decode the key after routing can call this first, so an
 * unsupported operation answers `501` before a malformed request answers `400`.
 */
export declare const check: (options: Pick<Options, "operations" | "permits">, request: Pick<Request, "notebookId" | "operation">) => Effect.Effect<undefined, Problems.ForbiddenProblem | Problems.UnsupportedOperationProblem, never>;
/** Makes the receipt store. Settling work runs in the current scope. */
export declare const make: (options: Options) => Effect.Effect<Interface, never, Scope.Scope>;
export {};
