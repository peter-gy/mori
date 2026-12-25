/** How a command runs work that fails with a message or ends with a signal. @module */
import { Cause, Effect, Exit, Fiber } from "effect";
import type { Scope } from "effect";
import * as Signals from "./Signals.ts";
import { UsageError } from "./Usage.ts";

/** Runs `fn`, whose failure prints as a command's own. */
export const runAsync = <A>(fn: () => Promise<A>): Effect.Effect<A, Error> =>
  Effect.tryPromise({
    try: fn,
    catch: (error) => (error instanceof Error ? error : new UsageError(String(error))),
  });

/**
 * Runs a scoped program until it ends or a signal closes its scope. Answers the signal
 * that stopped it, or undefined when it ended on its own.
 */
export const untilSignal = (
  command: string,
  program: Effect.Effect<unknown, unknown, Scope.Scope>,
) =>
  Effect.flatMap(Effect.context<never>(), (context) =>
    runAsync(async () => {
      const fiber = Effect.runForkWith(context)(program.pipe(Effect.scoped));
      const done = new AbortController();
      let stopped: NodeJS.Signals | undefined;
      let cancelFeedback: (() => void) | undefined;
      void Signals.shutdown(done.signal).then((name) => {
        stopped = name;
        cancelFeedback = Signals.scheduleShutdownFeedback();
        return Effect.runPromise(Fiber.interrupt(fiber));
      });
      const exit = await Effect.runPromise(Fiber.await(fiber));
      done.abort();
      cancelFeedback?.();

      if (Exit.isSuccess(exit)) {
        return undefined;
      }
      if (!Cause.hasInterruptsOnly(exit.cause)) {
        throw new UsageError(`mori ${command} stopped: ${Cause.pretty(exit.cause)}`);
      }

      return stopped;
    }),
  );

/** `names` as one phrase, such as `a, b, and c`. */
export const phrase = (names: ReadonlyArray<string>) =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`;
