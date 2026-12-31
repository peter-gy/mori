/**
 * Works on a backend's runs, one at a time, and reports how each one ended.
 *
 * A notebook hands over its next run only after `RunDone`, so a run that never reports
 * it blocks every later one. {@link Runner.accept} makes that promise for every backend
 * that uses it: once it accepted a run, exactly one `RunDone` follows. The work answers
 * how the run ended. Work that is interrupted, even before its first step, ends the run
 * `cancelled`, and work that dies ends it `failed` with what went wrong and is logged.
 *
 * @example
 * ```ts
 * import * as Runner from "@mori/core/Runner";
 *
 * const runner = yield* Runner.make({ report: context.report });
 * const backend = {
 *   runCells: (run) => runner.accept(run.runId, () => evaluate(run)),
 *   cancel: (runId) => (runner.active()?.runId === runId ? runner.halt : Effect.void),
 *   interrupt: runner.halt,
 * };
 * ```
 *
 * @module
 */
import { Cause, Effect, Exit, Fiber, Scope, Semaphore } from "effect";
import * as Backend from "./Backend.ts";
import type * as Protocol from "./Protocol.ts";

/** How a run's work ended the run. */
export type Outcome = Extract<Backend.Event, { _tag: "RunDone" }>["outcome"];

/** The run a backend works on, from the moment it accepted it. */
export interface Active {
  readonly runId: Protocol.RunId;
  /** Asks the work to end on its own, as a backend whose engine has to unwind does. */
  readonly controller: AbortController;
}

/** An active run with the fiber that works on it, once it was forked. */
interface Accepted extends Active {
  fiber: Fiber.Fiber<void> | undefined;
}

/** What {@link make} needs. */
export interface Options {
  readonly report: Backend.Context["report"];
  /** Runs after each run, once none is active and before the next one begins. */
  readonly released?: Effect.Effect<void> | undefined;
}

/** One backend's runs. */
export interface Runner {
  /** The run in progress, or null between runs. */
  readonly active: () => Active | null;
  /**
   * Takes a run and returns while its work goes on in the backend's scope.
   *
   * The run is active at once, so a cancellation that arrives before its work begins
   * still ends it. {@link Runner.halt} interrupts the work as Effect does. The `signal`
   * aborts only when the backend aborts the run's {@link Active.controller}.
   */
  readonly accept: (
    runId: Protocol.RunId,
    work: (signal: AbortSignal) => Effect.Effect<Outcome>,
  ) => Effect.Effect<void>;
  /** Interrupts the active run's work and waits until its `RunDone` was reported. */
  readonly halt: Effect.Effect<void>;
  /** Waits for the run accepted last, then runs an effect that no run's work overlaps. */
  readonly whenIdle: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

/** Makes the runner of one backend, whose work ends with the backend's scope. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const scope = yield* Scope.Scope;
  const permit = yield* Semaphore.make(1);
  let active: Accepted | null = null;

  const finish = (runId: Protocol.RunId, exit: Exit.Exit<Outcome>) => {
    if (Exit.isSuccess(exit)) {
      return options.report(Backend.Event.RunDone({ runId, outcome: exit.value }));
    }

    if (Cause.hasInterruptsOnly(exit.cause)) {
      return options.report(Backend.Event.RunDone({ runId, outcome: "cancelled" }));
    }
    const defect = Cause.squash(exit.cause);

    return Effect.andThen(
      Effect.logError("mori.run.died", exit.cause).pipe(
        Effect.annotateLogs({ run_id: runId }),
      ),
      options.report(
        Backend.Event.RunDone({
          runId,
          outcome: "failed",
          message: defect instanceof Error ? defect.message : String(defect),
        }),
      ),
    );
  };

  const runner: Runner = {
    active: () => active,
    accept: (runId, work) =>
      Effect.suspend(() => {
        const state: Accepted = {
          runId,
          controller: new AbortController(),
          fiber: undefined,
        };

        active = state;

        // Only the work can be interrupted, so an interrupt that comes before the
        // fiber's first step waits for the region that reports what it did.
        return Effect.suspend(() => work(state.controller.signal)).pipe(
          Effect.interruptible,
          Effect.exit,
          Effect.flatMap((exit) => finish(runId, exit)),
          Effect.ensuring(
            Effect.suspend(() => {
              if (active === state) {
                active = null;
              }

              return options.released ?? Effect.void;
            }),
          ),
          permit.withPermits(1),
          Effect.forkIn(scope, { uninterruptible: true }),
          Effect.flatMap((fiber) =>
            Effect.sync(() => {
              state.fiber = fiber;
            }),
          ),
        );
      }),
    halt: Effect.suspend(() =>
      active?.fiber === undefined ? Effect.void : Fiber.interrupt(active.fiber),
    ),
    whenIdle: (effect) =>
      Effect.suspend(() =>
        active?.fiber === undefined ? Effect.void : Fiber.await(active.fiber),
      ).pipe(Effect.andThen(permit.withPermits(1)(effect))),
  };

  return runner;
});
