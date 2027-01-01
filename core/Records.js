/**
 * The current records of one stream, and the events that bring a reader up to date.
 *
 * The catalog stream and every notebook stream each have a store of their own. A store
 * keeps the latest record of each object with the event that wrote it, and the last
 * removals and custom events, up to a bound. A snapshot, a resume, and the live events
 * all come from it, so a reader that resumes sees what a new reader sees.
 *
 * Every write takes effect in one synchronous step, and so does opening a stream. A
 * change that takes several writes holds a lock its readers also open under.
 *
 * @example
 * ```ts
 * import { Effect, Stream } from "effect";
 * import * as Records from "mori/core/Records";
 *
 * const program = Effect.gen(function* () {
 *   const catalog = yield* Records.make();
 *   catalog.put("project", project);
 *   const events = Stream.unwrap(catalog.open()); // project, ready, then live events
 *   const body = Records.sse(events); // id, event, and data lines, with `: ping`
 * });
 * ```
 *
 * @module
 */
import { Array as Arr, Cause, Clock, Deferred, Duration, Effect, Exit, Queue, Stream, } from "effect";
const key = (kind, id) => `${kind}:${id}`;
const byId = (record) => record.id;
const byNotebook = (record) => record.notebook_id;
const inNotebook = (record) => key("notebook", record.notebook_id);
const inExecution = (record) => key("execution", record.execution_id);
/** Every kind in the order a snapshot sends them, with a kind after those that own it. */
const definitions = {
    host: { id: () => "" },
    "mori.guide": { id: byId },
    project: { id: byId },
    notebook: { id: byId },
    cell: { id: byId, owner: inNotebook },
    document: { id: byNotebook, owner: inNotebook },
    analysis: { id: byNotebook, owner: inNotebook },
    "mori.syntax": { id: byNotebook, owner: inNotebook },
    "mori.composite": { id: byId, owner: ({ id }) => key("notebook", id) },
    runtime: { id: byId, owner: inNotebook },
    attachment: { id: byId, owner: inNotebook },
    "mori.links": { id: byNotebook, owner: inNotebook },
    "mori.binding": { id: byId, owner: ({ runtime_id }) => key("runtime", runtime_id) },
    run: { id: byId, owner: inNotebook },
    execution: {
        id: byId,
        owner: ({ run_id }) => (run_id === null ? null : key("run", run_id)),
    },
    output: { id: byId, owner: inExecution },
    console: { id: byId, owner: inExecution },
    variable: { id: byId, owner: inExecution },
    input: { id: byId, owner: inExecution },
    "mori.segment": { id: byId, owner: ({ run_id }) => key("run", run_id) },
};
const ranks = new Map(Object.keys(definitions).map((kind, rank) => [kind, rank]));
/** The record a write put, when it is of `kind`. */
export const recordOf = (kind, { change }) => {
    if (change._tag !== "Put" || change.kind !== kind) {
        return undefined;
    }
    // SAFETY: `put` takes a kind with a record of that kind, so equal kinds mean the
    // record is a Kinds[K].
    // @ts-expect-error The change erases which kind its record is of.
    return change.record;
};
const selects = ({ kinds, runId }, written) => (kinds === undefined || kinds.has(written.change.kind)) &&
    (runId === undefined || written.runId === runId);
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
/**
 * Makes an empty store.
 *
 * Cursors are `<epoch>-<position>`. The epoch is random, so a cursor of another stream,
 * or from before a restart, resets instead of resuming in the wrong place.
 */
export const make = Effect.fnUntraced(function* (options = {}) {
    const history = Math.max(0, options.history ?? 1000);
    const backlog = Math.max(1, options.backlog ?? 1000);
    const clock = yield* Clock.Clock;
    const epoch = hex(crypto.getRandomValues(new Uint8Array(4)));
    const cursorAt = (position) => `${epoch}-${position}`;
    let last = 0;
    let ended = false;
    /** The last write of each current record, by object, in the order they first came. */
    const held = new Map();
    /** What each object owns. */
    const owned = new Map();
    /** The owner of each object that has one. */
    const owners = new Map();
    /** The last removals and custom events, oldest first. */
    const passed = [];
    /** The newest position no longer in `passed`, before which no cursor resumes. */
    let floor = 0;
    /** Each reader with what it selects. */
    const readers = new Map();
    /** Each follower with what fails when it throws. */
    const followers = new Map();
    /** Stamps a write and sends its event to followers and readers. */
    const write = (event, body, about) => {
        last += 1;
        const time = new Date(clock.currentTimeMillisUnsafe()).toISOString();
        const written = {
            ...about,
            event,
            id: cursorAt(last),
            data: about.requestId === null
                ? { ...body, time }
                : { ...body, request_id: about.requestId, time },
        };
        for (const [deliver, thrown] of followers) {
            // A follower that throws loses its place, and the others and the readers still
            // receive the event.
            try {
                deliver(written);
            }
            catch (error) {
                followers.delete(deliver);
                Deferred.doneUnsafe(thrown, Exit.die(error));
            }
        }
        for (const [queue, reader] of readers) {
            if (reader.behind !== null || !selects(reader.filter, written)) {
                continue;
            }
            if (Queue.sizeUnsafe(queue) >= backlog) {
                reader.behind = last - 1;
            }
            else {
                Queue.offerUnsafe(queue, written);
            }
        }
        return { position: last, written };
    };
    /** Keeps a write that no record holds, dropping the oldest past the bound. */
    const keep = (placed) => {
        passed.push(placed);
        if (passed.length > history) {
            floor = passed.shift()?.position ?? floor;
        }
    };
    const drop = (object) => {
        held.delete(object);
        const owner = owners.get(object);
        if (owner !== undefined) {
            owners.delete(object);
            owned.get(owner)?.delete(object);
        }
        for (const child of owned.get(object) ?? []) {
            drop(child);
        }
        owned.delete(object);
    };
    const get = (kind, id) => {
        const placed = held.get(key(kind, id));
        return placed && recordOf(kind, placed.written);
    };
    const all = (kind) => [...held.values()].flatMap(({ written }) => recordOf(kind, written) ?? []);
    const current = () => [...held.values()]
        .map(({ written }) => written)
        .toSorted((a, b) => (ranks.get(a.change.kind) ?? 0) - (ranks.get(b.change.kind) ?? 0));
    const snapshot = (filter) => {
        const pending = new Set(all("run").flatMap((run) => run.state.status === "completed"
            ? []
            : (held.get(key("run", run.id))?.written.requestId ?? [])));
        return current()
            .filter((written) => selects(filter, written))
            .map(({ event, data: { time: _time, request_id: request, ...body } }) => ({
            event,
            data: typeof request === "string" && pending.has(request)
                ? { ...body, request_id: request }
                : body,
        }));
    };
    /** What was written after `cursor`, or undefined when a reader must start again. */
    const since = (cursor, filter) => {
        const [, issuer, digits] = /^([0-9a-f]+)-([0-9]+)$/.exec(cursor) ?? [];
        const from = Number(digits);
        if (issuer !== epoch || from > last || from < floor) {
            return undefined;
        }
        return [...held.values(), ...passed]
            .filter(({ position, written }) => position > from && selects(filter, written))
            .toSorted((a, b) => a.position - b.position)
            .map(({ written }) => written);
    };
    /** What brings a reader with `cursor`, or a new one, to what is current. */
    const opening = (cursor, filter) => {
        const missed = cursor === undefined ? undefined : since(cursor, filter);
        const events = missed ??
            (cursor === undefined
                ? snapshot(filter)
                : [{ event: "reset", data: {} }, ...snapshot(filter)]);
        return Arr.append(events, { event: "ready", id: cursorAt(last), data: {} });
    };
    const records = {
        put: (kind, record, requestId = null) => {
            const definition = definitions[kind];
            const id = definition.id(record);
            const object = key(kind, id);
            const owner = definition.owner?.(record) ?? null;
            if (owner !== null) {
                owners.set(object, owner);
                const children = owned.get(owner) ?? new Set();
                owned.set(owner, children.add(object));
            }
            const placed = write(kind, { [kind]: record }, {
                change: { _tag: "Put", kind, record },
                runId: kind === "run"
                    ? id
                    : ((owner === null ? undefined : held.get(owner))?.written.runId ?? null),
                requestId,
            });
            held.set(object, placed);
        },
        remove: (kind, id, requestId = null) => {
            const object = key(kind, id);
            const removed = held.get(object);
            if (removed === undefined) {
                return;
            }
            drop(object);
            keep(write(`${kind}.removed`, { id }, {
                change: { _tag: "Removed", kind, id },
                runId: removed.written.runId,
                requestId,
            }));
        },
        emit: ({ type, data }, requestId = null) => {
            keep(write("custom", { custom: { type, data } }, { change: { _tag: "Custom", kind: "custom" }, runId: null, requestId }));
        },
        get,
        all,
        current,
        open: Effect.fnUntraced(function* ({ cursor, ...filter } = {}) {
            const queue = yield* Queue.unbounded();
            const reader = { filter, behind: null };
            yield* Effect.addFinalizer(() => Effect.sync(() => {
                readers.delete(queue);
                Queue.shutdownUnsafe(queue);
            }));
            // A write reaches a reader that is behind through the records alone, and it reads
            // them and is handed the next write again in one step.
            const next = Effect.suspend(() => {
                if (reader.behind === null || Queue.sizeUnsafe(queue) > 0) {
                    return Queue.takeAll(queue);
                }
                const missed = opening(cursorAt(reader.behind), filter);
                reader.behind = null;
                return Effect.succeed(missed);
            });
            // Nothing writes between the opening events and the first live one, because
            // reading them and joining the readers is one step.
            return yield* Effect.sync(() => {
                const events = opening(cursor, filter);
                if (ended) {
                    Queue.endUnsafe(queue);
                }
                else {
                    readers.set(queue, reader);
                }
                return Stream.concat(Stream.fromIterable(events), Stream.fromPull(Effect.succeed(next)));
            });
        }),
        follow: Effect.fnUntraced(function* (deliver) {
            const thrown = Deferred.makeUnsafe();
            yield* Deferred.await(thrown).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logError("mori.stream.follower_failed", cause)), Effect.forkScoped);
            yield* Effect.acquireRelease(Effect.sync(() => followers.set(deliver, thrown)), () => Effect.sync(() => followers.delete(deliver)));
        }),
        end: () => {
            ended = true;
            for (const queue of readers.keys()) {
                Queue.endUnsafe(queue);
            }
            readers.clear();
        },
    };
    return records;
});
/** Encodes one event as a server-sent event frame. */
export const frame = (entry) => `${entry.id === undefined ? "" : `id: ${entry.id}\n`}event: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`;
/** The comment a stream writes when it has been idle. */
export const ping = ": ping\n\n";
/**
 * Encodes events as a server-sent event body.
 *
 * Writes {@link ping} whenever nothing else has been written for `pingInterval`, so
 * clients and proxies can tell an idle stream from a lost one.
 */
export function sse(events, options = {}) {
    const interval = Duration.toMillis(options.pingInterval ?? "15 seconds");
    const frames = Stream.callback((queue) => Effect.gen(function* () {
        let written = yield* Clock.currentTimeMillis;
        const write = (text) => Effect.flatMap(Clock.currentTimeMillis, (now) => {
            written = now;
            return Queue.offer(queue, text);
        });
        yield* events.pipe(Stream.runForEach((entry) => write(frame(entry))), Effect.andThen(Queue.end(queue)), Effect.forkScoped);
        yield* Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const wait = written + interval - now;
            if (wait > 0) {
                yield* Effect.sleep(Duration.millis(wait));
            }
            else {
                yield* write(ping);
            }
        }).pipe(Effect.forever, Effect.forkScoped);
    }), 
    // A small buffer passes the reader's pace back to the subscription, so a client that
    // stops reading falls behind there and catches up instead of buffering here.
    { bufferSize: 16, strategy: "suspend" });
    return Stream.encodeText(frames);
}
