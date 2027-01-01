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
import type * as Results from "@mori/protocol/Results";
import type * as Relations from "@mori/protocol/Relations";
import type { ReadResult } from "../Value.ts";
import {
  Cause,
  Context as Services,
  Data,
  Deferred,
  Effect,
  Exit,
  Option,
  Predicate,
  Scope,
} from "effect";
import * as Backend from "../Backend.ts";
import type * as Document from "../Document.ts";
import type * as Protocol from "../Protocol.ts";
import * as Trace from "../Trace.ts";

/** How long a backend call may take before the log names it. */
const slowAfter = "10 seconds";

/** A backend call that threw, died, or failed, or that came after the engine retired. */
export class Fault extends Data.TaggedError("@mori/core/Fault")<{
  readonly operation: string;
  readonly message: string;
}> {}

/** Whether a failure is a {@link Fault}. */
export const isFault = (error: unknown): error is Fault =>
  Predicate.isTagged(error, "@mori/core/Fault");

/** A backend's commands, each answering what went wrong as a {@link Fault}. */
export interface Engine {
  /**
   * The operations that need an optional command of the backend, each with whether the
   * backend has it.
   */
  readonly serves: Readonly<Record<string, boolean>>;
  readonly queryRelation?:
    | ((
        executionId: Protocol.ExecutionId,
        revision: string,
        query: Relations.Query,
      ) => Effect.Effect<Relations.Result | null, Fault>)
    | undefined;
  readonly exportRelation?:
    | ((
        executionId: Protocol.ExecutionId,
        revision: string,
        format: Relations.ExportFormat,
        selection: Relations.ExportSelection,
        destination: string,
      ) => Effect.Effect<boolean, Fault | Protocol.Problems.ConflictProblem>)
    | undefined;
  /** The services the backend offers to host features. */
  readonly services: Services.Context<never>;
  /**
   * Calls `f` with the service under `key`, as one backend call. Its failures pass
   * through as they are, and a defect or an exception becomes a {@link Fault}.
   * Answers undefined when the backend offers no such service.
   */
  readonly use: <I, S, A, E>(
    key: Services.Key<I, S>,
    f: (service: S) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | Fault> | undefined;
  readonly commitBinding?:
    | ((
        id: string,
        value: Protocol.Json,
        requestId: string | null,
      ) => Effect.Effect<
        void,
        | Fault
        | Protocol.Problems.InvalidRequestProblem
        | Protocol.Problems.NotFoundProblem
      >)
    | undefined;
  readonly readValue?:
    | ((
        name: string,
        revision: Protocol.Revision,
        accept?: string,
      ) => Effect.Effect<ReadResult | null, Fault>)
    | undefined;
  /**
   * Prepares a runtime. A request for decisions passes through as it is. An interruption
   * that the backend's `prepare` raises itself is a {@link Fault}. Interrupting the
   * calling fiber, which has to be interruptible, stays an interruption, and so does one
   * that comes while the engine's scope, or one it was forked from, closes.
   */
  readonly prepare: (
    decisions: Readonly<Record<string, string>> | undefined,
  ) => Effect.Effect<
    Prepared,
    Fault | Protocol.Problems.DecisionRequiredProblem,
    Scope.Scope
  >;
  readonly start: (
    runtimeId: Protocol.RuntimeId,
    prepared: Prepared,
  ) => Effect.Effect<void, Fault>;
  readonly stop: (runtimeId: Protocol.RuntimeId) => Effect.Effect<void, Fault>;
  readonly runCells: (run: Backend.CellRun) => Effect.Effect<void, Fault>;
  readonly execute: ((run: Backend.CodeRun) => Effect.Effect<void, Fault>) | undefined;
  readonly rehearse:
    | ((rehearsal: Backend.Rehearsal) => Effect.Effect<Backend.Rehearsed, Fault>)
    | undefined;
  readonly solve:
    | ((question: Backend.Question) => Effect.Effect<Results.Solved, Fault>)
    | undefined;
  readonly interrupt: Effect.Effect<void, Fault>;
  readonly cancel: (runId: Protocol.RunId) => Effect.Effect<void, Fault>;
  /** Delivers an answer. A refusal passes through as it is. */
  readonly replyInput:
    | ((
        inputId: Protocol.ItemId,
        value: string,
      ) => Effect.Effect<
        void,
        Fault | Protocol.Problems.ConflictProblem | Protocol.Problems.NotFoundProblem
      >)
    | undefined;
  readonly forget: (runId: Protocol.RunId) => Effect.Effect<void, Fault>;
  readonly syntax: Backend.Backend["syntax"];
  readonly analyze:
    | ((
        document: Document.State,
      ) => Effect.Effect<Readonly<Record<string, Protocol.CellAnalysis>>, Fault>)
    | undefined;
  /** Saves a revision. A store's request for a decision passes through as it is. */
  readonly save:
    | ((
        document: Document.State,
        decisions: Readonly<Record<string, string>>,
      ) => Effect.Effect<
        Backend.Saved | void,
        Fault | Protocol.Problems.DecisionRequiredProblem
      >)
    | undefined;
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

/** What went wrong in `cause`, in words a record can carry. */
const describe = (cause: Cause.Cause<unknown>): string => {
  const failure = Cause.squash(cause);

  return failure instanceof Error ? failure.message : String(failure);
};

/**
 * Whether a scope, or one it was forked from, has begun to close.
 *
 * A layer is built in a scope without a parent, so the scope that a layer was provided in
 * is not seen.
 */
const closing = (scope: Scope.Scope | undefined): boolean =>
  scope !== undefined && (scope.state._tag === "Closed" || closing(scope.parent));

/** Logs what a backend call died of, or the failure its notebook did not expect. */
const logFailure = (operation: string, cause: Cause.Cause<unknown>) =>
  (Cause.hasDies(cause) ? Effect.logError : Effect.logWarning)(
    "mori.backend.call_failed",
    cause,
  ).pipe(Effect.annotateLogs({ operation }));

/**
 * Runs a backend call in a span. A span is exported only when it ends, so a call that is
 * still out after {@link slowAfter} is logged once with the ids it works for.
 */
const watched = <A, E, R>(
  operation: string,
  ids: Trace.Ids,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.logWarning("mori.backend.call_slow").pipe(
      Effect.annotateLogs({ operation, after: slowAfter }),
      Effect.delay(slowAfter),
      Effect.forkDetach,
    ),
    () => effect,
    (timer) => Effect.sync(() => timer.interruptUnsafe()),
  ).pipe(Trace.span(`Backend.${operation}`, ids));

/**
 * Makes a notebook's backend with `make` and answers its engine.
 *
 * A `make` that throws or dies fails with a `BackendError` naming what went wrong,
 * as one that fails does.
 */
export const make = (
  make: Backend.Make,
  context: Backend.Context,
): Effect.Effect<Engine, Backend.BackendError, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Scope.Scope;
    const notebook = { notebook_id: context.notebookId };
    const backend = yield* watched(
      "make",
      notebook,
      Effect.suspend(() => make(context)).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.andThen(
                logFailure("make", cause),
                Effect.fail(
                  Option.getOrElse(
                    Cause.findErrorOption(cause),
                    () => new Backend.BackendError({ message: describe(cause) }),
                  ),
                ),
              ),
        ),
      ),
    );
    let retired = false;
    let active = 0;
    let idle: Deferred.Deferred<void> | null = null;

    /**
     * Runs one backend call for `ids`. `kept` lets an expected error through as it is,
     * and every other failure, a defect, or an exception becomes a `Fault`. An
     * interruption stays an interruption.
     */
    const call = <A, E, K = never, R = never>(
      operation: string,
      ids: Trace.Ids,
      invoke: () => Effect.Effect<A, E, R>,
      kept: (error: E) => error is E & K = (error): error is E & K => false,
    ): Effect.Effect<A, Fault | K, R> =>
      Effect.suspend(() => {
        if (retired) {
          return Effect.fail(
            new Fault({ operation, message: "The document's engine was released" }),
          );
        }
        active += 1;

        const answered = Effect.suspend(invoke).pipe(
          Effect.catchCause((cause): Effect.Effect<never, Fault | K, R> => {
            if (Cause.hasInterruptsOnly(cause)) {
              return Effect.interrupt;
            }
            const error = Cause.findErrorOption(cause);

            return Option.isSome(error) && kept(error.value)
              ? Effect.fail(error.value)
              : Effect.andThen(
                  logFailure(operation, cause),
                  Effect.fail(new Fault({ operation, message: describe(cause) })),
                );
          }),
        );

        return watched(operation, { ...notebook, ...ids }, answered).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              active -= 1;

              if (active === 0 && idle !== null) {
                Deferred.doneUnsafe(idle, Exit.void);
                idle = null;
              }
            }),
          ),
        );
      });

    const queryRelation = backend.queryRelation;
    const exportRelation = backend.exportRelation;
    const commitBinding = backend.commitBinding;
    const readValue = backend.readValue;
    const execute = backend.execute;
    const rehearse = backend.rehearse;
    const solve = backend.solve;
    const analyze = backend.analyze;
    const save = backend.save;
    const replyInput = backend.replyInput;

    const services = backend.services ?? Services.empty();

    return {
      serves: Backend.serves(Backend.commandsOf(backend)),
      syntax: backend.syntax,
      services,
      use: <I, S, A, E>(
        key: Services.Key<I, S>,
        f: (service: S) => Effect.Effect<A, E>,
      ) =>
        Option.match(Services.getOption(services, key), {
          onNone: () => undefined,
          onSome: (service) =>
            call<A, E, E>(
              key.key,
              {},
              () => f(service),
              (_error): _error is E => true,
            ),
        }),
      queryRelation:
        queryRelation &&
        ((executionId, revision, query) =>
          call("queryRelation", { execution_id: executionId }, () =>
            queryRelation(executionId, revision, query),
          )),
      exportRelation:
        exportRelation &&
        ((executionId, revision, format, selection, destination) =>
          call(
            "exportRelation",
            { execution_id: executionId },
            () => exportRelation(executionId, revision, format, selection, destination),
            (error): error is Protocol.Problems.ConflictProblem =>
              Predicate.isTagged(error, "ConflictProblem"),
          )),
      commitBinding:
        commitBinding &&
        ((id, value, requestId) =>
          call(
            "commitBinding",
            { binding_id: id },
            () => commitBinding(id, value, requestId),
            (
              error,
            ): error is
              | Protocol.Problems.InvalidRequestProblem
              | Protocol.Problems.NotFoundProblem =>
              Predicate.isTagged(error, "InvalidRequestProblem") ||
              Predicate.isTagged(error, "NotFoundProblem"),
          )),
      readValue:
        readValue &&
        ((name, revision, accept) =>
          call("readValue", { execution_id: revision.execution_id }, () =>
            readValue(name, revision, accept),
          )),
      prepare: (decisions) =>
        call(
          "prepare",
          {},
          () =>
            backend.prepare(decisions).pipe(
              Effect.map((value): Prepared => ({ value })),
              // Cancelling a preparation interrupts its fiber. Effect skips the handlers of
              // an interrupted fiber where it is interruptible, as it is here, so only an
              // interruption from inside `prepare` reaches this one. A scope that closes
              // also causes one there, when it ends work that `prepare` waits for before it
              // ends the preparation.
              Effect.catchCauseIf(
                (cause) => Cause.hasInterruptsOnly(cause) && !closing(scope),
                () =>
                  Effect.fail(
                    new Backend.BackendError({
                      message: "The preparation was interrupted",
                    }),
                  ),
              ),
            ),
          (error): error is Protocol.Problems.DecisionRequiredProblem =>
            Predicate.isTagged(error, "DecisionRequiredProblem"),
        ),
      start: (runtimeId, prepared) =>
        call("start", { runtime_id: runtimeId }, () =>
          backend.start(runtimeId, prepared.value),
        ),
      stop: (runtimeId) =>
        call("stop", { runtime_id: runtimeId }, () => backend.stop(runtimeId)),
      runCells: (run) =>
        call("runCells", { run_id: run.runId }, () => backend.runCells(run)),
      execute:
        execute === undefined
          ? undefined
          : (run) => call("execute", { run_id: run.runId }, () => execute(run)),
      rehearse:
        rehearse === undefined
          ? undefined
          : (rehearsal) =>
              call("rehearse", { cell_id: rehearsal.cellId }, () =>
                rehearse(rehearsal),
              ),
      solve:
        solve === undefined
          ? undefined
          : (question) =>
              call("solve", { cell_id: question.cellId }, () => solve(question)),
      interrupt: call("interrupt", {}, () => backend.interrupt),
      cancel: (runId) => call("cancel", { run_id: runId }, () => backend.cancel(runId)),
      replyInput:
        replyInput &&
        ((inputId, value) =>
          call(
            "replyInput",
            { input_id: inputId },
            () => replyInput(inputId, value),
            (
              error,
            ): error is
              | Protocol.Problems.ConflictProblem
              | Protocol.Problems.NotFoundProblem =>
              Predicate.isTagged(error, "ConflictProblem") ||
              Predicate.isTagged(error, "NotFoundProblem"),
          )),
      forget: (runId) => call("forget", { run_id: runId }, () => backend.forget(runId)),
      analyze:
        analyze === undefined
          ? undefined
          : (document) => call("analyze", {}, () => analyze(document)),
      save:
        save === undefined
          ? undefined
          : (document, decisions) =>
              call(
                "save",
                {},
                () => save(document, decisions),
                (error): error is Protocol.Problems.DecisionRequiredProblem =>
                  Predicate.isTagged(error, "DecisionRequiredProblem"),
              ),
      retire: Effect.suspend(() => {
        retired = true;

        if (active === 0) {
          return Effect.void;
        }
        idle ??= Deferred.makeUnsafe<void>();

        return Deferred.await(idle);
      }),
    } satisfies Engine;
  });
