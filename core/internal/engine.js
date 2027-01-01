import { Cause, Context as Services, Data, Deferred, Effect, Exit, Option, Predicate, Scope, } from "effect";
import * as Backend from "../Backend.js";
import * as Trace from "../Trace.js";
/** How long a backend call may take before the log names it. */
const slowAfter = "10 seconds";
/** A backend call that threw, died, or failed, or that came after the engine retired. */
export class Fault extends Data.TaggedError("@mori/core/Fault") {
}
/** Whether a failure is a {@link Fault}. */
export const isFault = (error) => Predicate.isTagged(error, "@mori/core/Fault");
/** What went wrong in `cause`, in words a record can carry. */
const describe = (cause) => {
    const failure = Cause.squash(cause);
    return failure instanceof Error ? failure.message : String(failure);
};
/**
 * Whether a scope, or one it was forked from, has begun to close.
 *
 * A layer is built in a scope without a parent, so the scope that a layer was provided in
 * is not seen.
 */
const closing = (scope) => scope !== undefined && (scope.state._tag === "Closed" || closing(scope.parent));
/** Logs what a backend call died of, or the failure its notebook did not expect. */
const logFailure = (operation, cause) => (Cause.hasDies(cause) ? Effect.logError : Effect.logWarning)("mori.backend.call_failed", cause).pipe(Effect.annotateLogs({ operation }));
/**
 * Runs a backend call in a span. A span is exported only when it ends, so a call that is
 * still out after {@link slowAfter} is logged once with the ids it works for.
 */
const watched = (operation, ids, effect) => Effect.acquireUseRelease(Effect.logWarning("mori.backend.call_slow").pipe(Effect.annotateLogs({ operation, after: slowAfter }), Effect.delay(slowAfter), Effect.forkDetach), () => effect, (timer) => Effect.sync(() => timer.interruptUnsafe())).pipe(Trace.span(`Backend.${operation}`, ids));
/**
 * Makes a notebook's backend with `make` and answers its engine.
 *
 * A `make` that throws or dies fails with a `BackendError` naming what went wrong,
 * as one that fails does.
 */
export const make = (make, context) => Effect.gen(function* () {
    const scope = yield* Scope.Scope;
    const notebook = { notebook_id: context.notebookId };
    const backend = yield* watched("make", notebook, Effect.suspend(() => make(context)).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.andThen(logFailure("make", cause), Effect.fail(Option.getOrElse(Cause.findErrorOption(cause), () => new Backend.BackendError({ message: describe(cause) })))))));
    let retired = false;
    let active = 0;
    let idle = null;
    /**
     * Runs one backend call for `ids`. `kept` lets an expected error through as it is,
     * and every other failure, a defect, or an exception becomes a `Fault`. An
     * interruption stays an interruption.
     */
    const call = (operation, ids, invoke, kept = (error) => false) => Effect.suspend(() => {
        if (retired) {
            return Effect.fail(new Fault({ operation, message: "The document's engine was released" }));
        }
        active += 1;
        const answered = Effect.suspend(invoke).pipe(Effect.catchCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) {
                return Effect.interrupt;
            }
            const error = Cause.findErrorOption(cause);
            return Option.isSome(error) && kept(error.value)
                ? Effect.fail(error.value)
                : Effect.andThen(logFailure(operation, cause), Effect.fail(new Fault({ operation, message: describe(cause) })));
        }));
        return watched(operation, { ...notebook, ...ids }, answered).pipe(Effect.ensuring(Effect.sync(() => {
            active -= 1;
            if (active === 0 && idle !== null) {
                Deferred.doneUnsafe(idle, Exit.void);
                idle = null;
            }
        })));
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
        use: (key, f) => Option.match(Services.getOption(services, key), {
            onNone: () => undefined,
            onSome: (service) => call(key.key, {}, () => f(service), (_error) => true),
        }),
        queryRelation: queryRelation &&
            ((executionId, revision, query) => call("queryRelation", { execution_id: executionId }, () => queryRelation(executionId, revision, query))),
        exportRelation: exportRelation &&
            ((executionId, revision, format, selection, destination) => call("exportRelation", { execution_id: executionId }, () => exportRelation(executionId, revision, format, selection, destination), (error) => Predicate.isTagged(error, "ConflictProblem"))),
        commitBinding: commitBinding &&
            ((id, value, requestId) => call("commitBinding", { binding_id: id }, () => commitBinding(id, value, requestId), (error) => Predicate.isTagged(error, "InvalidRequestProblem") ||
                Predicate.isTagged(error, "NotFoundProblem"))),
        readValue: readValue &&
            ((name, revision, accept) => call("readValue", { execution_id: revision.execution_id }, () => readValue(name, revision, accept))),
        prepare: (decisions) => call("prepare", {}, () => backend.prepare(decisions).pipe(Effect.map((value) => ({ value })), 
        // Cancelling a preparation interrupts its fiber. Effect skips the handlers of
        // an interrupted fiber where it is interruptible, as it is here, so only an
        // interruption from inside `prepare` reaches this one. A scope that closes
        // also causes one there, when it ends work that `prepare` waits for before it
        // ends the preparation.
        Effect.catchCauseIf((cause) => Cause.hasInterruptsOnly(cause) && !closing(scope), () => Effect.fail(new Backend.BackendError({
            message: "The preparation was interrupted",
        })))), (error) => Predicate.isTagged(error, "DecisionRequiredProblem")),
        start: (runtimeId, prepared) => call("start", { runtime_id: runtimeId }, () => backend.start(runtimeId, prepared.value)),
        stop: (runtimeId) => call("stop", { runtime_id: runtimeId }, () => backend.stop(runtimeId)),
        runCells: (run) => call("runCells", { run_id: run.runId }, () => backend.runCells(run)),
        execute: execute === undefined
            ? undefined
            : (run) => call("execute", { run_id: run.runId }, () => execute(run)),
        rehearse: rehearse === undefined
            ? undefined
            : (rehearsal) => call("rehearse", { cell_id: rehearsal.cellId }, () => rehearse(rehearsal)),
        solve: solve === undefined
            ? undefined
            : (question) => call("solve", { cell_id: question.cellId }, () => solve(question)),
        interrupt: call("interrupt", {}, () => backend.interrupt),
        cancel: (runId) => call("cancel", { run_id: runId }, () => backend.cancel(runId)),
        replyInput: replyInput &&
            ((inputId, value) => call("replyInput", { input_id: inputId }, () => replyInput(inputId, value), (error) => Predicate.isTagged(error, "ConflictProblem") ||
                Predicate.isTagged(error, "NotFoundProblem"))),
        forget: (runId) => call("forget", { run_id: runId }, () => backend.forget(runId)),
        analyze: analyze === undefined
            ? undefined
            : (document) => call("analyze", {}, () => analyze(document)),
        save: save === undefined
            ? undefined
            : (document, decisions) => call("save", {}, () => save(document, decisions), (error) => Predicate.isTagged(error, "DecisionRequiredProblem")),
        retire: Effect.suspend(() => {
            retired = true;
            if (active === 0) {
                return Effect.void;
            }
            idle ??= Deferred.makeUnsafe();
            return Deferred.await(idle);
        }),
    };
});
