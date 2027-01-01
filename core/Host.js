import { Cause, Context, Effect, Exit, Fiber, FiberMap, Layer, Option, Queue, Schedule, Schema, Scope, Semaphore, Stream, } from "effect";
import { objectDefinitions } from "../protocol/Contract.js";
import * as Backend from "./Backend.js";
import * as Document from "./Document.js";
import * as Idempotency from "./Idempotency.js";
import * as Ids from "./Ids.js";
import * as Guides from "./internal/guides.js";
import * as Notebook from "./Notebook.js";
import { Problems } from "./Protocol.js";
import * as Protocol from "./Protocol.js";
import * as Records from "./Records.js";
import * as Trace from "./Trace.js";
/**
 * Every operation the core serves, in the order hosts list them.
 *
 * A notebook lists those its engine can serve, so a host leaves one out only when none
 * of its notebooks should offer it.
 */
export const operations = [
    "notebook.create",
    "notebook.delete",
    "notebook.update",
    "notebook.open",
    "notebook.edit",
    "notebook.emit",
    "notebook.save",
    "runtime.start",
    "runtime.stop",
    "runtime.restart",
    "runtime.run",
    "runtime.execute",
    "runtime.interrupt",
    "runtime.cancel",
    "input.reply",
    "mori.output.read",
    "mori.relation.query",
    "mori.relation.export",
    "mori.notebook.configure",
    "mori.binding.commit",
    "mori.cell.try",
    "mori.result.solve",
    "mori.value.read",
];
/**
 * The operations of a host whose backends have the commands in `has`. Its notebooks then
 * list the same ones.
 *
 * It leaves out `notebook.open`, which shows a notebook in the host's own interface, for
 * a host without one.
 */
export const operationsOf = (has) => {
    const served = Backend.serves(has);
    return operations.filter((operation) => operation !== "notebook.open" && served[operation] !== false);
};
/** The host service. */
export class Service extends Context.Service()("@mori/core/Host") {
}
/**
 * When a store is asked again for a deletion it keeps refusing: twice as long after each
 * refusal, up to a minute, for about a quarter of an hour in all.
 */
const deletionRetries = Schedule.min([
    Schedule.exponential("200 millis"),
    Schedule.spaced("1 minute"),
]).pipe(Schedule.upTo({ times: 22 }));
const logRefusal = (cause) => Effect.logWarning("mori.store.delete_refused", cause);
/**
 * Whether a store refused a deletion because it holds something the notebook never showed.
 * It would find the same again, so nobody asks it twice.
 */
const keeps = (cause) => Option.exists(Cause.findErrorOption(cause), Schema.is(Problems.ConflictProblem));
/** Whether a runtime is there and nothing has ended or stopped it. */
const running = (runtime) => runtime !== null &&
    runtime.state.status !== "ended" &&
    runtime.state.status !== "stopping";
/** The kinds of a notebook's records that the catalog stream carries too. */
const catalogKinds = new Set(objectDefinitions
    .filter(({ streams }) => streams.some((stream) => stream === "catalog"))
    .map(({ kind }) => kind));
const kindNames = new Set(Protocol.events.ObjectKind.literals);
const notFound = (id) => new Problems.NotFoundProblem({ detail: `No document ${id}` });
/** `handler`, called inside its effect, so one that throws fails that effect instead. */
const suspended = (handler) => handler === undefined
    ? undefined
    : (...args) => Effect.suspend(() => handler(...args));
/**
 * A project's store handlers, each called inside its effect. A store that throws
 * while it builds an effect then fails as one whose effect died, so a reservation the
 * host made around the call is released the same way.
 */
const guarded = (options) => ({
    ...options,
    create: suspended(options.create),
    delete: suspended(options.delete),
    update: suspended(options.update),
    open: suspended(options.open),
});
/**
 * Runs `effect` under a notebook's lock. Waiting for the lock can be interrupted, but a
 * section that holds it runs to its end, so the stream never shows half a change.
 */
const locked = ({ lock }, effect) => lock.withPermits(1)(Effect.uninterruptible(effect));
/**
 * Runs `effect` under a notebook's lock from inside an uninterruptible region, whose
 * `restore` lets the wait for the lock be interrupted. What follows in the region,
 * such as installing the release of a reservation `effect` made, runs with no
 * interruption point between.
 */
const holding = ({ lock }, restore, effect) => Effect.scoped(Effect.andThen(restore(lock.takeScoped(1)), effect));
/** Builds a host whose notebooks live in the current scope. */
export const make = Effect.fnUntraced(function* (options = {}) {
    /** Holds everything the host runs. It closes after the host said that it stops. */
    const scope = yield* Effect.flatMap(Scope.Scope, Scope.fork);
    let stopping = false;
    const stream = {
        history: options.history,
        backlog: options.backlog,
    };
    const catalog = yield* Records.make(stream);
    const offered = options.operations ?? operations;
    const features = options.features ?? [];
    // Routes that address no notebook, such as `notebook.create`, belong to projects.
    const projectOperations = new Set([Protocol.Api, ...features.map((feature) => feature.api)]
        .flatMap(Protocol.routes)
        .flatMap((route) => route.path.includes("/:notebook_id") ? [] : [route.operation]));
    /** Follows the `AGENTS.md` of each project that has a root. */
    const guides = yield* FiberMap.make();
    const projects = new Map();
    catalog.put("host", { operations: [...offered] });
    for (const guide of options.guides ?? []) {
        catalog.put("mori.guide", guide);
    }
    const notebooks = new Map();
    /** Ids claimed by registrations whose notebooks are still being built. */
    const reserved = new Set();
    const recordOf = (id) => notebooks.get(id)?.handle.records.get("notebook", id);
    const receipts = yield* Idempotency.make({
        operations: () => offered,
        permits: (id) => recordOf(id)?.operations,
        window: options.window,
    }).pipe(Scope.provide(scope));
    yield* Effect.addFinalizer(() => Effect.sync(() => {
        stopping = true;
        catalog.end();
        for (const { handle } of notebooks.values()) {
            handle.records.end();
        }
    }));
    /**
     * Tells the catalog which engines the cells of a composite document belong to, for a
     * launcher that opens no notebook stream.
     */
    const publishEngines = ({ engine, notebook_id: id, document_etag, cells }, requestId) => {
        if (engine === null) {
            const engines = new Set(Object.values(cells).flatMap((cell) => cell.engine ?? []));
            catalog.put("mori.composite", { id, document_etag, engines: [...engines] }, requestId);
        }
    };
    /** Writes what the catalog stream carries of a notebook's change. */
    const mirror = (written) => {
        const { change, requestId } = written;
        const syntax = Records.recordOf("mori.syntax", written);
        if (syntax !== undefined) {
            publishEngines(syntax, requestId);
        }
        if (change._tag === "Removed" && change.kind === "notebook") {
            catalog.remove("mori.composite", change.id, requestId);
        }
        if (!catalogKinds.has(change.kind)) {
            return;
        }
        if (change._tag === "Put") {
            catalog.put(change.kind, change.record, requestId);
        }
        else if (change._tag === "Removed") {
            catalog.remove(change.kind, change.id, requestId);
        }
    };
    /** Publishes the text of the `AGENTS.md` at a project's root as the project's guide. */
    const publishGuide = (listed) => (text) => Effect.sync(() => {
        const id = `project:${listed.id}`;
        if (text === null) {
            return catalog.remove("mori.guide", id);
        }
        const guide = {
            id,
            layer: "project",
            project_id: listed.id,
            source: "AGENTS.md",
            title: `Project ${listed.name}`,
            body: text,
        };
        if (JSON.stringify(catalog.get("mori.guide", id)) !== JSON.stringify(guide)) {
            catalog.put("mori.guide", guide);
        }
    });
    const entry = Effect.fnUntraced(function* (id) {
        const found = notebooks.get(id);
        if (!found) {
            return yield* notFound(id);
        }
        return found;
    });
    /** The catalog record of a notebook. */
    const listing = (id) => Effect.suspend(() => {
        const record = recordOf(id);
        return record ? Effect.succeed(record) : Effect.fail(notFound(id));
    });
    const project = Effect.fnUntraced(function* (id) {
        const listed = catalog.get("project", id);
        const projectOptions = projects.get(id);
        if (!listed || !projectOptions) {
            return yield* new Problems.NotFoundProblem({ detail: `No project ${id}` });
        }
        return { project: listed, options: projectOptions };
    });
    const register = Effect.fnUntraced(function* (registration, requestId) {
        yield* project(registration.projectId);
        const id = registration.id ?? Ids.notebook();
        const requested = registration.operations ??
            offered.filter((operation) => !projectOperations.has(operation));
        // The id is claimed before the backend is built, so a concurrent registration of
        // the same id is refused instead of building a second backend. The claim and the
        // release of it are one step that no interruption splits, and once the notebook is
        // built nothing interrupts it before it enters the catalog, so its backend is
        // either listed or released.
        return yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
            if (notebooks.has(id) || reserved.has(id)) {
                return yield* new Problems.ConflictProblem({
                    detail: `Document ${id} is already in the catalog`,
                });
            }
            reserved.add(id);
            return yield* Effect.gen(function* () {
                const notebookScope = yield* Scope.fork(scope);
                const handle = yield* restore(Notebook.make({
                    document: Document.make({
                        notebookId: id,
                        cells: registration.cells,
                        appConfig: registration.appConfig,
                        saved: registration.saved,
                        fingerprint: registration.fingerprint,
                    }),
                    backend: registration.backend,
                    stream,
                    retention: options.retention,
                    previewOutputs: offered.includes("mori.output.read") &&
                        requested.includes("mori.output.read"),
                    exportRelations: offered.includes("mori.relation.export") &&
                        requested.includes("mori.relation.export"),
                }).pipe(Scope.provide(notebookScope), 
                // The notebook outlives the request that created it.
                Trace.under(Trace.nobody, { notebook_id: id }))).pipe(Effect.onError(() => Scope.close(notebookScope, Exit.void)));
                // An operation the engine cannot serve leaves the record, as does one the
                // host does not offer among those that depend on the engine.
                const served = new Map([
                    ...Object.entries(handle.serves),
                    ...features.flatMap((feature) => Object.entries(feature.operations).map(([operation, serves]) => [operation, serves(handle.services)])),
                ]);
                const listed = requested.filter((operation) => (served.get(operation) ?? true) &&
                    (!served.has(operation) || offered.includes(operation)));
                const record = {
                    id,
                    project_id: registration.projectId,
                    path: registration.path ?? null,
                    name: registration.name,
                    // A try that fits edits the document and runs the cell, so only a client that
                    // may do both may try.
                    operations: listed.filter((operation) => operation !== "mori.cell.try" ||
                        (listed.includes("notebook.edit") && listed.includes("runtime.run"))),
                    modified_at: registration.modifiedAt ?? null,
                };
                // The catalog lists the notebook before what the notebook already holds, such
                // as its engines' status, and from then on every change as it is made.
                yield* locked(handle, Effect.gen(function* () {
                    handle.records.put("notebook", record, requestId);
                    handle.records.current().forEach(mirror);
                    yield* handle.records
                        .follow(mirror)
                        .pipe(Scope.provide(notebookScope), Trace.under(Trace.nobody, { notebook_id: id }));
                    notebooks.set(id, {
                        handle,
                        updates: yield* Semaphore.make(1),
                        scope: notebookScope,
                        structure: registration.structure ?? "open",
                    });
                }));
                return handle;
            }).pipe(Effect.ensuring(Effect.sync(() => reserved.delete(id))));
        }));
    });
    /**
     * Asks the store again for a deletion it answered with `refused`, on
     * {@link deletionRetries}, until it takes it or the host closes.
     *
     * Every attempt names the notebook that left, and the store alone knows which file that
     * notebook held, so an attempt never decides by path what to delete.
     */
    const retryDeletion = (record, refused, remove) => {
        if (keeps(refused)) {
            return Effect.logWarning("mori.store.delete_kept", refused).pipe(Trace.under(Trace.nobody, { notebook_id: record.id }));
        }
        // A store that throws or dies is asked again like one that refuses.
        const attempt = remove(record).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.andThen(logRefusal(cause), Effect.fail(cause))));
        return logRefusal(refused).pipe(Effect.andThen(Effect.sleep("100 millis")), Effect.andThen(Effect.retry(attempt, {
            schedule: deletionRetries,
            while: (cause) => !keeps(cause),
        })), Effect.catch((error) => keeps(error)
            ? Effect.logWarning("mori.store.delete_kept", error)
            : Effect.logError("mori.store.delete_abandoned", error)), Trace.under(Trace.nobody, { notebook_id: record.id }));
    };
    /** Has the store delete what it holds for `record`, and asks it again when it refuses. */
    const discard = (record) => {
        const remove = projects.get(record.project_id)?.delete;
        return remove === undefined
            ? Effect.void
            : remove(record).pipe(Effect.catchCause((refused) => Effect.asVoid(retryDeletion(record, refused, remove).pipe(Effect.forkIn(scope)))));
    };
    /**
     * Removes `listed`, the entry the caller found under `id` before any store work, and
     * only that entry: a notebook registered under the id meanwhile is another one and
     * stays. With `store`, the store first deletes what the notebook holds, and a deletion
     * it refuses stays owed. Once begun, a removal runs to its end.
     */
    const removeEntry = (listed, id, requestId, store) => Effect.uninterruptible(Effect.gen(function* () {
        const record = listed?.handle.records.get("notebook", id);
        if (listed === undefined || record === undefined) {
            return;
        }
        const { handle } = listed;
        const remove = projects.get(record.project_id)?.delete;
        // The store deletes what holds the notebook while the catalog still lists it, as for
        // `notebook.delete`, and the notebook leaves the catalog whether or not it could.
        const deleted = store && remove !== undefined
            ? yield* Effect.exit(remove(record))
            : Exit.void;
        const removed = yield* locked(handle, Effect.gen(function* () {
            // Another removal may have taken it while the store worked, and a notebook
            // registered under the id since is another one.
            if (notebooks.get(id) !== listed) {
                return false;
            }
            yield* handle.dispose(requestId);
            notebooks.delete(id);
            handle.records.remove("notebook", id, requestId);
            handle.records.end();
            return true;
        }));
        if (removed) {
            yield* Scope.close(listed.scope, Exit.void);
        }
        if (Exit.isFailure(deleted) && remove !== undefined) {
            yield* retryDeletion(record, deleted.cause, remove).pipe(Effect.forkIn(scope));
        }
    }));
    const events = Effect.fnUntraced(function* (request) {
        if (request.cursor === "") {
            return yield* new Problems.InvalidRequestProblem({
                detail: "Last-Event-ID is empty",
            });
        }
        if (request.runId === "") {
            return yield* new Problems.InvalidRequestProblem({ detail: "run_id is empty" });
        }
        let kinds;
        if (request.kinds) {
            kinds = new Set(request.kinds.split(",").filter((kind) => kind !== ""));
            const unknown = [...kinds].filter((kind) => !kindNames.has(kind));
            if (unknown.length > 0) {
                return yield* new Problems.InvalidRequestProblem({
                    detail: `kinds has no kind named ${unknown.sort().join(", ")}`,
                });
            }
        }
        const notebookId = request.notebookId;
        if (notebookId === undefined) {
            return Stream.unwrap(catalog.open({ cursor: request.cursor, kinds }).pipe(Trace.span("Host.events")));
        }
        const { handle } = yield* entry(notebookId);
        // The attachment appears in the stream's own snapshot and is removed when the
        // stream closes, whose scope it lives in. It takes the lock itself, so it comes first.
        return Stream.unwrap(Effect.andThen(handle.attach(request.attachment ?? {}), locked(handle, handle.records.open({ cursor: request.cursor, kinds, runId: request.runId }))).pipe(Trace.span("Host.events", { notebook_id: notebookId, run_id: request.runId })));
    });
    const capabilities = {
        operations: () => offered,
        permits: (id) => recordOf(id)?.operations,
    };
    const mutate = (operation, notebookId, key, payload, work, hooks) => (key === null
        ? Effect.andThen(Idempotency.check(capabilities, { operation, notebookId }), Effect.suspend(() => (stopping ? Effect.interrupt : work)))
        : receipts.execute({ operation, notebookId, key, payload }, work, {
            // Nothing of a notebook that left the catalog stands.
            stands: () => Effect.sync(() => notebookId === null || recordOf(notebookId) !== undefined),
            ...hooks,
        })).pipe(Trace.span(operation, { notebook_id: notebookId, request_id: key }));
    const withNotebook = (id, f) => Effect.flatMap(entry(id), (found) => f(found.handle));
    // A notebook that left while a hook waited has nothing left to settle.
    const lifecycle = (id) => ({
        settled: (runtime) => Effect.flatMap(entry(id), (found) => found.handle.awaitRuntime(runtime.id)).pipe(Effect.ignore),
    });
    /** A stop settles once its runtime has ended or left the notebook. */
    const stopped = (id) => ({
        settled: (runtime) => Effect.flatMap(entry(id), (found) => found.handle.awaitEnded(runtime.id)).pipe(Effect.ignore),
    });
    /**
     * Tells a retry whether `holds` still accepts the notebook. In one that left the
     * catalog, nothing stands.
     */
    const standing = (id, holds) => ({
        stands: (reply) => withNotebook(id, (handle) => Effect.zipWith(handle.document, handle.runtime, (document, runtime) => holds(reply, document, runtime))).pipe(Effect.orElseSucceed(() => false)),
    });
    const runHooks = (id) => {
        let latest;
        return {
            settled: (run) => Effect.flatMap(entry(id), (found) => found.handle.awaitRun(run.id)).pipe(Effect.tap((completed) => Effect.sync(() => {
                latest = completed;
            })), Effect.ignore),
            current: (run) => Effect.map(Effect.flatMap(entry(id), (found) => found.handle.run(run.id)), (current) => current ?? latest ?? run).pipe(Effect.orElseSucceed(() => latest ?? run)),
        };
    };
    const host = {
        stopping: () => stopping,
        operations: offered,
        features,
        addProject: (added, projectOptions) => Effect.gen(function* () {
            projects.set(added.id, guarded(projectOptions));
            if (JSON.stringify(catalog.get("project", added.id)) !== JSON.stringify(added)) {
                catalog.put("project", added);
            }
            // The project is listed with the guide its root holds, which then follows the
            // file. Adding the project again follows the root it has now.
            const publish = publishGuide(added);
            if (added.root === null) {
                yield* FiberMap.remove(guides, added.id);
                yield* publish(null);
            }
            else {
                yield* FiberMap.run(guides, added.id, yield* Guides.follow(added.root, publish));
            }
        }),
        registerNotebook: (registration) => register(registration, registration.requestId ?? null),
        removeNotebook: (id, options = {}) => removeEntry(notebooks.get(id), id, options.requestId ?? null, options.store ?? false),
        notebook: (id) => entry(id).pipe(Effect.tap(({ handle }) => handle.markUsed), Effect.map(({ handle }) => handle)),
        record: recordOf,
        doubtSaved: (id) => Effect.suspend(() => {
            const handle = notebooks.get(id)?.handle;
            return handle === undefined ? Effect.void : locked(handle, handle.doubtSaved());
        }),
        events,
        follow: (notebookId, deliver) => Effect.gen(function* () {
            const { handle } = yield* entry(notebookId);
            // Following under the lock means the first event the follower sees begins a
            // change, never lands inside one.
            yield* locked(handle, handle.records.follow(deliver));
            yield* handle.markUsed;
        }),
        journal: (notebookId, store) => Effect.gen(function* () {
            const events = yield* Queue.unbounded();
            yield* host.follow(notebookId, (written) => {
                Queue.offerUnsafe(events, written);
            });
            const storing = yield* Stream.fromQueue(events).pipe(Stream.runForEach(store), Effect.ensuring(Queue.shutdown(events)), Effect.forkScoped);
            yield* Effect.addFinalizer(() => Effect.andThen(Queue.end(events), Fiber.await(storing)));
            return storing;
        }),
        check: (operation, notebookId) => Idempotency.check(capabilities, { operation, notebookId }),
        project: (id, operation, key) => Effect.flatMap(project(id), ({ project: target, options: projectOptions }) => {
            const service = Context.getOption(projectOptions.services ?? Context.empty(), key);
            return target.operations.includes(operation) && Option.isSome(service)
                ? Effect.succeed(service.value)
                : Effect.fail(new Problems.ForbiddenProblem({
                    detail: `Project ${id} does not allow ${operation}`,
                }));
        }),
        mutate: ({ operation, notebookId, key, payload }, work, hooks) => mutate(operation, notebookId, key, payload, work, hooks),
        solve: (notebookId, question) => Effect.andThen(Idempotency.check(capabilities, {
            operation: "mori.result.solve",
            notebookId,
        }), withNotebook(notebookId, (handle) => handle.solve(question))),
        queryRelation: (notebookId, executionId, revision, query) => Effect.andThen(Idempotency.check(capabilities, {
            operation: "mori.relation.query",
            notebookId,
        }), withNotebook(notebookId, (handle) => handle.queryRelation(executionId, revision, query))),
        exportRelation: (notebookId, executionId, revision, format, selection, destination) => Effect.andThen(Idempotency.check(capabilities, {
            operation: "mori.relation.export",
            notebookId,
        }), withNotebook(notebookId, (handle) => handle.exportRelation(executionId, revision, format, selection, destination))),
        create: ({ key, body }) => mutate("notebook.create", null, key, body, Effect.gen(function* () {
            const { project: target, options: projectOptions } = yield* project(body.project_id);
            if (!target.operations.includes("notebook.create")) {
                return yield* new Problems.ForbiddenProblem({
                    detail: `Project ${target.id} does not allow notebook.create`,
                });
            }
            const id = Ids.notebook();
            const store = projectOptions.create;
            const { name, path } = body;
            const seeded = store !== undefined
                ? store({ id, path, name })
                : target.root !== null
                    ? Effect.fail(new Problems.ConflictProblem({
                        detail: `Project ${target.id} does not create files`,
                    }))
                    : path !== undefined
                        ? Effect.fail(new Problems.InvalidRequestProblem({
                            detail: "A project without a root has no paths",
                        }))
                        : name === undefined || name === ""
                            ? Effect.fail(new Problems.InvalidRequestProblem({
                                detail: "A project without a root requires a name",
                            }))
                            : Effect.succeed({ path: null, name });
            // Once the store made the notebook, the catalog lists it or the store takes it
            // back.
            const created = yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
                const seed = yield* seeded;
                return yield* restore(register({
                    projectId: target.id,
                    id,
                    name: seed.name,
                    path: seed.path,
                    cells: seed.cells,
                    appConfig: seed.appConfig,
                    saved: seed.saved ?? store !== undefined,
                    operations: seed.operations,
                    fingerprint: projectOptions.fingerprint,
                    backend: projectOptions.backend,
                }, key)).pipe(Effect.onError(() => Effect.suspend(() => store === undefined || notebooks.has(id)
                    ? Effect.void
                    : discard({
                        id,
                        project_id: target.id,
                        path: seed.path,
                        name: seed.name,
                        operations: [],
                        modified_at: null,
                    }))));
            })).pipe(Effect.catchTag("@mori/core/BackendError", (error) => Effect.fail(new Problems.InternalProblem({ detail: error.message }))));
            const record = recordOf(created.id);
            if (!record) {
                return yield* notFound(created.id);
            }
            return record;
        }), { stands: ({ id }) => Effect.sync(() => recordOf(id) !== undefined) }),
        delete: ({ key, notebookId }) => mutate("notebook.delete", notebookId, key, { notebookId }, Effect.gen(function* () {
            const found = yield* entry(notebookId);
            const record = yield* listing(notebookId);
            const remove = projects.get(record.project_id)?.delete;
            // The reservation refuses starts while the store removes the notebook, and
            // is released when the store fails, so the notebook stays usable. From the
            // reservation on, no interruption splits the deletion: the notebook leaves
            // the catalog unless the store refused, and only the entry found here leaves.
            yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
                yield* holding(found.handle, restore, found.handle.reserveDeletion());
                if (remove) {
                    yield* remove(record).pipe(Effect.onError(() => locked(found.handle, Effect.sync(() => found.handle.releaseDeletion()))));
                }
                yield* removeEntry(found, notebookId, key, false);
            }));
        }), { stands: () => Effect.succeed(true) }),
        update: ({ key, notebookId, body }) => mutate("notebook.update", notebookId, key, { notebookId, body }, Effect.gen(function* () {
            const { handle, updates } = yield* entry(notebookId);
            return yield* updates.withPermits(1)(Effect.gen(function* () {
                const listed = yield* listing(notebookId);
                const move = projects.get(listed.project_id)?.update;
                let next;
                if (move) {
                    next = yield* move(listed, body);
                }
                else if (body.path !== undefined) {
                    return yield* (catalog.get("project", listed.project_id)?.root ??
                        null) === null
                        ? new Problems.InvalidRequestProblem({
                            detail: "A project without a root has no paths",
                        })
                        : new Problems.ConflictProblem({
                            detail: `Project ${listed.project_id} does not move files`,
                        });
                }
                else {
                    next = { path: listed.path, name: body.name ?? listed.name };
                }
                return yield* locked(handle, Effect.gen(function* () {
                    const current = handle.records.get("notebook", notebookId);
                    // The notebook may have left the catalog while the store worked.
                    if (current === undefined) {
                        return yield* notFound(notebookId);
                    }
                    const record = { ...current, path: next.path, name: next.name };
                    if (JSON.stringify(record) !== JSON.stringify(current)) {
                        handle.records.put("notebook", record, key);
                    }
                    return record;
                }));
            }));
        }), {
            stands: (reply) => Effect.sync(() => {
                const now = recordOf(notebookId);
                return ((body.path === undefined || now?.path === reply.path) &&
                    (body.name === undefined || now?.name === reply.name));
            }),
        }),
        open: ({ key, notebookId }) => mutate("notebook.open", notebookId, key, { notebookId }, Effect.gen(function* () {
            const record = yield* listing(notebookId);
            const show = projects.get(record.project_id)?.open;
            if (!show) {
                return yield* new Problems.ConflictProblem({
                    detail: "This host has no interface to show documents in",
                });
            }
            return { url: yield* show(record) };
        })),
        edit: ({ key, notebookId, body }) => mutate("notebook.edit", notebookId, key, { notebookId, body }, Effect.flatMap(entry(notebookId), ({ handle, structure }) => handle.document.pipe(Effect.filterOrFail((document) => structure === "open" || Document.onlyCode(document, body.changes), () => new Problems.ForbiddenProblem({
            detail: `Document ${notebookId} has fixed cells, so an edit may only replace their code`,
        })), Effect.andThen(handle.edit(body.changes, key)))), standing(notebookId, ({ cells, document }, now) => Object.entries(cells).every(([id, cell]) => now.cells.get(id)?.etag === cell?.etag) &&
            (now.orderEtag === document.order_etag ||
                !body.changes.some(({ kind }) => kind === "set_order")))),
        save: ({ key, notebookId, body }) => mutate("notebook.save", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.save({
            ifMatch: body.ifMatch,
            decisions: body.decisions,
            requestId: key,
        })), standing(notebookId, 
        // A save leaves nothing unsaved. An edit made while the store wrote, or since,
        // is not in the file, and asking to save again asks for it.
        ({ document }, now) => now.etag === document.saved_etag && now.savedEtag === document.saved_etag)),
        emit: ({ key, notebookId, body }) => mutate("notebook.emit", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.emit(body, key))),
        start: ({ key, notebookId, body }) => mutate("runtime.start", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.start(key, body.decisions)), {
            ...standing(notebookId, (reply, _document, now) => now?.id === reply.runtime.id && running(now)),
            settled: (reply) => reply.started ? lifecycle(notebookId).settled(reply.runtime) : Effect.void,
        }),
        stop: ({ key, notebookId }) => mutate("runtime.stop", notebookId, key, { notebookId }, withNotebook(notebookId, (handle) => handle.stop(key)), {
            ...standing(notebookId, (_reply, _document, now) => !running(now)),
            ...stopped(notebookId),
        }),
        restart: ({ key, notebookId }) => mutate("runtime.restart", notebookId, key, { notebookId }, withNotebook(notebookId, (handle) => handle.restart(key)), {
            ...standing(notebookId, (reply, _document, now) => now?.id === reply.id && running(now)),
            ...lifecycle(notebookId),
        }),
        configure: ({ key, notebookId, body }) => mutate("mori.notebook.configure", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.configure(body.baseEtag, body.change, key)), standing(notebookId, ({ document }, now) => [...Object.keys(body.change.set ?? {}), ...(body.change.remove ?? [])].every((name) => JSON.stringify(now.appConfig[name]) ===
            JSON.stringify(document.app_config[name])))),
        tryCell: ({ key, notebookId, body }) => mutate("mori.cell.try", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.tryCell(body.id, body, key)), standing(notebookId, (reply, now) => reply.kind !== "accepted" ||
            now.cells.get(body.id)?.etag === reply.edit.cells[body.id]?.etag)),
        commitBinding: ({ key, notebookId, body }) => mutate("mori.binding.commit", notebookId, key, body, withNotebook(notebookId, (handle) => handle.commitBinding(body.id, body, key)), {
            stands: (reply) => withNotebook(notebookId, (handle) => Effect.map(handle.bindings, (bindings) => bindings.some(({ id, runtime_id, revision }) => id === reply.id &&
                runtime_id === reply.runtime_id &&
                revision === reply.revision))).pipe(Effect.orElseSucceed(() => false)),
        }),
        run: ({ key, notebookId, body }) => mutate("runtime.run", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.runCells(body.cells, key)), runHooks(notebookId)),
        execute: ({ key, notebookId, body }) => mutate("runtime.execute", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.execute(body.code, key)), runHooks(notebookId)),
        interrupt: ({ key, notebookId }) => mutate("runtime.interrupt", notebookId, key, { notebookId }, withNotebook(notebookId, (handle) => handle.interrupt(key))),
        cancel: ({ key, notebookId, body }) => mutate("runtime.cancel", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.cancel(body.runId, key))),
        reply: ({ key, notebookId, body }) => mutate("input.reply", notebookId, key, { notebookId, body }, withNotebook(notebookId, (handle) => handle.replyInput(body.inputId, body.value, key))),
    };
    return host;
});
/** Provides a {@link Service} whose notebooks close with the layer. */
export const layer = (options = {}) => Layer.effect(Service, make(options));
/**
 * Builds a layer that provides a host, such as an engine's, in the current scope and
 * answers the host. Closing the scope stops it.
 */
export const build = (host) => Effect.map(Layer.build(host), (context) => Context.get(context, Service));
