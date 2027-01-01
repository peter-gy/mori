/**
 * The one way a notebook reaches its backend.
 *
 * The engine owns the backend a notebook makes, and nothing else holds it. Every call
 * is suspended, so a backend that throws while it builds an effect, dies, or fails
 * reaches the notebook as a {@link Fault}, which the notebook handles the same way
 * whatever happened. Each call has a span named after it, a call that went wrong is
 * logged with its cause, and one that has not returned after {@link slowAfter} is logged
 * while it is still out. The engine counts the calls in flight, refuses calls once it
 * retired, and its {@link Engine.retire} waits for the calls in flight, so a notebook's
 * teardown releases the backend's resources only after its last call returned.
 *
 * @module
 */
import type * as Results from "../../protocol/extensions/results.js";
import type * as Relations from "../../protocol/extensions/relations.js";
import type { ReadResult } from "../Value.js";
import { Cause, Context as Services, Effect, Scope } from "effect";
import * as Backend from "../Backend.js";
import type * as Document from "../Document.js";
import type * as Protocol from "../Protocol.js";
declare const Fault_base: new <A extends Record<string, any> = {}>(args: import("effect/Types").VoidIfEmpty<{ readonly [P in keyof A as P extends "_tag" ? never : P]: A[P]; }>) => Cause.YieldableError & {
    readonly _tag: "@mori/core/Fault";
} & Readonly<A>;
/** A backend call that threw, died, or failed, or that came after the engine retired. */
export declare class Fault extends Fault_base<{
    readonly operation: string;
    readonly message: string;
}> {
}
/** Whether a failure is a {@link Fault}. */
export declare const isFault: (error: unknown) => error is Fault;
/** A backend's commands, each answering what went wrong as a {@link Fault}. */
export interface Engine {
    /**
     * The operations that need an optional command of the backend, each with whether the
     * backend has it.
     */
    readonly serves: Readonly<Record<string, boolean>>;
    readonly queryRelation?: ((executionId: Protocol.ExecutionId, revision: string, query: Relations.Query) => Effect.Effect<Relations.Result | null, Fault>) | undefined;
    readonly exportRelation?: ((executionId: Protocol.ExecutionId, revision: string, format: Relations.ExportFormat, selection: Relations.ExportSelection, destination: string) => Effect.Effect<boolean, Fault | Protocol.Problems.ConflictProblem>) | undefined;
    /** The services the backend offers to host features. */
    readonly services: Services.Context<never>;
    /**
     * Calls `f` with the service under `key`, as one backend call. Its failures pass
     * through as they are, and a defect or an exception becomes a {@link Fault}.
     * Answers undefined when the backend offers no such service.
     */
    readonly use: <I, S, A, E>(key: Services.Key<I, S>, f: (service: S) => Effect.Effect<A, E>) => Effect.Effect<A, E | Fault> | undefined;
    readonly commitBinding?: ((id: string, value: Protocol.Json, requestId: string | null) => Effect.Effect<void, Fault | Protocol.Problems.InvalidRequestProblem | Protocol.Problems.NotFoundProblem>) | undefined;
    readonly readValue?: ((name: string, revision: Protocol.Revision, accept?: string) => Effect.Effect<ReadResult | null, Fault>) | undefined;
    /**
     * Prepares a runtime. A request for decisions passes through as it is. An interruption
     * that the backend's `prepare` raises itself is a {@link Fault}. Interrupting the
     * calling fiber, which has to be interruptible, stays an interruption, and so does one
     * that comes while the engine's scope, or one it was forked from, closes.
     */
    readonly prepare: (decisions: Readonly<Record<string, string>> | undefined) => Effect.Effect<Prepared, Fault | Protocol.Problems.DecisionRequiredProblem, Scope.Scope>;
    readonly start: (runtimeId: Protocol.RuntimeId, prepared: Prepared) => Effect.Effect<void, Fault>;
    readonly stop: (runtimeId: Protocol.RuntimeId) => Effect.Effect<void, Fault>;
    readonly runCells: (run: Backend.CellRun) => Effect.Effect<void, Fault>;
    readonly execute: ((run: Backend.CodeRun) => Effect.Effect<void, Fault>) | undefined;
    readonly rehearse: ((rehearsal: Backend.Rehearsal) => Effect.Effect<Backend.Rehearsed, Fault>) | undefined;
    readonly solve: ((question: Backend.Question) => Effect.Effect<Results.Solved, Fault>) | undefined;
    readonly interrupt: Effect.Effect<void, Fault>;
    readonly cancel: (runId: Protocol.RunId) => Effect.Effect<void, Fault>;
    /** Delivers an answer. A refusal passes through as it is. */
    readonly replyInput: ((inputId: Protocol.ItemId, value: string) => Effect.Effect<void, Fault | Protocol.Problems.ConflictProblem | Protocol.Problems.NotFoundProblem>) | undefined;
    readonly forget: (runId: Protocol.RunId) => Effect.Effect<void, Fault>;
    readonly syntax: Backend.Backend["syntax"];
    readonly analyze: ((document: Document.State) => Effect.Effect<Readonly<Record<string, Protocol.CellAnalysis>>, Fault>) | undefined;
    /** Saves a revision. A store's request for a decision passes through as it is. */
    readonly save: ((document: Document.State, decisions: Readonly<Record<string, string>>) => Effect.Effect<Backend.Saved | void, Fault | Protocol.Problems.DecisionRequiredProblem>) | undefined;
    /** Refuses every later call and waits until the calls in flight have returned. */
    readonly retire: Effect.Effect<void>;
}
/**
 * What a backend's preparation handed over, which the engine passes back to the same
 * backend's `start` without looking inside.
 */
export interface Prepared {
    readonly value: unknown;
}
/**
 * Makes a notebook's backend with `make` and answers its engine.
 *
 * A `make` that throws or dies fails with a `BackendError` naming what went wrong,
 * as one that fails does.
 */
export declare const make: (make: Backend.Make, context: Backend.Context) => Effect.Effect<Engine, Backend.BackendError, Scope.Scope>;
export {};
