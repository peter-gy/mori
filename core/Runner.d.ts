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
import { Effect, Scope } from "effect";
import * as Backend from "./Backend.js";
import type * as Protocol from "./Protocol.js";
/** How a run's work ended the run. */
export type Outcome = Extract<Backend.Event, {
    _tag: "RunDone";
}>["outcome"];
/** The run a backend works on, from the moment it accepted it. */
export interface Active {
    readonly runId: Protocol.RunId;
    /** Asks the work to end on its own, as a backend whose engine has to unwind does. */
    readonly controller: AbortController;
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
    readonly accept: (runId: Protocol.RunId, work: (signal: AbortSignal) => Effect.Effect<Outcome>) => Effect.Effect<void>;
    /** Interrupts the active run's work and waits until its `RunDone` was reported. */
    readonly halt: Effect.Effect<void>;
    /** Waits for the run accepted last, then runs an effect that no run's work overlaps. */
    readonly whenIdle: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
}
/** Makes the runner of one backend, whose work ends with the backend's scope. */
export declare const make: (options: Options) => Effect.Effect<Runner, never, Scope.Scope>;
