import { Cause, Clock, Deferred, Duration, Effect, Exit, Fiber, Queue, Ref, Result, Scope, Semaphore, } from "effect";
import * as Bindings from "../protocol/extensions/bindings.js";
import * as RuntimeBindings from "./internal/bindings.js";
import * as Backend from "./Backend.js";
import * as AppConfig from "./internal/config.js";
import * as Document from "./Document.js";
import * as Ids from "./Ids.js";
import * as Engine from "./internal/engine.js";
import { Executions } from "./internal/executions.js";
import * as Lifecycle from "./internal/lifecycle.js";
import * as Reads from "./internal/reads.js";
import { Problems, Schemas } from "./Protocol.js";
import * as Records from "./Records.js";
import * as Trace from "./Trace.js";
/** How long a try may keep others waiting who want to use the runtime. */
const courtesy = "250 millis";
/** How many analyzed sources a notebook remembers the references of. */
const rememberedSources = 512;
/** How many reports a notebook applies before it lets another change take the lock. */
const reportsPerTurn = 256;
const internal = (fault) => new Problems.InternalProblem({ detail: fault.message });
/** Waits until the backend works on none of the runner's runs. */
const whenIdle = (owner) => Effect.suspend(() => {
    if (owner.inFlight.size === 0) {
        return Effect.void;
    }
    owner.idle ??= Deferred.makeUnsafe();
    return Deferred.await(owner.idle);
});
/**
 * Creates a notebook and its backend in the current scope.
 *
 * Closing the scope stops the notebook's fibers and releases the backend. The host
 * calls {@link Handle.dispose} first to publish removals.
 */
export const make = Effect.fnUntraced(function* (options) {
    /** Taken by every change and by opening the stream. See {@link Handle.lock}. */
    const lock = yield* Semaphore.make(1);
    const records = yield* Records.make(options.stream);
    const notebookId = options.document.notebookId;
    const clock = yield* Clock.Clock;
    const scope = yield* Scope.Scope;
    const retention = Duration.toMillis(options.retention ?? "60 seconds");
    const now = () => Schemas.Timestamp.make(new Date(clock.currentTimeMillisUnsafe()).toISOString());
    // Retention measures elapsed time, so wall-clock jumps neither expire nor keep results.
    const elapsed = () => Number(clock.monotonicTimeNanosUnsafe() / 1000000n);
    const document = yield* Ref.make(options.document);
    for (const cell of options.document.cells.values()) {
        records.put("cell", Document.cellRecord(options.document, cell));
    }
    records.put("document", Document.record(options.document));
    let state = Lifecycle.none;
    /** The closings of preparations no runtime keeps, until each has released everything. */
    const releasing = new Set();
    /** The latest published state of each run a cancellation is answering for. */
    const answering = new Map();
    /** The description of each cell code the current document holds. */
    let described = new Map();
    /** The names each analyzed source reads, by code fingerprint, newest last. */
    const sources = new Map();
    const executions = new Executions();
    /** Who waits for each run to complete. */
    const runWaiters = new Map();
    /** Who waits for the runtime to reach a state, each with whether it has. */
    const stateWaiters = new Set();
    /**
     * Orders the commands that hand work to the backend or take it back: dispatch,
     * start, stop, restart, interrupt, cancel, and input replies. A command holds it
     * across its backend call, which runs without the lock, and takes the lock only to
     * change state, so a backend that waits delays no reader and no edit. Control comes
     * first: it is never taken while the lock is held.
     */
    const control = yield* Semaphore.make(1);
    /**
     * Held by one save at a time, from the revision it takes to what it records as saved,
     * so the document never says that the store holds a revision a later save replaced.
     */
    const saves = yield* Semaphore.make(1);
    const controlled = (effect) => control.withPermits(1)(effect);
    /** Held by one try at a time. */
    const trying = yield* Semaphore.make(1);
    /** The last try of each cell that has not answered. */
    const tries = new Map();
    /** The try that the backend works on. */
    let trial = null;
    /** The last run that a try started. */
    let typed = null;
    /** Held by one question at a time. */
    const solving = yield* Semaphore.make(1);
    /** The last question. */
    let question = null;
    /** Ends the search in progress. */
    let searching = null;
    /** Stops the try or the search in progress if it takes much longer, for someone who waits for it. */
    const hurry = Effect.suspend(() => {
        const slow = trial;
        const search = searching;
        if (search !== null) {
            return Deferred.succeed(search, undefined).pipe(Effect.delay(courtesy), Effect.forkIn(scope), Effect.asVoid);
        }
        return slow === null
            ? Effect.void
            : Deferred.succeed(slow.stop, "other-work").pipe(Effect.delay(courtesy), Effect.forkIn(scope), Effect.asVoid);
    });
    /**
     * Runs `effect` under the lock. Waiting for the lock can be interrupted, but a
     * section that holds it runs to its end, so the stream never shows half a change.
     */
    const locked = (effect) => lock.withPermits(1)(Effect.uninterruptible(effect));
    /** Reports the backend made that the notebook has not applied yet, oldest first. */
    const inbox = [];
    /** How many reports the backend has made, applied or not. */
    let reported = 0;
    const arrived = yield* Queue.sliding(1);
    /** Completed runs, each with when what only its retention keeps leaves. */
    const expiring = yield* Queue.unbounded();
    const analyses = yield* Queue.sliding(1);
    /** Counts what outdates an analysis under way: a runtime's own, and a runtime's end. */
    let superseding = 0;
    /** Asks for an analysis, unless one that an edit asked for waits already. */
    const reanalyze = Effect.flatMap(Queue.size(analyses), (waiting) => waiting > 0 ? Effect.void : Queue.offer(analyses, null));
    const used = Deferred.makeUnsafe();
    const markUsed = Deferred.succeed(used, undefined).pipe(Effect.asVoid);
    /** Waits for a run to complete, and answers it, or undefined once the notebook let it go. */
    const awaitRun = (runId) => Effect.suspend(() => {
        const run = executions.run(runId);
        if (run === undefined || run.state.status === "completed") {
            return Effect.succeed(run);
        }
        let waiter = runWaiters.get(runId);
        if (waiter === undefined) {
            waiter = Deferred.makeUnsafe();
            runWaiters.set(runId, waiter);
        }
        return Deferred.await(waiter);
    });
    /** Waits until the runtime's state is one that `reached` accepts. */
    const awaitState = (reached) => Effect.suspend(() => {
        if (reached(state)) {
            return Effect.void;
        }
        const waiter = { reached, done: Deferred.makeUnsafe() };
        stateWaiters.add(waiter);
        return Deferred.await(waiter.done).pipe(Effect.ensuring(Effect.sync(() => stateWaiters.delete(waiter))));
    });
    /** Publishes `run` under each of `others` as well, whose requests it serves too. */
    const share = (run, others) => {
        for (const requestId of others) {
            records.put("run", run, requestId);
        }
        return { runId: run.id, completed: Effect.asVoid(awaitRun(run.id)) };
    };
    // The engine holds the backend, and every call goes through it.
    const engine = yield* Engine.make(options.backend, {
        notebookId,
        document: options.document,
        awaitUse: Deferred.await(used),
        currentDocument: () => Ref.getUnsafe(document),
        schedule: (runtimeId, version, cellIds, requestIds = []) => locked(Effect.gen(function* () {
            const current = yield* Ref.get(document);
            if (state._tag !== "Ready" ||
                state.runtime.id !== runtimeId ||
                current.version !== version ||
                !cellIds.length) {
                return null;
            }
            const { pending } = state.resources.runner;
            const asked = JSON.stringify([version, cellIds]);
            // A run that has yet to begin reads what its cells hold by then, so it serves
            // a later request for the same cells too. It keeps the revision it was accepted
            // with, whose cells an edit and its undo replace with others of the same etag.
            for (const [runId, held] of pending) {
                const waiting = held === asked ? executions.run(runId) : undefined;
                if (waiting !== undefined) {
                    return share(waiting, requestIds);
                }
            }
            const run = yield* accept(state, { kind: "runtime" }, (runId) => ({ kind: "cells", runId, document: current, cellIds }), requestIds[0] ?? null);
            pending.set(run.id, asked);
            return share(run, requestIds.slice(1));
        })),
        report: (event) => Effect.sync(() => {
            inbox.push(event);
            reported += 1;
            Queue.offerUnsafe(arrived, undefined);
        }),
    });
    // A table lists the formats this notebook writes for it: Parquet when the engine
    // exports, unless the backend listed its own, and none when the notebook does not
    // offer exports.
    const exports = options.exportRelations === true && engine.exportRelation !== undefined;
    const exportable = ({ export: formats, ...table }) => {
        const listed = exports ? (formats ?? ["parquet"]) : [];
        return listed.length === 0 ? table : { ...table, export: listed };
    };
    /** Runs the notebook released that the backend has yet to forget, oldest first. */
    const released = [];
    const forgetting = yield* Queue.sliding(1);
    // A run leaves the list only as its `forget` goes out, outside the lock, so an
    // interruption forgets no run twice and loses none.
    const forget = Effect.suspend(() => {
        const runId = released.shift();
        return runId === undefined
            ? Effect.void
            : Effect.andThen(
            // The engine logged a `forget` that failed, and nothing else waits for it.
            Effect.ignore(engine.forget(runId)), forget);
    });
    yield* Queue.take(forgetting).pipe(Effect.andThen(Effect.uninterruptible(forget)), Effect.forever, Effect.forkScoped);
    // ---- publication ----------------------------------------------------
    const settleRun = (runId, run) => {
        const waiter = runWaiters.get(runId);
        if (!waiter) {
            return;
        }
        runWaiters.delete(runId);
        Deferred.doneUnsafe(waiter, Exit.succeed(run));
    };
    /** The runner of the live runtime, if there is one. */
    const runner = () => Lifecycle.live(state)?.resources.runner;
    /** Records that the backend is done with a run, waking the runner once it is idle. */
    const landed = (runId) => {
        const current = runner();
        if (!current?.inFlight.delete(runId) ||
            current.inFlight.size > 0 ||
            current.idle === null) {
            return;
        }
        const waiting = current.idle;
        current.idle = null;
        Deferred.doneUnsafe(waiting, Exit.void);
    };
    /** The names a source reads, by its fingerprint, when an analysis described it. */
    const refsOf = (fingerprint) => sources.get(fingerprint);
    const apply = (changes) => Effect.sync(() => {
        for (const change of changes) {
            switch (change._tag) {
                case "Run":
                    records.put("run", change.run, change.requestId);
                    if (answering.has(change.run.id)) {
                        answering.set(change.run.id, change.run);
                    }
                    if (change.run.state.status === "completed") {
                        runner()?.pending.delete(change.run.id);
                        landed(change.run.id);
                        settleRun(change.run.id, change.run);
                        Queue.offerUnsafe(expiring, {
                            runId: change.run.id,
                            at: elapsed() + retention,
                        });
                    }
                    break;
                case "Execution":
                    records.put("execution", change.execution, change.requestId);
                    break;
                case "Item":
                    records.put(change.kind, change.item, change.requestId);
                    break;
                case "Removed":
                    if (change.kind === "run") {
                        for (const segment of records.all("mori.segment")) {
                            if (segment.run_id === change.id) {
                                records.remove("mori.segment", segment.id);
                            }
                        }
                    }
                    records.remove(change.kind, change.id, change.requestId);
                    break;
                case "Released":
                    runner()?.pending.delete(change.runId);
                    landed(change.runId);
                    settleRun(change.runId, undefined);
                    released.push(change.runId);
                    Queue.offerUnsafe(forgetting, undefined);
                    break;
            }
        }
    });
    const gone = new Problems.NotFoundProblem({ detail: `No document ${notebookId}` });
    const deleting = new Problems.ConflictProblem({
        detail: `Document ${notebookId} is being deleted`,
    });
    const require = Effect.suspend(() => state._tag === "Closed" ? Effect.fail(gone) : Effect.void);
    const requireLive = Effect.gen(function* () {
        yield* require;
        const live = Lifecycle.live(state);
        if (live === null) {
            return yield* new Problems.NoRuntimeProblem({
                detail: `Document ${notebookId} has no runtime. Start one first.`,
            });
        }
        return live;
    });
    const requireReady = Effect.gen(function* () {
        const live = yield* requireLive;
        if (live._tag !== "Ready") {
            return yield* new Problems.ConflictProblem({
                detail: `The runtime is ${live.runtime.state.status}`,
            });
        }
        return live;
    });
    // ---- document -------------------------------------------------------
    /** Publishes the syntax of `state`, reusing the description of code that did not change. */
    const describe = Effect.fnUntraced(function* (state, requestId) {
        const parser = engine.syntax;
        if (parser === undefined) {
            return;
        }
        const cells = {};
        const next = new Map();
        for (const cell of state.cells.values()) {
            let description = next.get(cell.code) ?? described.get(cell.code);
            if (description === undefined) {
                try {
                    description = parser.describe(cell.code);
                }
                catch (error) {
                    // A cell the parser cannot describe reads as code in the notebook's language.
                    yield* Effect.logWarning("mori.syntax.failed", Cause.die(error)).pipe(Effect.annotateLogs({ notebook_id: notebookId, cell_id: cell.id }));
                    continue;
                }
            }
            next.set(cell.code, description);
            cells[cell.id] = { etag: cell.etag, engine: parser.engine, ...description };
        }
        described = next;
        records.put("mori.syntax", {
            notebook_id: notebookId,
            document_etag: state.etag,
            engine: parser.engine,
            language: parser.language,
            cells,
        }, requestId);
    });
    const refresh = (requestId) => {
        const record = Document.record(Ref.getUnsafe(document));
        if (JSON.stringify(record) !== JSON.stringify(records.get("document", notebookId))) {
            records.put("document", record, requestId);
        }
    };
    const publishChanged = Effect.fnUntraced(function* (previous, applied, requestId) {
        yield* Ref.set(document, applied.state);
        const state = applied.state;
        const revised = state.etag !== previous.etag;
        // A client draws between any two events and reads a cell by the description at its
        // etag, so the description of a revision arrives before the cells it describes.
        if (revised) {
            yield* describe(state, requestId);
        }
        for (const cell of applied.changed) {
            records.put("cell", Document.cellRecord(state, cell), requestId);
        }
        for (const id of applied.removed) {
            yield* apply(executions.removeCell(id, requestId));
            records.remove("cell", id, requestId);
        }
        refresh(requestId);
        if (revised) {
            yield* Queue.offer(analyses, requestId);
        }
    });
    const response = (cells) => ({
        document: Document.record(Ref.getUnsafe(document)),
        cells,
    });
    const stale = (index, cell, detail) => new Problems.PreconditionFailedProblem({
        detail,
        index,
        cell,
        document: Document.record(Ref.getUnsafe(document)),
    });
    // ---- runtime --------------------------------------------------------
    const newRuntime = () => ({
        id: Ids.runtime(),
        notebook_id: notebookId,
        marimo_version: null,
        created_at: now(),
        state: { status: "starting", message: null },
    });
    const clearBindings = (requestId) => {
        for (const { id } of records.all("mori.binding")) {
            records.remove("mori.binding", id, requestId);
        }
    };
    const publish = (change) => {
        if (change._tag === "Removed") {
            clearBindings(change.request);
            records.remove("runtime", change.id, change.request);
            return;
        }
        if (change.runtime.state.status !== "ready") {
            clearBindings(change.request);
        }
        records.put("runtime", change.runtime, change.request);
        for (const binding of change.bindings) {
            records.put("mori.binding", binding, change.request);
        }
    };
    /**
     * Closes a preparation's scope in a fiber of its own, since that may call the backend,
     * which no one waits for under the lock. The next preparation waits for it.
     */
    const release = (preparation) => Scope.close(preparation, Exit.void).pipe(Effect.forkIn(scope, { uninterruptible: true }), Effect.flatMap((fiber) => Effect.sync(() => {
        releasing.add(fiber);
        fiber.addObserver(() => releasing.delete(fiber));
    })));
    /**
     * Takes the runtime to its next state under the lock: publishes what the step shows,
     * then tells who waits for it, and lets go of what no runtime keeps any more. A waiter
     * resumes at once, so everything it may read is in place by then.
     */
    const advance = (step) => Effect.gen(function* () {
        state = step.state;
        step.published.forEach(publish);
        for (const waiter of stateWaiters) {
            if (waiter.reached(state)) {
                stateWaiters.delete(waiter);
                Deferred.doneUnsafe(waiter.done, Exit.void);
            }
        }
        // The runner may be in a backend call, which no one waits for under the lock.
        for (const { runner, preparation } of step.released) {
            yield* Scope.close(runner.scope, Exit.void).pipe(Effect.forkIn(scope));
            yield* release(preparation);
        }
        return step.state;
    });
    /**
     * Reserves a queued run for the backend under the lock. Answers `send` once the
     * run is in flight, `drop` when it can no longer run, and `wait` while the backend is
     * busy with another run, including one the runtime scheduled itself. A stop and the
     * end of a runtime complete every run it had not handed over, so a run that waits
     * belongs to a runtime that is ready.
     */
    const reserve = (owner, next) => {
        const run = executions.run(next.runId);
        if (run === undefined || run.state.status === "completed") {
            return "drop";
        }
        if (owner.inFlight.size > 0) {
            return "wait";
        }
        owner.pending.delete(next.runId);
        owner.inFlight.add(next.runId);
        return "send";
    };
    /** Hands a reserved run to the backend. */
    const send = (next) => next.kind === "cells"
        ? engine.runCells({
            runId: next.runId,
            document: next.document,
            cellIds: next.cellIds,
        })
        : (engine.execute?.({ runId: next.runId, code: next.code }) ?? Effect.void);
    /** A runtime to publish, with a runner of its own beside its `preparation`. */
    const reserveRuntime = Effect.fnUntraced(function* (preparation) {
        const runtime = newRuntime();
        const owner = {
            scope: yield* Scope.fork(scope),
            queue: yield* Queue.unbounded(),
            pending: new Map(),
            inFlight: new Set(),
            idle: null,
        };
        const handOver = (next) => whenIdle(owner).pipe(Effect.andThen(controlled(decide(Effect.sync(() => reserve(owner, next)), (decision) => decision === "send"
            ? send(next).pipe(Effect.catch((error) => faulted(runtime.id, error)))
            : Effect.void))), Effect.flatMap(([decision]) => decision === "wait" ? handOver(next) : Effect.void));
        yield* Queue.take(owner.queue).pipe(Effect.flatMap(({ run, caller }) => handOver(run).pipe(Trace.under(caller, {
            notebook_id: notebookId,
            runtime_id: runtime.id,
        }))), Effect.forever, Effect.forkIn(owner.scope));
        return { runtime, resources: { runner: owner, preparation } };
    });
    /** Cancels every run the backend has not received. */
    const cancelPending = Effect.fnUntraced(function* ({ resources }) {
        const at = now();
        for (const runId of resources.runner.pending.keys()) {
            yield* apply(executions.finish(runId, "cancelled", null, at));
        }
    });
    /**
     * Ends the runtime with its runs, as `step` says from the time it ends at.
     *
     * A replacement that took over prepares, and is then sent its `start`.
     */
    const finish = Effect.fnUntraced(function* (failure, step) {
        const at = now();
        yield* apply(executions.interrupt(failure, at));
        // The runtime's namespace is gone, so later results never depend on its bindings.
        executions.forgetBindings();
        const next = yield* advance(step(at));
        // An analysis can say what the engine only knew from the runtime's values.
        superseding += 1;
        yield* reanalyze;
        if (next._tag === "Starting") {
            yield* launch(next);
        }
    });
    const endRuntime = (live, outcome) => finish(outcome.kind === "failed" ? (outcome.message ?? "The runtime exited") : null, (at) => Lifecycle.end(live, outcome, at));
    const observeRuntime = Effect.fnUntraced(function* (event) {
        const live = Lifecycle.live(state);
        if (live?.runtime.id !== event.runtimeId) {
            return;
        }
        switch (event._tag) {
            case "Starting":
                if (live._tag === "Starting") {
                    yield* advance(Lifecycle.progress(live, event.message ?? null));
                }
                return;
            case "Running": {
                if (live._tag !== "Starting" && live._tag !== "Ready") {
                    return;
                }
                const declared = RuntimeBindings.initial(live.runtime.id, (live._tag === "Starting" && event.bindings) || []);
                if (typeof declared === "string" ||
                    (declared.size > 0 && !engine.commitBinding)) {
                    return yield* endRuntime(live, {
                        kind: "failed",
                        message: typeof declared === "string"
                            ? declared
                            : "Writable bindings require a commitBinding handler",
                    });
                }
                yield* advance(Lifecycle.ready(live, event.version ?? null, [...declared.values()]));
                return;
            }
            case "Stopped":
                return yield* endRuntime(live, { kind: "stopped" });
            case "Exited":
                return yield* endRuntime(live, live.runtime.state.status === "stopping"
                    ? { kind: "stopped" }
                    : { kind: "failed", message: event.reason ?? null });
            case "Reset": {
                if (live._tag !== "Ready") {
                    return;
                }
                // The runtime lost its namespace, so it ends and a replacement takes over, as
                // after a restart, and no result it produced is live any more.
                const next = yield* reserveRuntime(yield* Scope.fork(scope));
                return yield* finish(event.reason, (at) => Lifecycle.reset(live, event.reason, at, next));
            }
        }
    });
    /** The key of the request behind a change, or null when none caused it. */
    const requestOf = (cause) => cause === undefined
        ? null
        : "runId" in cause
            ? executions.requestOf(cause.runId)
            : cause.requestId;
    /** Publishes what the document as it is reads as, under the lock. */
    const publishAnalysis = (cells, requestId) => {
        const analyzed = Ref.getUnsafe(document);
        for (const cell of analyzed.cells.values()) {
            const refs = cells[cell.id]?.refs;
            if (refs === undefined) {
                continue;
            }
            sources.delete(cell.code_fingerprint);
            sources.set(cell.code_fingerprint, refs);
        }
        for (const fingerprint of sources.keys()) {
            if (sources.size <= rememberedSources) {
                break;
            }
            sources.delete(fingerprint);
        }
        const analysis = { notebook_id: notebookId, document_etag: analyzed.etag, cells };
        if (JSON.stringify(analysis) !== JSON.stringify(records.get("analysis", notebookId))) {
            records.put("analysis", analysis, requestId);
        }
    };
    const observe = Effect.fnUntraced(function* (event) {
        if (state._tag === "Closed") {
            return;
        }
        /** The runtime an event names, while it is live. */
        const liveAs = (id) => {
            const live = Lifecycle.live(state);
            return live?.runtime.id === id ? live : null;
        };
        switch (event._tag) {
            case "Links":
                if (event.links.document_etag === Ref.getUnsafe(document).etag) {
                    records.put("mori.links", event.links);
                }
                return;
            case "Segment":
                if (executions.run(event.segment.run_id) !== undefined) {
                    records.put("mori.segment", event.segment);
                }
                return;
            case "Starting":
            case "Running":
            case "Stopped":
            case "Exited":
            case "Reset":
                return yield* observeRuntime(event);
            case "Analyzed": {
                if (liveAs(event.runtimeId) === null) {
                    return;
                }
                // The engine reads the later document with what the run found out as well.
                if (event.documentEtag !== Ref.getUnsafe(document).etag) {
                    return yield* reanalyze;
                }
                superseding += 1;
                return publishAnalysis(event.cells, null);
            }
            case "Scheduled": {
                const live = liveAs(event.runtimeId);
                if (live === null) {
                    return;
                }
                const changes = executions.schedule({
                    id: event.runId,
                    notebook_id: notebookId,
                    runtime_id: live.runtime.id,
                    origin: event.origin,
                    created_at: now(),
                    state: { status: "queued" },
                });
                // The runtime is busy with its own run, so the runner waits for it to end.
                if (changes.length > 0) {
                    live.resources.runner.inFlight.add(event.runId);
                }
                return yield* apply(changes);
            }
            case "Planned": {
                const run = executions.run(event.runId);
                if (run === undefined) {
                    return;
                }
                return yield* apply(executions.plan(event.runId, event.executions, run.runtime_id, now(), refsOf));
            }
            case "Caused":
                return yield* apply(executions.cause(event.executionId, event.causedById));
            case "Started":
                return yield* apply(executions.start(event.executionId, event.at ?? now()));
            case "Completed":
                return yield* apply(executions.complete(event.executionId, event.outcome, event.dependsOn, event.at ?? now(), refsOf));
            case "OutputDisplayed":
                return yield* apply(executions.display(event.executionId, event.media ?? null, options.previewOutputs === true, event.relation && exportable(event.relation)));
            case "ConsoleAppended":
                return yield* apply(executions.appendConsole(event.executionId, event.content, event.id));
            case "ConsoleCleared":
                return yield* apply(executions.clearConsole(event.executionId));
            case "VariableBound":
                return yield* apply(executions.bind(event.executionId, event.name, event.type ?? null, event.preview ?? null, event.revision));
            case "VariableUpdated":
                return liveAs(event.runtimeId) === null
                    ? undefined
                    : yield* apply(executions.update(event.name, event.type, event.preview, event.exemptCell, requestOf(event.cause)));
            case "Advanced":
                return liveAs(event.runtimeId) === null
                    ? undefined
                    : yield* apply(executions.advance(event.executionId, event.name));
            case "VariableUnbound":
                return liveAs(event.runtimeId) === null
                    ? undefined
                    : yield* apply(executions.unbind(event.name, requestOf(event.cause)));
            case "BindingRemoved":
                if (liveAs(event.runtimeId) !== null) {
                    records.remove("mori.binding", event.id, requestOf(event.cause));
                }
                return;
            case "InputRequested":
                return yield* apply(executions.request(event.executionId, event.prompt, event.password ?? false, event.id));
            case "RunDone":
                return yield* apply(executions.finish(event.runId, event.outcome, event.message ?? null, now()));
        }
    });
    // ---- background work ------------------------------------------------
    /**
     * Whether an input's answer is on its way to the backend. The backend's reports wait
     * in the inbox meanwhile, so the input is answered before anything the answer led to,
     * such as its execution's completion, which would otherwise cancel it first.
     */
    let delivering = false;
    /**
     * Fails what a report the notebook could not apply was about, since clients would
     * otherwise see a result without what the report said, or a runtime that never starts.
     */
    const lose = Effect.fnUntraced(function* (event, defect) {
        const reason = defect instanceof Error ? defect.message : String(defect);
        const message = `The notebook could not apply the engine's ${event._tag} report: ${reason}`;
        switch (event._tag) {
            case "Running":
            case "Stopped":
            case "Exited":
            case "Reset": {
                const live = Lifecycle.live(state);
                return live?.runtime.id === event.runtimeId
                    ? yield* endRuntime(live, { kind: "failed", message })
                    : undefined;
            }
            case "RunDone":
                return yield* apply(executions.finish(event.runId, "failed", message, now()));
            case "Planned":
                return yield* apply(executions.fault(event, message, now()));
            default:
                return "executionId" in event
                    ? yield* apply(executions.fault(event, message, now()))
                    : undefined;
        }
    });
    /**
     * Applies one report. One the notebook cannot apply, as one that lacks its record,
     * is logged and dropped, since the reports after it still count.
     */
    const receive = (event) => observe(event).pipe(Effect.catchDefect((defect) => Effect.logError("mori.backend.report_failed", Cause.die(defect)).pipe(Effect.annotateLogs({ notebook_id: notebookId, report: event._tag }), Effect.andThen(lose(event, defect)))));
    /** Applies the oldest reports, at most {@link reportsPerTurn}, unless they are held. */
    const applyReports = locked(Effect.suspend(() => Effect.forEach(delivering ? [] : inbox.splice(0, reportsPerTurn), receive, {
        discard: true,
    })));
    /**
     * Applies the reports the backend had made when this began, in order, unless an
     * answer is being delivered.
     *
     * The lock is free between turns, so a cell that reports without end delays an edit by
     * one turn, and a command that must see what the backend reported before it waits for
     * no later report. Such a command takes the lock after this, which waits for a turn
     * another fiber took.
     */
    const caughtUp = Effect.suspend(() => {
        const made = reported;
        const behind = () => !delivering && reported - inbox.length < made;
        return Effect.gen(function* () {
            while (behind()) {
                yield* applyReports;
                yield* Effect.yieldNow;
            }
        });
    });
    /**
     * The runtime `answer` names as the stream last published it, once every report the
     * backend made is applied, so a command's answer is never older than the stream.
     */
    const answered = (answer) => Effect.andThen(caughtUp, locked(Effect.sync(() => {
        const current = Lifecycle.runtime(state);
        return current?.id === answer.id ? current : answer;
    })));
    /**
     * Runs a command's `step` under the lock, then its backend `call` without it.
     *
     * Waiting for the lock can be interrupted. Once the lock is held, the step, the lock's
     * release, and the call run to their end, so the stream never shows a decision whose
     * call never reached the backend. A call that waits for something else than the backend
     * takes `restore`, which lets that wait be interrupted.
     */
    const decide = (step, call) => Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
        const decided = yield* Effect.scoped(Effect.andThen(restore(lock.takeScoped(1)), step));
        return [decided, yield* call(decided, restore)];
    }));
    /**
     * Has the backend prepare in a fiber of the preparation's scope `own`, outside control,
     * once every earlier preparation has released what it acquired, and hands `next` the
     * outcome.
     *
     * What the backend acquires is in a scope `own` holds from before the fiber, and a scope
     * closes what it holds last first. So closing `own` stops the backend's `prepare`
     * before it releases anything.
     */
    const preparing = Effect.fnUntraced(function* (own, decisions, next) {
        const acquired = yield* Scope.fork(own);
        yield* Effect.suspend(() => Fiber.awaitAll([...releasing])).pipe(Effect.andThen(engine.prepare(decisions).pipe(Scope.provide(acquired), Effect.result)), Effect.flatMap(next), Effect.forkIn(own));
    });
    /**
     * Prepares a replacement with the decisions the runtime it replaces started with, then
     * sends the backend its `start` under control, so after every call the old runtime's
     * commands still have out. A stop meanwhile withdraws the replacement. A preparation
     * that asks for a new decision ends the replacement `failed`, naming it, and the client
     * answers it with an explicit start.
     */
    const launch = ({ runtime, decisions, resources }) => preparing(resources.preparation, decisions, (prepared) => {
        if (Result.isFailure(prepared)) {
            const { failure } = prepared;
            return faulted(runtime.id, failure._tag === "@mori/core/Fault"
                ? failure
                : new Engine.Fault({
                    operation: "prepare",
                    message: `The runtime needs a decision: ${failure.decisions
                        .map((decision) => decision.id)
                        .join(", ")}`,
                }));
        }
        return controlled(decide(Effect.sync(() => {
            if (state._tag !== "Starting" || state.runtime.id !== runtime.id) {
                return false;
            }
            state = Lifecycle.claim(state);
            return true;
        }), (claimed) => claimed
            ? engine
                .start(runtime.id, prepared.success)
                .pipe(Effect.catch((error) => faulted(runtime.id, error)))
            : Effect.void));
    });
    /**
     * Begins the preparation a start adopts, shared with every start that arrives while
     * it runs. A request for decisions fails every start that shared it.
     */
    const prepare = Effect.fnUntraced(function* (previous, decisions) {
        const done = Deferred.makeUnsafe();
        const own = yield* Scope.fork(scope);
        const preparation = {
            decisions,
            scope: own,
            done,
            waiting: 0,
            adopted: null,
        };
        state = Lifecycle.prepare(previous, preparation);
        // A start that still waits as the host closes stops waiting.
        yield* Scope.addFinalizer(own, Deferred.interrupt(done));
        yield* preparing(own, decisions, (prepared) => {
            if (Result.isSuccess(prepared)) {
                return Deferred.succeed(done, Result.succeed(prepared.success));
            }
            const { failure } = prepared;
            return failure._tag === "@mori/core/Fault"
                ? Deferred.succeed(done, Result.fail(failure))
                : giveUp(preparation, failure);
        });
        return preparation;
    });
    /**
     * Gives up a preparation no runtime adopted, so no later start adopts it. The starts
     * that still wait for it answer `problem`. Answers whether there was one to give up.
     */
    const giveUp = (preparation, problem) => Effect.suspend(() => {
        if (preparation === null || Lifecycle.preparation(state) !== preparation) {
            return Effect.succeed(false);
        }
        state = Lifecycle.abandon(state);
        Deferred.doneUnsafe(preparation.done, Exit.fail(problem));
        return Effect.as(release(preparation.scope), true);
    });
    const cancelled = new Problems.ConflictProblem({
        detail: "A stop cancelled the runtime's preparation",
    });
    /**
     * Publishes an input `answered`, once the backend arranged its delivery, then lets the
     * reports the backend made since the delivery began follow it.
     */
    const publishAnswer = (input, requestId) => locked(Effect.gen(function* () {
        if (executions.input(input.id)?.status === "pending") {
            yield* apply(executions.answer(input, requestId ?? ""));
        }
        yield* delivered;
    }));
    /** Ends a delivery and has the reports it held applied. */
    const delivered = Effect.sync(() => {
        delivering = false;
        Queue.offerUnsafe(arrived, undefined);
    });
    /**
     * Ends the run of an input whose answer never reached the backend, as the protocol
     * requires: the run fails naming the reply, which cancels the execution that asked,
     * and the backend drops the run's work. The reply itself stays accepted.
     */
    const undelivered = (input, fault) => Effect.gen(function* () {
        yield* caughtUp;
        const run = yield* locked(Effect.gen(function* () {
            const runId = executions.runOf(input.execution_id);
            const run = runId === undefined ? undefined : executions.run(runId);
            if (run !== undefined) {
                yield* apply(executions.finish(run.id, "failed", `The answer to input ${input.id} did not reach the runtime: ${fault.message}`, now()));
            }
            return run;
        }));
        if (run !== undefined) {
            yield* engine
                .cancel(run.id)
                .pipe(Effect.catch((error) => faulted(run.runtime_id, error)));
        }
    });
    /**
     * Ends `runtimeId` `failed` once a command of its backend faulted, since the engine's
     * state is unknown after that. A replacement a restart reserved takes over as usual.
     */
    const faulted = (runtimeId, fault) => Effect.andThen(caughtUp, locked(Effect.gen(function* () {
        const live = Lifecycle.live(state);
        if (live?.runtime.id !== runtimeId) {
            return;
        }
        yield* endRuntime(live, {
            kind: "failed",
            message: `The engine's ${fault.operation} failed: ${fault.message}`,
        });
    })));
    yield* Queue.take(arrived).pipe(Effect.andThen(caughtUp), Effect.forever, Effect.forkScoped);
    // Teardown waits for the engine's calls in flight before the backend's resources go,
    // after the analysis worker has stopped and before the notebook's other fibers do.
    yield* Effect.addFinalizer(() => engine.retire);
    yield* locked(Effect.flatMap(Ref.get(document), (state) => describe(state, null)));
    if (engine.analyze) {
        const analyze = engine.analyze;
        yield* Effect.gen(function* () {
            const requestId = yield* Queue.take(analyses);
            const analyzed = yield* Ref.get(document);
            const before = superseding;
            // The engine logged an analysis that failed. The record of the last one stays, whose
            // `document_etag` tells readers that it describes an earlier document.
            const cells = yield* Effect.option(analyze(analyzed));
            if (cells._tag === "None") {
                return;
            }
            yield* locked(Effect.sync(() => {
                if (state._tag !== "Closed" &&
                    superseding === before &&
                    Ref.getUnsafe(document).etag === analyzed.etag) {
                    publishAnalysis(cells.value, requestId);
                }
            }));
        }).pipe(Effect.forever, Effect.forkScoped);
        yield* Queue.offer(analyses, null);
    }
    // Runs complete in the order they are queued here, and each is kept as long, so one
    // fiber waits for them in turn.
    yield* Effect.gen(function* () {
        const { runId, at } = yield* Queue.take(expiring);
        yield* Effect.sleep(at - elapsed());
        yield* locked(Effect.suspend(() => state._tag === "Closed" ? Effect.void : apply(executions.expire(runId))));
    }).pipe(Effect.forever, Effect.forkScoped);
    // ---- commands -------------------------------------------------------
    const accept = Effect.fnUntraced(function* ({ runtime, resources }, origin, queued, requestId) {
        const run = {
            id: Ids.run(),
            notebook_id: notebookId,
            runtime_id: runtime.id,
            origin,
            created_at: now(),
            state: { status: "queued" },
        };
        yield* hurry;
        resources.runner.pending.set(run.id, null);
        yield* apply(executions.begin(run, requestId));
        yield* Queue.offer(resources.runner.queue, {
            run: queued(run.id),
            caller: yield* Trace.caller,
        });
        return run;
    });
    /** Queues a run of cells in the document as it is. Called under the lock. */
    const acceptCells = (live, cellIds, requestId) => {
        const current = Ref.getUnsafe(document);
        return accept(live, { kind: "cells", cell_ids: cellIds }, (runId) => ({ kind: "cells", runId, document: current, cellIds }), requestId);
    };
    /**
     * Interrupts the run that the last try started, and answers the cells it did not get to.
     * They read from the cell that was typed, whose next version makes them run again.
     */
    const cut = Effect.suspend(() => {
        const run = typed === null ? undefined : executions.run(typed);
        if (run === undefined || run.state.status === "completed") {
            return Effect.succeed([]);
        }
        return controlled(decide(Effect.sync(() => {
            const left = records
                .all("execution")
                .flatMap(({ run_id: id, cell_id: cell, state: { status } }) => id === run.id && status !== "completed" && cell !== null ? [cell] : []);
            const waiting = runner()?.pending.has(run.id) === true;
            return { left, waiting };
        }), ({ waiting }) => waiting
            ? locked(apply(executions.finish(run.id, "cancelled", null, now())))
            : engine
                .cancel(run.id)
                .pipe(Effect.catch((error) => faulted(run.runtime_id, error))))).pipe(Effect.tap(() => caughtUp), Effect.map(([{ left, waiting }]) => waiting && run.origin.kind === "cells" ? run.origin.cell_ids : left));
    });
    /** The answer to a try that changed `cells`, or that found them as they are. */
    const accepted = (cells, runId) => ({ kind: "accepted", edit: response(cells), run_id: runId });
    /** Tries `code` while `own` is the last try of its cell. */
    const attempt = Effect.fnUntraced(function* (own, { base_etag: baseEtag, code }, requestId) {
        const { cellId } = own;
        let left = [];
        /** The document with the code, if the cell is still the one the client read. */
        const edited = Effect.gen(function* () {
            yield* requireReady;
            const previous = yield* Ref.get(document);
            const cell = previous.cells.get(cellId);
            const applied = cell &&
                Document.apply(previous, [
                    {
                        kind: "replace_cell",
                        // Code the cell has already takes nobody's place. It is often the client's
                        // own, when the answer to an earlier try was lost.
                        base_etag: cell.code === code ? "*" : baseEtag,
                        cell: { ...Document.cellInput(cell), code },
                    },
                ]);
            if (cell === undefined || applied?._tag !== "Applied") {
                return yield* stale(0, cell === undefined ? null : Document.cellRecord(previous, cell), `Cell ${cellId} has changed since it was read`);
            }
            return { previous, applied, same: cell.code === code };
        });
        if (engine.syntax?.describe(code).reversible !== true) {
            return yield* new Problems.InvalidRequestProblem({
                detail: `Running cell ${cellId} with this code could not be taken back, so it cannot be tried`,
            });
        }
        const first = yield* locked(edited);
        if (first.same) {
            return accepted(first.applied.cells, null);
        }
        /** Runs again what made room for a try that came to nothing. */
        const resume = Effect.suspend(() => locked(Effect.gen(function* () {
            const current = yield* Ref.get(document);
            const [cell, ...cells] = left.filter((id) => current.cells.has(id));
            if (cell !== undefined && state._tag === "Ready") {
                typed = (yield* acceptCells(state, [cell, ...cells], requestId)).id;
            }
        })));
        const rehearsed = yield* (engine.rehearse?.({
            document: first.applied.state,
            cellId,
            admit: Effect.map(cut, (cells) => {
                left = cells;
            }),
        }) ?? Effect.succeed(Backend.Rehearsed.Fits({ drop: Effect.void }))).pipe(Effect.catch((error) => Effect.fail(internal(error))), Effect.raceFirst(Effect.as(Deferred.await(own.stop), Backend.Rehearsed.Stopped())), Effect.tapCause(() => resume));
        // The backend also ends a trial by itself, for a binding that waits for it.
        const by = (yield* Deferred.isDone(own.stop))
            ? yield* Deferred.await(own.stop)
            : "other-work";
        trial = null;
        switch (rehearsed._tag) {
            case "Refused":
                yield* resume;
                return {
                    kind: "refused",
                    cell_id: rehearsed.cellId,
                    error: rehearsed.error,
                };
            case "Stopped":
                // Whoever interrupts the runtime wants the cells that made room to stay as well.
                yield* by === "interrupt" ? Effect.void : resume;
                return { kind: "stopped", by };
            case "Fits":
                return yield* locked(Effect.gen(function* () {
                    const { previous, applied } = yield* edited;
                    const live = yield* requireReady;
                    yield* publishChanged(previous, applied, requestId);
                    const run = yield* acceptCells(live, [
                        cellId,
                        ...left.filter((id) => id !== cellId && applied.state.cells.has(id)),
                    ], requestId);
                    typed = run.id;
                    return accepted(applied.cells, run.id);
                })).pipe(Effect.tapCause(() => Effect.andThen(rehearsed.drop, resume)));
        }
    });
    /** Stops every try, since someone wants nothing to run. */
    const haltTries = Effect.sync(() => {
        for (const each of tries.values()) {
            Deferred.doneUnsafe(each.stop, Exit.succeed("interrupt"));
        }
    });
    const reads = Reads.make({
        engine,
        executions,
        live: () => Lifecycle.live(state) !== null,
        settled: (check) => Effect.andThen(caughtUp, locked(Effect.andThen(require, check))),
    });
    const use = (key, f) => engine
        .use(key, f)
        ?.pipe(Effect.catchIf(Engine.isFault, (fault) => Effect.fail(internal(fault)))) ??
        Effect.fail(new Problems.UnsupportedOperationProblem({
            detail: `This engine offers no ${key.key}`,
        }));
    const handle = {
        lock,
        records,
        serves: engine.serves,
        services: engine.services,
        ...reads,
        use,
        id: notebookId,
        document: Ref.get(document),
        runtime: Effect.sync(() => Lifecycle.runtime(state)),
        analysis: Effect.sync(() => records.get("analysis", notebookId) ?? null),
        bindings: Effect.sync(() => records.all("mori.binding")),
        run: (runId) => Effect.sync(() => executions.run(runId)),
        edit: (changes, requestId) => locked(Effect.gen(function* () {
            yield* require;
            const previous = yield* Ref.get(document);
            const result = Document.apply(previous, changes);
            if (result._tag === "Stale") {
                return yield* stale(result.index, result.cell, `Change ${result.index} names a state the document no longer has`);
            }
            if (result._tag === "Invalid") {
                return yield* new Problems.InvalidRequestProblem({
                    detail: result.message,
                });
            }
            yield* publishChanged(previous, result, requestId);
            return response(result.cells);
        })),
        configure: (baseEtag, change, requestId) => locked(Effect.gen(function* () {
            yield* require;
            const refused = AppConfig.check(change);
            if (refused !== null) {
                return yield* refused;
            }
            const previous = yield* Ref.get(document);
            if (baseEtag !== "*" && baseEtag !== previous.appConfigEtag) {
                return yield* stale(0, null, "The app config has changed since it was read");
            }
            const applied = Document.replace(previous, {
                cells: [...previous.cells.values()].map(Document.cellInput),
                appConfig: AppConfig.apply(previous.appConfig, change),
            });
            yield* publishChanged(previous, applied, requestId);
            return response({});
        })),
        save: ({ ifMatch, decisions = {}, requestId }) => Effect.gen(function* () {
            const saving = yield* locked(Effect.gen(function* () {
                yield* require;
                const current = yield* Ref.get(document);
                if (ifMatch !== undefined && !ifMatch.includes(current.etag)) {
                    return yield* stale(0, null, "The document has changed since it was read");
                }
                return current;
            }));
            const saved = engine.save
                ? yield* engine
                    .save(saving, decisions)
                    .pipe(Effect.catchTag("@mori/core/Fault", (fault) => Effect.fail(internal(fault))))
                : undefined;
            return yield* locked(Effect.gen(function* () {
                yield* require;
                const current = yield* Ref.get(document);
                if (saved?.kind === "reloaded") {
                    // The client chose the store's content over the revision it knew, so an
                    // edit made meanwhile is never dropped with it. The store keeps its
                    // baseline, and the next save asks again.
                    if (current.etag !== saving.etag) {
                        return yield* stale(0, null, "The document changed while the save reloaded it");
                    }
                    yield* saved.adopted;
                }
                const adopt = (state) => Document.replace(state, {
                    cells: saved?.cells ?? [...state.cells.values()].map(Document.cellInput),
                    appConfig: saved?.appConfig,
                    saved: true,
                });
                if (saved && current.etag === saving.etag) {
                    const applied = adopt(current);
                    yield* publishChanged(current, applied, requestId);
                    return response(applied.cells);
                }
                // The document may have changed while the store wrote it. The store holds
                // what the save wrote, so that revision's etag is the saved one, and the
                // newer edits stay in the document.
                const stored = saved ? adopt(saving).state.etag : saving.etag;
                yield* Ref.set(document, Document.markSaved(current, stored));
                refresh(requestId);
                return response({});
            }));
        }).pipe(saves.withPermits(1)),
        start: (requestId, decisions) => {
            /** Publishes the runtime that adopts `preparation` and starts it, unless another start did. */
            const adopt = Effect.fnUntraced(function* (preparation) {
                const ready = yield* Deferred.await(preparation.done);
                const [began] = yield* controlled(decide(Effect.gen(function* () {
                    yield* require;
                    // A start that shared the preparation answers with the runtime that
                    // adopted it, or with the one that is live since a stop cancelled it.
                    const live = Lifecycle.live(state);
                    const found = preparation.adopted ?? live?.runtime;
                    if (found !== undefined) {
                        return { runtime: found, started: false };
                    }
                    if (state._tag !== "Preparing" || state.preparation !== preparation) {
                        return yield* state._tag === "Deleting" ? deleting : cancelled;
                    }
                    const next = yield* reserveRuntime(preparation.scope);
                    preparation.adopted = next.runtime;
                    yield* advance(Lifecycle.adopt(state, next, preparation.decisions, requestId));
                    return { runtime: next.runtime, started: true };
                }), ({ runtime: next, started }) => !started
                    ? Effect.void
                    : Result.isSuccess(ready)
                        ? engine
                            .start(next.id, ready.success)
                            .pipe(Effect.catch((error) => faulted(next.id, error)))
                        : faulted(next.id, ready.failure)));
                return began;
            });
            return decide(Effect.gen(function* () {
                switch (state._tag) {
                    case "Closed":
                        return yield* gone;
                    case "Deleting":
                        return yield* deleting;
                    case "None":
                    case "Ended":
                    case "Preparing": {
                        yield* markUsed;
                        const preparation = state._tag === "Preparing"
                            ? state.preparation
                            : yield* prepare(state, decisions);
                        preparation.waiting += 1;
                        return { _tag: "Prepares", preparation };
                    }
                    default:
                        yield* markUsed;
                        return { _tag: "Live", runtime: state.runtime };
                }
            }), (admitted, restore) => {
                if (admitted._tag === "Live") {
                    return Effect.succeed({ runtime: admitted.runtime, started: false });
                }
                const { preparation } = admitted;
                return restore(adopt(preparation)).pipe(Effect.ensuring(Effect.suspend(() => {
                    preparation.waiting -= 1;
                    return preparation.waiting === 0
                        ? giveUp(preparation, cancelled)
                        : Effect.void;
                })));
            }).pipe(Effect.map(([, answer]) => answer));
        },
        stop: (requestId) => Effect.andThen(haltTries, controlled(decide(Effect.gen(function* () {
            // A runtime still preparing is not public yet, so the stop cancels the
            // preparation and answers that there is no runtime.
            if (yield* giveUp(Lifecycle.preparation(state), cancelled)) {
                return yield* new Problems.NoRuntimeProblem({
                    detail: `Document ${notebookId} has no runtime. The stop cancelled the one being prepared.`,
                });
            }
            const live = yield* requireLive;
            // The backend does not know a replacement that still prepares.
            if (live._tag === "Starting" && live.owed) {
                const { runtime: answer } = yield* advance(Lifecycle.withdraw(live, requestId, now()));
                return { answer, stopping: false };
            }
            const stopping = live._tag === "Starting" || live._tag === "Ready";
            const { runtime: answer } = yield* advance(Lifecycle.stop(live, requestId));
            if (!stopping) {
                return { answer, stopping };
            }
            yield* apply(executions.cancelInputs(undefined, requestId));
            yield* cancelPending(live);
            return { answer, stopping };
        }), (stopped) => stopped.stopping
            ? engine
                .stop(stopped.answer.id)
                .pipe(Effect.catch((error) => faulted(stopped.answer.id, error)))
            : Effect.void).pipe(Effect.flatMap(([stopped]) => stopped.stopping
            ? answered(stopped.answer)
            : Effect.succeed(stopped.answer))))),
        restart: (requestId) => Effect.andThen(haltTries, controlled(decide(Effect.gen(function* () {
            const live = yield* requireLive;
            if (live._tag !== "Ready") {
                return yield* new Problems.ConflictProblem({
                    detail: `The runtime is ${live.runtime.state.status}; only a ready one restarts`,
                });
            }
            const next = yield* reserveRuntime(yield* Scope.fork(scope));
            yield* advance(Lifecycle.restart(live, next, requestId));
            yield* apply(executions.cancelInputs(undefined, requestId));
            yield* cancelPending(live);
            return { stopping: live.runtime.id, next: next.runtime };
        }), 
        // The replacement takes over once the old runtime has ended, and the answer
        // is the replacement as the restart reserved it, `starting`.
        ({ stopping }) => engine
            .stop(stopping)
            .pipe(Effect.catch((error) => faulted(stopping, error))))).pipe(Effect.map(([{ next }]) => next))),
        tryCell: (cellId, typing, requestId) => Effect.suspend(() => {
            const own = { cellId, stop: Deferred.makeUnsafe() };
            const before = tries.get(cellId);
            tries.set(cellId, own);
            if (before !== undefined) {
                Deferred.doneUnsafe(before.stop, Exit.succeed("newer-try"));
            }
            return Effect.andThen(trial?.cellId === cellId ? Effect.void : hurry, trying.withPermits(1)(Effect.suspend(() => {
                if (tries.get(cellId) !== own) {
                    return Effect.map(Deferred.await(own.stop), (by) => ({
                        kind: "stopped",
                        by,
                    }));
                }
                trial = own;
                return attempt(own, typing, requestId).pipe(Effect.ensuring(Effect.sync(() => {
                    trial = null;
                })));
            }))).pipe(Effect.ensuring(Effect.sync(() => {
                if (tries.get(cellId) === own) {
                    tries.delete(cellId);
                }
            })));
        }),
        rehearse: (cell, admit) => Effect.gen(function* () {
            const proposed = yield* locked(Effect.gen(function* () {
                yield* requireReady;
                const current = yield* Ref.get(document);
                const applied = Document.apply(current, [
                    current.cells.has(cell.id)
                        ? { kind: "replace_cell", base_etag: "*", cell }
                        : { kind: "create_cell", cell },
                ]);
                return applied._tag === "Applied"
                    ? applied.state
                    : yield* new Problems.InvalidRequestProblem({
                        detail: `Cell ${cell.id} does not fit into the document`,
                    });
            }));
            return yield* (engine.rehearse?.({ document: proposed, cellId: cell.id, admit }) ??
                Effect.as(admit, Backend.Rehearsed.Fits({ drop: Effect.void }))).pipe(Effect.catch((error) => Effect.fail(internal(error))));
        }),
        solve: (asked) => Effect.suspend(() => {
            question = asked;
            if (searching !== null) {
                Deferred.doneUnsafe(searching, Exit.void);
            }
            return solving.withPermits(1)(Effect.gen(function* () {
                const solve = engine.solve;
                if (solve === undefined) {
                    return yield* new Problems.UnsupportedOperationProblem({
                        detail: "This document's engine does not look for inputs",
                    });
                }
                // The commit of the last answer has started a run, which this one builds on.
                yield* Effect.forEach([...(runner()?.pending.keys() ?? [])], awaitRun);
                yield* caughtUp;
                if (question !== asked) {
                    return { kind: "stopped" };
                }
                yield* requireReady;
                const current = yield* Ref.get(document);
                const cell = current.cells.get(asked.cell_id);
                if (cell?.etag !== asked.etag) {
                    return yield* stale(0, cell === undefined ? null : Document.cellRecord(current, cell), `Cell ${asked.cell_id} has changed since it was read`);
                }
                const stop = Deferred.makeUnsafe();
                searching = stop;
                return yield* solve({
                    document: current,
                    cellId: asked.cell_id,
                    place: asked.place ?? null,
                    target: asked.target,
                    within: asked.within ?? null,
                    patience: asked.time_ms ?? 250,
                    input: asked.input ?? null,
                }).pipe(Effect.catch((error) => Effect.fail(internal(error))), Effect.raceFirst(Effect.as(Deferred.await(stop), { kind: "stopped" })), Effect.ensuring(Effect.sync(() => {
                    searching = null;
                })));
            }));
        }),
        runCells: (cells, requestId) => locked(Effect.gen(function* () {
            const live = yield* requireReady;
            const current = yield* Ref.get(document);
            const cellIds = [];
            for (const [index, requested] of cells.entries()) {
                const cell = current.cells.get(requested.id);
                if (cell === undefined) {
                    return yield* stale(index, null, `Cell ${requested.id} is not in the document`);
                }
                if (requested.etag !== undefined && requested.etag !== cell.etag) {
                    return yield* stale(index, Document.cellRecord(current, cell), `Cell ${requested.id} has changed since it was read`);
                }
                cellIds.push(cell.id);
            }
            const [first, ...rest] = cellIds;
            if (first === undefined) {
                return yield* new Problems.InvalidRequestProblem({
                    detail: "A run names at least one cell",
                });
            }
            return yield* acceptCells(live, [first, ...rest], requestId);
        })),
        execute: (code, requestId) => locked(Effect.gen(function* () {
            if (!engine.execute) {
                return yield* new Problems.UnsupportedOperationProblem({
                    detail: "This document's engine has no scratch execution",
                });
            }
            const live = yield* requireReady;
            return yield* accept(live, { kind: "code", code }, (runId) => ({ kind: "code", runId, code }), requestId);
        })),
        interrupt: (requestId) => Effect.andThen(haltTries, controlled(decide(Effect.gen(function* () {
            const live = yield* requireReady;
            yield* apply(executions.cancelInputs(undefined, requestId));
            yield* cancelPending(live);
            return live.runtime;
        }), 
        // Runs accepted meanwhile wait for the control the interrupt holds, so it
        // reaches only work handed over before it.
        (live) => engine.interrupt.pipe(Effect.catch((error) => faulted(live.id, error)))).pipe(Effect.flatMap(([live]) => answered(live))))),
        cancel: (runId, requestId) => controlled(decide(Effect.gen(function* () {
            yield* require;
            const run = executions.run(runId);
            if (run === undefined) {
                return yield* new Problems.NotFoundProblem({
                    detail: `Document ${notebookId} has no run ${runId}`,
                });
            }
            if (run.state.status === "completed") {
                return yield* new Problems.ConflictProblem({
                    detail: `Run ${runId} has already ended`,
                });
            }
            answering.set(runId, run);
            yield* apply(executions.cancelInputs(runId, requestId));
            if (runner()?.pending.has(runId)) {
                yield* apply(executions.finish(runId, "cancelled", null, now()));
                return { run: answering.get(runId) ?? run, held: false };
            }
            return { run, held: true };
        }), (found) => found.held
            ? engine
                .cancel(found.run.id)
                .pipe(Effect.catch((error) => faulted(found.run.runtime_id, error)))
            : Effect.void).pipe(
        // The answer is the run as the stream last published it once the backend's
        // reports are applied, so a run the backend started answers with its start
        // even if the notebook released it meanwhile, and a run answered queued never
        // starts.
        Effect.flatMap(([found]) => found.held
            ? Effect.andThen(caughtUp, locked(Effect.sync(() => answering.get(runId) ?? found.run)))
            : Effect.succeed(found.run)), Effect.ensuring(Effect.sync(() => answering.delete(runId))))),
        commitBinding: (id, commit, requestId) => controlled(Effect.andThen(caughtUp, decide(Effect.gen(function* () {
            const { runtime } = yield* requireReady;
            return yield* RuntimeBindings.prepare(runtime.id, records.get("mori.binding", id), id, commit);
        }), (before) => Effect.gen(function* () {
            if (RuntimeBindings.sameValue(before.value, commit.value)) {
                return before;
            }
            const write = engine.commitBinding;
            if (!write) {
                return yield* new Problems.UnsupportedOperationProblem({
                    detail: "The engine does not accept binding commits",
                });
            }
            const value = structuredClone(commit.value);
            yield* write(id, structuredClone(value), requestId).pipe(Effect.catchTag("@mori/core/Fault", (fault) => faulted(before.runtime_id, fault).pipe(Effect.andThen(Effect.fail(internal(fault))))));
            yield* caughtUp;
            return yield* locked(Effect.gen(function* () {
                yield* requireReady;
                const current = records.get("mori.binding", id);
                if (current !== before) {
                    return yield* new Bindings.StaleBindingProblem({
                        binding: current ?? null,
                    });
                }
                const next = { ...before, revision: before.revision + 1, value };
                records.put("mori.binding", next, requestId);
                return next;
            }));
        })))).pipe(Effect.map(([, binding]) => binding)),
        replyInput: (inputId, value, requestId) => controlled(decide(Effect.gen(function* () {
            yield* require;
            const input = executions.input(inputId);
            const deliver = engine.replyInput;
            if (input === undefined || deliver === undefined) {
                return yield* new Problems.NotFoundProblem({
                    detail: `No input ${inputId}`,
                });
            }
            if (input.status !== "pending") {
                return yield* new Problems.ConflictProblem({
                    detail: `Input ${inputId} is ${input.status}`,
                });
            }
            return { input, deliver };
        }), 
        // The backend arranges delivery first and the input is answered once it
        // has, so the reply is accepted. A delivery whose outcome is unknown is
        // accepted too, and ends the input's run. The backend's reports wait until
        // the delivery ends, so `answered` comes before what the answer led to.
        ({ input, deliver }) => Effect.suspend(() => {
            delivering = true;
            return deliver(input.id, value);
        }).pipe(Effect.matchEffect({
            onSuccess: () => Effect.as(publishAnswer(input, requestId), null),
            onFailure: (error) => error._tag === "@mori/core/Fault"
                ? publishAnswer(input, requestId).pipe(Effect.andThen(undelivered(input, error)), Effect.as(null))
                : Effect.as(delivered, error),
        }), Effect.ensuring(Effect.suspend(() => (delivering ? delivered : Effect.void)))))).pipe(Effect.flatMap(([{ input }, refused]) => refused === null
            ? Effect.succeed({ ...input, status: "answered" })
            : Effect.fail(refused))),
        emit: (custom, requestId) => locked(Effect.gen(function* () {
            yield* require;
            records.emit(custom, requestId);
        })),
        awaitRun,
        awaitRuntime: (runtimeId) => awaitState((current) => Lifecycle.settled(current, runtimeId)),
        awaitEnded: (runtimeId) => awaitState((current) => Lifecycle.ended(current, runtimeId)),
        attach: (input) => Effect.acquireRelease(locked(Effect.sync(() => {
            const attachment = {
                id: Ids.attachment(),
                notebook_id: notebookId,
                identity: input.identity ?? null,
                kind: input.kind ?? "client",
                name: input.name ? input.name : null,
                created_at: now(),
            };
            // A stream that opens as the notebook goes attaches to nothing.
            if (state._tag !== "Closed") {
                records.put("attachment", attachment);
            }
            return attachment.id;
        })), (id) => locked(Effect.sync(() => {
            records.remove("attachment", id);
        }))).pipe(Effect.andThen(markUsed)),
        markUsed,
        doubtSaved: () => Effect.gen(function* () {
            const current = yield* Ref.get(document);
            if (state._tag === "Closed" || current.savedEtag === null) {
                return;
            }
            yield* Ref.set(document, Document.markSaved(current, null));
            refresh(null);
        }),
        reserveDeletion: () => Effect.gen(function* () {
            yield* require;
            if (state._tag === "Deleting") {
                return yield* new Problems.ConflictProblem({
                    detail: "The document is being deleted",
                });
            }
            if (state._tag !== "None" &&
                state._tag !== "Ended" &&
                state._tag !== "Preparing") {
                return yield* new Problems.ConflictProblem({
                    detail: "The document has a runtime",
                });
            }
            state = { _tag: "Deleting", from: state };
        }),
        releaseDeletion: () => {
            if (state._tag === "Deleting") {
                state = state.from;
            }
        },
        dispose: (requestId) => Effect.gen(function* () {
            if (state._tag === "Closed") {
                return;
            }
            const preparation = Lifecycle.preparation(state);
            yield* apply(executions.interrupt(null, now()));
            yield* apply(executions.clear(requestId));
            for (const { id } of records.all("attachment")) {
                records.remove("attachment", id);
            }
            yield* advance(Lifecycle.close(state, requestId));
            if (preparation !== null) {
                Deferred.doneUnsafe(preparation.done, Exit.fail(gone));
            }
            for (const id of runWaiters.keys()) {
                settleRun(id, undefined);
            }
        }),
    };
    return handle;
});
