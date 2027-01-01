/**
 * Spans and logs that say which work is under way and for whom.
 *
 * {@link span} names an operation and puts the ids it works for on its span, on every
 * span inside it, and on every log line written inside it. {@link Ids} lists what those
 * can carry, so a token, a cell's source, or a value never reaches a span.
 *
 * Work that outlives the request that began it, such as a notebook's runner, runs
 * {@link under} the caller each piece of it serves instead.
 *
 * @example
 * ```ts
 * import * as Trace from "@mori/core/Trace";
 *
 * const stop = (runtimeId: string) =>
 *   backend.stop(runtimeId).pipe(Trace.span("Backend.stop", { runtime_id: runtimeId }));
 * ```
 *
 * @module
 */
import { Context, Effect, Tracer } from "effect";
/** Who an operation works for. A null or missing id leaves the surrounding one in place. */
export interface Ids {
    readonly notebook_id?: string | null | undefined;
    readonly runtime_id?: string | null | undefined;
    readonly run_id?: string | null | undefined;
    readonly cell_id?: string | null | undefined;
    readonly execution_id?: string | null | undefined;
    readonly input_id?: string | null | undefined;
    readonly binding_id?: string | null | undefined;
    /** The `Idempotency-Key` of the request behind the work. */
    readonly request_id?: string | null | undefined;
    /** The engine of a composite's child, such as `sql`. */
    readonly engine?: string | null | undefined;
    /** The notebook a composite's child runs its cells in. */
    readonly child_id?: string | null | undefined;
    /** The notebook a composite's link reads. */
    readonly source_id?: string | null | undefined;
}
/** Runs an effect in a span called `name`, with `ids` on it and on all it contains. */
export declare const span: (name: string, ids?: Ids) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, Exclude<R, Tracer.ParentSpan>>;
/** Whom work belongs to: the span and the ids around it. */
export interface Caller {
    readonly span: Tracer.AnySpan | undefined;
    readonly ids: Ids;
}
/** A caller for work nothing asked for. */
export declare const nobody: Caller;
/** The caller of the current work. */
export declare const caller: Effect.Effect<Caller>;
/**
 * Runs an effect for `caller` with `ids` beside the caller's own, and with nothing of
 * the span and the ids around it.
 */
export declare const under: (caller: Caller, ids?: Ids) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
/**
 * The loggers, log level, and tracer of a program's context, for a runtime of its own
 * that reports where the program does. It carries nothing else of the program.
 */
export declare const observers: <Services>(self: Context.Context<Services>) => Context.Context<never>;
