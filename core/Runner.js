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
 * import * as Runner from "mori/core/Runner";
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
import * as Backend from "./Backend.js";
/** Makes the runner of one backend, whose work ends with the backend's scope. */
export const make = Effect.fnUntraced(function* (options) {
    const scope = yield* Scope.Scope;
    const permit = yield* Semaphore.make(1);
    let active = null;
    const finish = (runId, exit) => {
        if (Exit.isSuccess(exit)) {
            return options.report(Backend.Event.RunDone({ runId, outcome: exit.value }));
        }
        if (Cause.hasInterruptsOnly(exit.cause)) {
            return options.report(Backend.Event.RunDone({ runId, outcome: "cancelled" }));
        }
        const defect = Cause.squash(exit.cause);
        return Effect.andThen(Effect.logError("mori.run.died", exit.cause).pipe(Effect.annotateLogs({ run_id: runId })), options.report(Backend.Event.RunDone({
            runId,
            outcome: "failed",
            message: defect instanceof Error ? defect.message : String(defect),
        })));
    };
    const runner = {
        active: () => active,
        accept: (runId, work) => Effect.suspend(() => {
            const state = {
                runId,
                controller: new AbortController(),
                fiber: undefined,
            };
            active = state;
            // Only the work can be interrupted, so an interrupt that comes before the
            // fiber's first step waits for the region that reports what it did.
            return Effect.suspend(() => work(state.controller.signal)).pipe(Effect.interruptible, Effect.exit, Effect.flatMap((exit) => finish(runId, exit)), Effect.ensuring(Effect.suspend(() => {
                if (active === state) {
                    active = null;
                }
                return options.released ?? Effect.void;
            })), permit.withPermits(1), Effect.forkIn(scope, { uninterruptible: true }), Effect.flatMap((fiber) => Effect.sync(() => {
                state.fiber = fiber;
            })));
        }),
        halt: Effect.suspend(() => active?.fiber === undefined ? Effect.void : Fiber.interrupt(active.fiber)),
        whenIdle: (effect) => Effect.suspend(() => active?.fiber === undefined ? Effect.void : Fiber.await(active.fiber)).pipe(Effect.andThen(permit.withPermits(1)(effect))),
    };
    return runner;
});
