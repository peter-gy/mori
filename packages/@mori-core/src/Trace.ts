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
import { Context, Effect, Logger, Option, References, Tracer } from "effect";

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

const attributes = (ids: Ids) =>
  Object.fromEntries(
    Object.entries(ids).filter(([, id]) => id !== undefined && id !== null),
  );

/** Puts `ids` on every span and log line inside an effect. */
const identified = (ids: Ids) => {
  const known = attributes(ids);

  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.annotateSpans(known), Effect.annotateLogs(known));
};

/** Runs an effect in a span called `name`, with `ids` on it and on all it contains. */
export const span =
  (name: string, ids: Ids = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.withSpan(name), identified(ids));

/** Whom work belongs to: the span and the ids around it. */
export interface Caller {
  readonly span: Tracer.AnySpan | undefined;
  readonly ids: Ids;
}

/** A caller for work nothing asked for. */
export const nobody: Caller = { span: undefined, ids: {} };

/** The caller of the current work. */
export const caller: Effect.Effect<Caller> = Effect.gen(function* () {
  return {
    span: Option.getOrUndefined(yield* Effect.serviceOption(Tracer.ParentSpan)),
    ids: yield* References.TracerSpanAnnotations,
  };
});

/**
 * Runs an effect for `caller` with `ids` beside the caller's own, and with nothing of
 * the span and the ids around it.
 */
export const under =
  (caller: Caller, ids: Ids = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      identified(ids),
      Effect.updateContext((context: Context.Context<R>): Context.Context<R> => {
        // SAFETY: only the parent span is gone, which Effect looks up as an optional
        // service, so no effect can require it.
        // @ts-expect-error The type leaves the parent span out of `R`.
        const cleared: Context.Context<R> = context.pipe(
          Context.omit(Tracer.ParentSpan),
          Context.add(References.CurrentLogAnnotations, attributes(caller.ids)),
          Context.add(References.TracerSpanAnnotations, attributes(caller.ids)),
        );

        return caller.span === undefined
          ? cleared
          : Context.add(cleared, Tracer.ParentSpan, caller.span);
      }),
    );

/**
 * The loggers, log level, and tracer of a program's context, for a runtime of its own
 * that reports where the program does. It carries nothing else of the program.
 */
export const observers = Context.pick(
  Logger.CurrentLoggers,
  Logger.LogToStderr,
  References.MinimumLogLevel,
  Tracer.Tracer,
);
