/**
 * A logger and a tracer that keep what a program reports, for tests of its spans and
 * logs.
 *
 * Tests of other workspace packages import it as `@mori/core/testing/Observed`.
 *
 * @module
 */
import { Cause, Context, Effect, Logger, References, Tracer } from "effect";

/** A log line as the loggers received it. */
export interface Line {
  readonly level: string;
  readonly event: string;
  readonly fields: typeof References.CurrentLogAnnotations.Service;
  /** The cause with its stack, or an empty string. */
  readonly cause: string;
}

/** Keeps every line and span of the effects and runtimes it is given to. */
export const make = () => {
  const lines: Array<Line> = [];
  const spans: Array<Tracer.Span> = [];
  const logger = Logger.make(({ logLevel, message, cause, fiber }) => {
    lines.push({
      level: logLevel,
      event: String(Array.isArray(message) ? message[0] : message),
      fields: fiber.getRef(References.CurrentLogAnnotations),
      cause: cause.reasons.length === 0 ? "" : Cause.pretty(cause),
    });
  });
  const tracer = Tracer.make({
    span: (options) => {
      const span = Tracer.nativeTracer.span(options);
      spans.push(span);

      return span;
    },
  });
  const context = Context.empty().pipe(
    Context.add(Logger.CurrentLoggers, new Set([logger])),
    Context.add(References.MinimumLogLevel, "All"),
    Context.add(Tracer.Tracer, tracer),
  );

  return {
    lines,
    spans,
    context,
    /** Runs an effect that reports here. */
    provide: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.provideContext(effect, context),
    /** The lines of one event, in order. */
    logged: (event: string) => lines.filter((line) => line.event === event),
    /** The spans of one name, in the order they began. */
    named: (name: string) => spans.filter((span) => span.name === name),
    /** Everything the spans and lines carry, to search for what must not be there. */
    text: () =>
      JSON.stringify([
        lines,
        spans.map((span) => ({
          name: span.name,
          attributes: Object.fromEntries(span.attributes),
        })),
      ]),
  };
};
