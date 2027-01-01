/**
 * Keeps a host's catalog and a notebook's state current from their event streams.
 *
 * A {@link HostSession} follows the catalog stream and a {@link NotebookSession}
 * follows one notebook's stream, both through the mori Effect client, so they work with
 * any host that speaks the marimo host protocol. Each folds events into an immutable
 * state with the client's reducers: the snapshot ends at `ready`, and a reconnect
 * replays what it missed. On `reset` a session discards its records, and until the
 * fresh snapshot is complete it goes on showing the state it had, in the `replay`
 * phase, so nobody loses sight of the notebook while it catches up. Act on a state only
 * in the `live` phase. A listener sees the state after every event, so a terminal, a
 * browser, and an agent built on a session observe the same sequence.
 *
 * The notebook's analysis describes one revision of the document. {@link analysis}
 * returns it only while its `document_etag` names the current document.
 *
 * @example
 * ```ts
 * import * as Session from "mori/clients/Session";
 *
 * const client = Session.connect({
 *   url: "http://127.0.0.1:2718/api/marimo/v1",
 *   token,
 *   attachment: { kind: "cli", name: "mori" },
 * });
 * const session = new Session.NotebookSession(client.notebook("n1"));
 * const state = await session.ready;
 * console.log(Session.cells(state).map((cell) => cell.name));
 * session.close();
 * ```
 *
 * @module
 */
import { UnknownProblem } from "../protocol/Contract.js";
import * as Http from "../protocol/extensions/http.js";
import * as Output from "../protocol/extensions/output.js";
import * as Relations from "../protocol/extensions/relations.js";
import * as Parts from "../protocol/extensions/results.js";
import { Client } from "./Client.js";
import * as Executions from "./internal/executions.js";
import * as Lost from "./internal/lost.js";
import { Owned } from "./internal/owned.js";
import * as Records from "./internal/records.js";
import * as MarimoSyntax from "./MarimoSyntax.js";
import { Effect, Result as EffectResult, Schema } from "effect";
import { Schemas } from "../protocol/Schemas.js";
import * as Syntax from "../protocol/extensions/syntax.js";
/**
 * A client for the host whose event streams announce `attachment`.
 *
 * The headers go only on event-stream requests, which is where a host reads them, so
 * other requests stay simple for hosts that answer cross-origin.
 */
export function connect(connection) {
    const base = connection.fetch ?? globalThis.fetch.bind(globalThis);
    const { attachment } = connection;
    const headers = {};
    if (attachment?.kind) {
        headers["Marimo-Attachment-Kind"] = attachment.kind;
    }
    if (attachment?.name) {
        headers["Marimo-Attachment-Name"] = attachment.name;
    }
    if (attachment?.identity) {
        headers["Marimo-Attachment-Identity"] = attachment.identity;
    }
    const announce = Object.keys(headers).length > 0;
    const send = (input, init) => {
        const sent = new Headers(init?.headers);
        if (!announce || sent.get("accept") !== "text/event-stream") {
            return base(input, init);
        }
        for (const [name, value] of Object.entries(headers)) {
            sent.set(name, value);
        }
        return base(input, { ...init, headers: sent });
    };
    return new Client(connection.url, {
        fetch: send,
        token: connection.token,
        sessionId: connection.sessionId,
        clock: connection.clock,
    });
}
/** Calls a listener with each state, and settles waits on it. */
class Listeners {
    #listeners = new Set();
    add(listener) {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    }
    notify(event) {
        for (const listener of this.#listeners) {
            try {
                listener(event);
            }
            catch (error) {
                queueMicrotask(() => {
                    throw error;
                });
            }
        }
    }
}
/** The stream stopped before the state a caller waited for arrived. */
export class SessionClosed extends Schema.TaggedError()("@mori/clients/SessionClosed", { message: Schema.String }) {
}
/** A wait on a session timed out before its predicate held. */
export class SessionTimeout extends Schema.TaggedError()("@mori/clients/SessionTimeout", { timeoutMs: Schema.Number, message: Schema.String }) {
}
/** The host no longer keeps a run a caller waited for, so nobody learns its outcome. */
export class RunLost extends Schema.TaggedError()("@mori/clients/RunLost", {
    runId: Schema.String,
    message: Schema.String,
}) {
}
function until(
/** The state now, which `look` does not hold and `take` hands to the caller. */
states, listeners, failure, 
/** Why the host refuses the stream now, which says more than that time ran out. */
refusal, predicate, timeout, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
            return;
        }
        if (predicate(states.look())) {
            resolve(states.take());
            return;
        }
        const stopped = failure();
        if (stopped !== undefined) {
            reject(stopped.reason);
            return;
        }
        const cleanup = () => {
            clearTimeout(timer);
            remove();
            signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
            cleanup();
            reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        const timer = setTimeout(() => {
            cleanup();
            reject(refusal() ??
                new SessionTimeout({
                    timeoutMs: timeout,
                    message: `Timed out after ${timeout}ms waiting for the session`,
                }));
        }, timeout);
        const remove = listeners.add((event) => {
            const error = failure();
            if (event === null && error !== undefined) {
                cleanup();
                return reject(error.reason);
            }
            try {
                if (predicate(states.look())) {
                    cleanup();
                    resolve(states.take());
                }
            }
            catch (error_) {
                cleanup();
                reject(error_);
            }
        });
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
const emptyCatalog = () => ({
    phase: "snapshot",
    host: null,
    projects: new Map(),
    notebooks: new Map(),
    runtimes: new Map(),
    attachments: new Map(),
    composites: new Map(),
    guides: new Map(),
});
function reduceCatalog(s, e, maps) {
    switch (e.event) {
        case "ready":
            return { ...s, phase: "live" };
        case "host":
            return { ...s, host: e.data.host };
        case "mori.composite":
            return { ...s, composites: maps.put(s.composites, e.data["mori.composite"]) };
        case "mori.composite.removed":
            return { ...s, composites: maps.drop(s.composites, e.data.id) };
        case "mori.guide":
            return { ...s, guides: maps.put(s.guides, e.data["mori.guide"]) };
        case "mori.guide.removed":
            return { ...s, guides: maps.drop(s.guides, e.data.id) };
        case "project":
            return { ...s, projects: maps.put(s.projects, e.data.project) };
        case "project.removed":
            return { ...s, projects: maps.drop(s.projects, e.data.id) };
        case "notebook":
            return { ...s, notebooks: maps.put(s.notebooks, e.data.notebook) };
        case "notebook.removed":
            return {
                ...s,
                notebooks: maps.drop(s.notebooks, e.data.id),
                composites: maps.drop(s.composites, e.data.id),
            };
        case "runtime":
            return { ...s, runtimes: maps.put(s.runtimes, e.data.runtime) };
        case "runtime.removed":
            return { ...s, runtimes: maps.drop(s.runtimes, e.data.id) };
        case "attachment":
            return { ...s, attachments: maps.put(s.attachments, e.data.attachment) };
        case "attachment.removed":
            return { ...s, attachments: maps.drop(s.attachments, e.data.id) };
        case "unknown":
            return s;
    }
}
/**
 * A host's catalog, followed until {@link HostSession.close}.
 *
 * `ready` resolves with the first complete snapshot. Projects may still be indexing
 * then, so more notebooks can arrive afterwards.
 */
export class HostSession {
    /** The client the session follows, for opening notebooks and creating them. */
    client;
    /** Settles with the state at the end of the first snapshot. */
    ready;
    #events;
    #maps = new Owned();
    #listeners = new Listeners();
    #records = { current: emptyCatalog(), held: null };
    #status = "connecting";
    #connected = false;
    #closed = false;
    #state;
    #failure;
    /** The last refusal, until a connection opens. */
    #refusal;
    constructor(client) {
        this.client = client;
        this.#state = this.#view();
        this.#events = client.events({
            onStatus: (status) => this.#onStatus(status),
            onRefused: (refusal) => {
                this.#refusal = refusal;
            },
        });
        this.#events.subscribe((event) => {
            this.#records =
                event.event === "reset"
                    ? Records.reset(this.#records, emptyCatalog())
                    : Records.fold(this.#records, reduceCatalog(this.#records.current, event, this.#maps));
            this.#publish(event);
        }, (error) => {
            this.#failure = error === undefined ? undefined : { reason: error };
            this.#status = "closed";
            this.#publish(null);
        });
        this.ready = this.waitFor((state) => state.phase === "live");
        this.ready.catch(() => { });
    }
    /** The state after the latest event, which later events leave as it is. */
    get state() {
        this.#maps.releaseAll();
        return this.#state;
    }
    /**
     * Calls `listener` after every event, which can read the new {@link state}. Returns a
     * function that stops it.
     */
    subscribe(listener) {
        return this.#listeners.add(listener);
    }
    /**
     * Settles once `predicate` holds, or rejects when the stream stops or after `timeout` ms,
     * then with the refusal when a host behind a proxy is still out of reach.
     *
     * {@link HostSession.close} rejects every pending wait with {@link SessionClosed}.
     */
    waitFor(predicate, timeout = 10_000) {
        return until({ look: () => this.#state, take: () => this.state }, this.#listeners, () => this.#stopped(), () => this.#refusal, predicate, timeout);
    }
    /** Follows one of the host's notebooks with the same client. */
    notebook(id, options = {}) {
        return new NotebookSession(this.client.notebook(id), options);
    }
    /** Stops following the catalog. */
    close() {
        this.#closed = true;
        this.#events.close();
        this.#status = "closed";
        this.#publish(null);
    }
    #stopped() {
        if (this.#failure !== undefined) {
            return this.#failure;
        }
        return this.#closed
            ? { reason: new SessionClosed({ message: "The catalog session was closed" }) }
            : undefined;
    }
    #onStatus(status) {
        // A reconnect keeps confirmed state, but it is a replay until the next `ready`.
        if (status === "connecting" && this.#connected) {
            this.#records = Records.reconnect(this.#records, emptyCatalog());
        }
        if (status === "connected") {
            this.#connected = true;
            this.#refusal = undefined;
        }
        this.#status = status;
        this.#publish(null);
    }
    #publish(event) {
        this.#state = this.#view();
        this.#listeners.notify(event);
    }
    #view() {
        return { status: this.#status, ...Records.shown(this.#records) };
    }
}
/** The notebook a reference names: an id, a project-relative path, or a name. */
export function notebookNamed(notebooks, reference) {
    const all = [...notebooks];
    const exact = all.find((notebook) => notebook.id === reference) ??
        all.find((notebook) => notebook.path === reference) ??
        all.find((notebook) => notebook.name === reference);
    if (exact !== undefined) {
        return exact;
    }
    const ending = all.filter((notebook) => notebook.path !== null &&
        (notebook.path.endsWith(`/${reference}`) ||
            notebook.path.split("/").at(-1) === reference));
    return ending.length === 1 ? ending[0] : undefined;
}
/** The attachments of each notebook in a catalog, by notebook id. */
export function attachmentsByNotebook(state) {
    const grouped = new Map();
    for (const attachment of state.attachments.values()) {
        const list = grouped.get(attachment.notebook_id);
        if (list) {
            list.push(attachment);
        }
        else {
            grouped.set(attachment.notebook_id, [attachment]);
        }
    }
    return grouped;
}
/** The runtime of each notebook in a catalog, by notebook id. */
export function runtimesByNotebook(state) {
    return new Map([...state.runtimes.values()].map((runtime) => [runtime.notebook_id, runtime]));
}
/** Returns the `request_id` carried by a stream event, or null when absent. */
export function requestIdOf(event) {
    if (event.data !== null &&
        typeof event.data === "object" &&
        !Array.isArray(event.data) &&
        "request_id" in event.data &&
        typeof event.data.request_id === "string") {
        return event.data.request_id;
    }
    return null;
}
const emptyNotebook = () => ({
    phase: "snapshot",
    notebook: null,
    document: null,
    analysis: null,
    runtime: null,
    links: null,
    syntax: null,
    breakpoints: null,
    configuration: null,
    cells: new Map(),
    attachments: new Map(),
    runs: new Map(),
    requests: new Map(),
    executions: new Map(),
    outputs: new Map(),
    segments: new Map(),
    bindings: new Map(),
    consoles: new Map(),
    variables: new Map(),
    inputs: new Map(),
    custom: [],
});
function reduceNotebook(s, e, limit, maps) {
    switch (e.event) {
        case "ready":
            return { ...s, phase: "live" };
        case "notebook.removed":
            return s.notebook?.id === e.data.id ? { ...emptyNotebook(), phase: s.phase } : s;
        case "notebook":
            return { ...s, notebook: e.data.notebook };
        case "document":
            return { ...s, document: e.data.document };
        case "analysis":
            return { ...s, analysis: e.data.analysis };
        case "mori.binding":
            return { ...s, bindings: maps.put(s.bindings, e.data["mori.binding"]) };
        case "mori.binding.removed":
            return { ...s, bindings: maps.drop(s.bindings, e.data.id) };
        case "mori.links":
            return { ...s, links: e.data["mori.links"] };
        case "mori.syntax":
            return { ...s, syntax: e.data["mori.syntax"] };
        case "marimo.breakpoints":
            return { ...s, breakpoints: e.data["marimo.breakpoints"] };
        case "marimo.configuration":
            return { ...s, configuration: e.data["marimo.configuration"] };
        case "mori.segment":
            return { ...s, segments: maps.put(s.segments, e.data["mori.segment"]) };
        case "mori.segment.removed":
            return { ...s, segments: maps.drop(s.segments, e.data.id) };
        case "runtime":
            return { ...s, runtime: e.data.runtime };
        case "runtime.removed":
            return s.runtime?.id === e.data.id ? { ...s, runtime: null } : s;
        case "custom":
            return {
                ...s,
                custom: limit
                    ? [
                        ...s.custom,
                        {
                            ...e.data.custom,
                            requestId: e.data.request_id ?? null,
                            time: e.data.time,
                            cursor: e.id ?? null,
                        },
                    ].slice(-limit)
                    : [],
            };
        case "input":
            return { ...s, inputs: maps.put(s.inputs, e.data.input) };
        case "cell":
            return { ...s, cells: maps.put(s.cells, e.data.cell) };
        case "cell.removed":
            return { ...s, cells: maps.drop(s.cells, e.data.id) };
        case "attachment":
            return { ...s, attachments: maps.put(s.attachments, e.data.attachment) };
        case "attachment.removed":
            return { ...s, attachments: maps.drop(s.attachments, e.data.id) };
        case "run": {
            const { run, request_id: key } = e.data;
            return {
                ...s,
                runs: maps.put(s.runs, run),
                requests: key === undefined || s.requests.get(key) === run.id
                    ? s.requests
                    : maps.own(s.requests).set(key, run.id),
            };
        }
        case "run.removed":
            return {
                ...s,
                runs: maps.drop(s.runs, e.data.id),
                requests: maps.dropWhere(s.requests, (id) => id === e.data.id),
            };
        case "execution":
            return {
                ...s,
                executions: Executions.publish(maps.own(s.executions), e.data.execution),
            };
        case "execution.removed": {
            const belongs = (item) => item.execution_id === e.data.id;
            return {
                ...s,
                executions: maps.drop(s.executions, e.data.id),
                outputs: maps.dropWhere(s.outputs, belongs),
                consoles: maps.dropWhere(s.consoles, belongs),
                variables: maps.dropWhere(s.variables, belongs),
                inputs: maps.dropWhere(s.inputs, belongs),
            };
        }
        case "output":
            return { ...s, outputs: maps.put(s.outputs, e.data.output) };
        case "console":
            return { ...s, consoles: maps.put(s.consoles, e.data.console) };
        case "console.removed":
            return { ...s, consoles: maps.drop(s.consoles, e.data.id) };
        case "variable":
            return { ...s, variables: maps.put(s.variables, e.data.variable) };
        case "variable.removed":
            return { ...s, variables: maps.drop(s.variables, e.data.id) };
        case "unknown":
            return s;
    }
}
/** How soon after a reply its events follow on the stream, in milliseconds. */
const overtaken = 1000;
/**
 * One notebook's state, followed until {@link NotebookSession.close}.
 *
 * Opening the session opens the notebook's stream, which attaches this client to the
 * notebook for as long as it stays open. The notebook client also carries the
 * notebook's operations, so a caller edits and runs through `session.client`.
 */
export class NotebookSession {
    client;
    /** Settles with the state at the end of the first snapshot. */
    ready;
    #customLimit;
    #groups;
    #events;
    #maps = new Owned();
    #listeners = new Listeners();
    #records = { current: emptyNotebook(), held: null };
    #status = "connecting";
    #connected = false;
    #closed = false;
    #state;
    #failure;
    /** The last refusal, until a connection opens. */
    #refusal;
    #position = Records.from(undefined);
    #ledger = Lost.empty;
    /** Whether the stream carries runs, so that a missing one says something. */
    #followsRuns;
    /** Ends each question about a run that {@link NotebookSession.dropped} may ask. */
    #questions = new Map();
    constructor(client, options = {}) {
        this.client = client;
        this.#customLimit = options.customLimit ?? 200;
        this.#groups = options.kinds === undefined || options.kinds.includes("document");
        this.#followsRuns =
            options.runId === undefined &&
                (options.kinds === undefined || options.kinds.includes("run"));
        this.#state = this.#view();
        this.#events = client.events({
            kinds: options.kinds,
            runId: options.runId,
            onRequest: () => {
                this.#ledger = Lost.request(this.#ledger);
            },
            onStatus: (status) => this.#onStatus(status),
            onRefused: (refusal) => {
                this.#refusal = refusal;
            },
        });
        this.#events.subscribe((event) => {
            const before = Records.shown(this.#records).runs;
            this.#records =
                event.event === "reset"
                    ? Records.reset(this.#records, emptyNotebook())
                    : Records.fold(this.#records, reduceNotebook(this.#records.current, event, this.#customLimit, this.#maps));
            this.#position = Records.after(this.#position, event);
            if (event.event === "run.removed") {
                this.#ledger = Lost.drop(this.#ledger, [event.data.id]);
            }
            else if (event.event === "ready") {
                this.#ledger = Lost.complete(this.#ledger, [...before.keys()], [...this.#records.current.runs.keys()]);
            }
            this.#publish(event);
        }, (error) => {
            this.#failure = error === undefined ? undefined : { reason: error };
            this.#status = "closed";
            this.#publish(null);
        });
        this.ready = this.waitFor((state) => state.phase === "live");
        this.ready.catch(() => { });
    }
    /** The state after the latest event, which later events leave as it is. */
    get state() {
        this.#maps.releaseAll();
        return this.#state;
    }
    /**
     * The id of the latest event since the snapshot ended, or null before then.
     *
     * A stream opened with this cursor, as `client.events({ cursor })` opens one, receives
     * every later change and no snapshot.
     */
    get cursor() {
        return this.#position.cursor ?? null;
    }
    /**
     * Why the stream stopped, when it stopped on its own: `NotebookRemoved` once the host
     * removed the notebook, or the `EventUnreadable` or `StreamRefused` that ended it.
     */
    get error() {
        return this.#failure?.reason;
    }
    /**
     * Calls `listener` after every event, which can read the new {@link state}. Returns a
     * function that stops it.
     */
    subscribe(listener) {
        return this.#listeners.add(listener);
    }
    /**
     * Settles once `predicate` holds, or rejects when the stream stops or after `timeout` ms,
     * then with the refusal when a host behind a proxy is still out of reach.
     *
     * {@link NotebookSession.close} rejects every pending wait with {@link SessionClosed}.
     */
    waitFor(predicate, timeout = 10_000, signal) {
        return until({ look: () => this.#state, take: () => this.state }, this.#listeners, () => this.#stopped(), () => this.#refusal, predicate, timeout, signal);
    }
    /**
     * Waits until a run the host accepted has completed and returns it.
     *
     * Rejects with {@link RunLost} once the host no longer keeps the run, as when it
     * restarted or another process took its address.
     */
    async settled(runId, timeout = 30_000) {
        const dropped = this.dropped(runId);
        const state = await this.waitFor((current) => current.runs.get(runId)?.state.status === "completed" || dropped(), timeout);
        const run = state.runs.get(runId);
        if (run?.state.status !== "completed") {
            throw new RunLost({
                runId,
                message: `The host no longer keeps run ${runId}, so its outcome is unknown`,
            });
        }
        return run;
    }
    /**
     * A check of whether the host dropped a run that it had accepted by this call.
     *
     * A reply can overtake the run's own events, so a run {@link NotebookState.runs}
     * does not hold may still arrive. Once this holds, it never will. A run that nothing
     * was heard of for a second is asked for, on a stream of that run alone.
     */
    dropped(runId) {
        const asked = this.#ledger.requested;
        this.#ask(runId);
        return () => this.#followsRuns &&
            !Records.shown(this.#records).runs.has(runId) &&
            Lost.lost(this.#ledger, runId, asked);
    }
    /**
     * Asks the host for a run the session does not show a second from now. A stream of the
     * run that is complete without it says that the host no longer keeps it.
     *
     * It asks while the session is live, since only then does an answer that the host
     * keeps the run mean that the run's events, or its removal, are still to come.
     */
    #ask(runId) {
        const known = () => Records.shown(this.#records).runs.has(runId);
        if (!this.#followsRuns || this.#questions.has(runId) || known()) {
            return;
        }
        const timer = setInterval(() => {
            if (!known() && this.#stopped() === undefined && !observed(this.#state)) {
                return;
            }
            clearInterval(timer);
            this.#questions.delete(runId);
            if (known() || this.#stopped() !== undefined) {
                return;
            }
            const stream = this.client.events({ kinds: ["run"], runId });
            let kept = false;
            this.#questions.set(runId, stream.close);
            stream.subscribe((event) => {
                kept ||= event.event === "run";
                if (event.event !== "ready") {
                    return;
                }
                stream.close();
                if (!kept) {
                    this.#ledger = Lost.drop(this.#ledger, [runId]);
                    this.#publish(null);
                }
            }, () => this.#questions.delete(runId));
        }, overtaken);
        this.#questions.set(runId, () => clearInterval(timer));
    }
    /** Whether `event` was echoed from a mutation sent by this session's client. */
    isOwnEvent(event) {
        return this.client.isOwnRequest(requestIdOf(event));
    }
    /** Closes the stream, which detaches this client from the notebook. */
    close() {
        this.#closed = true;
        this.#events.close();
        for (const end of this.#questions.values()) {
            end();
        }
        this.#questions.clear();
        this.#status = "closed";
        this.#publish(null);
    }
    #stopped() {
        if (this.#failure !== undefined) {
            return this.#failure;
        }
        return this.#closed
            ? { reason: new SessionClosed({ message: "The document session was closed" }) }
            : undefined;
    }
    #onStatus(status) {
        // A reconnect keeps confirmed state while the stream replays what it missed.
        if (status === "connecting" && this.#connected) {
            this.#records = Records.reconnect(this.#records, emptyNotebook());
        }
        if (status === "connected") {
            this.#connected = true;
            this.#refusal = undefined;
        }
        this.#status = status;
        this.#publish(null);
    }
    #publish(event) {
        this.#state = this.#view(event);
        // The cells on show stay as they are until the document that ends an edit, so the
        // first cell of an edit goes into a map of its own, which the others then join.
        const { cells } = Records.shown(this.#records);
        if (this.#groups &&
            this.#state.phase !== "snapshot" &&
            this.#state.cells === cells) {
            this.#maps.release(cells);
        }
        this.#listeners.notify(event);
    }
    #view(event) {
        // A subscription that leaves out the document never sees a group's end, so it
        // exposes each selected record as it arrives.
        return {
            status: this.#status,
            ...(this.#groups
                ? Records.grouped(this.#state, this.#records, event?.event)
                : Records.shown(this.#records)),
        };
    }
}
/**
 * Reads an output record whole: the media it shows, the table its `relation` feature
 * description names, the full text its `output` feature preview names, and the HTTP
 * exchange its `mori.http` metadata describes.
 */
export function shown(output) {
    const described = Parts.detach(output.media);
    const table = Relations.detach(described.media);
    const capped = Output.detach(table.media);
    const http = Http.detach(capped.media);
    return {
        media: http.media,
        results: described.results,
        exchange: http.exchange,
        relation: table.descriptor === undefined
            ? undefined
            : {
                ...table.descriptor,
                id: Schemas.ItemId.make(output.id),
                execution_id: Schemas.ExecutionId.make(output.execution_id),
            },
        preview: capped.preview === undefined
            ? undefined
            : { ...capped.preview, id: Schemas.ItemId.make(output.id) },
    };
}
/** The tables the notebook's outputs show, by output id. */
export function tables(state) {
    return new Map([...state.outputs.values()].flatMap((output) => {
        const { relation } = shown(output);
        return relation === undefined ? [] : [[output.id, relation]];
    }));
}
/** The previews of capped text outputs, by output id. */
export function previews(state) {
    return new Map([...state.outputs.values()].flatMap((output) => {
        const { preview } = shown(output);
        return preview === undefined ? [] : [[output.id, preview]];
    }));
}
/** The analysis when it describes the current document, and null otherwise. */
export function analysis(state) {
    return state.analysis !== null &&
        state.document !== null &&
        state.analysis.document_etag === state.document.etag
        ? state.analysis
        : null;
}
/** The link cells when they describe the current document, and null otherwise. */
export function links(state) {
    return state.links !== null && state.links.document_etag === state.document?.etag
        ? state.links
        : null;
}
/** The cells in document order. Cells the order does not list yet come last. */
export function cells(state) {
    const order = state.document?.order ?? [];
    const listed = order.flatMap((id) => state.cells.get(id) ?? []);
    const ordered = new Set(order);
    const rest = [...state.cells.values()].filter((cell) => !ordered.has(cell.id));
    return [...listed, ...rest];
}
/**
 * The cells of `ids` as the state shows them, each with its `etag`, for a run that is
 * refused once one of them has changed.
 *
 * A cell the state does not show is named without an `etag`, so the host runs it as it
 * is then.
 */
export const revisions = (state, ids) => Array.from(ids, (id) => {
    const cell = state.cells.get(id);
    return cell === undefined ? { id } : { id, etag: cell.etag };
});
/**
 * The ids of the cells a reference names: the cell with that id, else the cells with
 * that name, else the cells whose code defines a variable of that name.
 */
export function named(state, reference) {
    if (state.cells.has(reference)) {
        return [reference];
    }
    const ordered = cells(state);
    const byName = ordered.filter((cell) => cell.name === reference);
    if (byName.length > 0) {
        return byName.map((cell) => cell.id);
    }
    return ordered.flatMap((cell) => state.analysis?.cells[cell.id]?.defs.includes(reference) === true ? [cell.id] : []);
}
/**
 * The language for new code. Reading existing literals can use the marimo convention,
 * but generating a Python cell requires a declaration or a marimo configuration.
 */
export const language = (state) => state.syntax?.language ??
    (state.configuration === null ? null : MarimoSyntax.language);
/**
 * How each cell reads, as the host's `mori.syntax` describes it, or by the marimo
 * convention for a host that describes none.
 *
 * The session exposes a document revision's record together with its cells, so a cell
 * takes the record's description at its current etag. A cell the record does not
 * describe at that etag, such as one the host has not described yet, reads as code in
 * the notebook's language, and as SQL throughout in a SQL notebook. A cell whose source
 * the host withholds has no parameters or SQL. Its engine is null when no record says
 * which one it belongs to, as in a stock marimo notebook.
 */
export function describe(state) {
    const { syntax } = state;
    const described = new Map();
    for (const cell of state.cells.values()) {
        const held = syntax?.cells[cell.id];
        const known = held?.etag === cell.etag ? held : undefined;
        if (cell.code === null) {
            described.set(cell.id, {
                engine: known?.engine ?? syntax?.engine ?? null,
                language: known?.language ?? syntax?.language ?? MarimoSyntax.language,
                parameters: [],
                sql: null,
                manual: known?.manual ?? false,
            });
        }
        else if (syntax === null) {
            described.set(cell.id, { ...MarimoSyntax.describe(cell.code), engine: null });
        }
        else if (known !== undefined) {
            described.set(cell.id, known);
        }
        else {
            described.set(cell.id, {
                engine: syntax.engine,
                language: syntax.language,
                parameters: [],
                sql: syntax.language === "sql"
                    ? { range: Syntax.range(cell.code, 0, cell.code.length), quoted: null }
                    : null,
                manual: false,
            });
        }
    }
    return described;
}
/**
 * Whether each cell names an engine of its own, as in a composite document. False while
 * the host has not said so.
 */
export const isComposite = ({ syntax }) => syntax !== null && syntax.engine === null;
/** The engines that the cells belong to, in the order of the cells. */
export const engines = (state) => [
    ...new Set([
        ...(state.syntax?.engine ? [state.syntax.engine] : []),
        ...[...describe(state).values()].flatMap(({ engine }) => engine ?? []),
    ]),
];
const bySeq = (a, b) => a.seq - b.seq;
/** What an execution produced, with console entries and inputs in `seq` order. */
export function results(state, executionId) {
    const mine = (map) => [...map.values()].filter((item) => item.execution_id === executionId);
    return {
        output: mine(state.outputs)[0] ?? null,
        console: mine(state.consoles).sort(bySeq),
        inputs: mine(state.inputs).sort(bySeq),
        variables: mine(state.variables),
    };
}
/** Whether the notebook permits an operation for this client, such as `runtime.run`. */
export function permits(state, operation) {
    return state.notebook?.operations.includes(operation) ?? false;
}
/**
 * A session did not show what a caller waited for.
 *
 * The `cause` says why, such as a {@link StreamRefused} with status 401 for a wrong
 * token, or a {@link SessionTimeout} for a host that does not answer.
 */
export class SessionFailed extends Schema.TaggedError()("@mori/clients/SessionFailed", { message: Schema.String, cause: Schema.Defect() }) {
}
/** {@link NotebookSession.waitFor} as an effect, which answers the state. */
export const waitFor = (session, predicate, options = {}) => Effect.tryPromise({
    try: (signal) => session.waitFor(predicate, options.timeout, signal),
    catch: (cause) => new SessionFailed({
        message: cause instanceof Error ? cause.message : String(cause),
        cause,
    }),
});
/**
 * Follows a notebook until the scope closes, and answers once its state is complete.
 *
 * @example
 * ```ts
 * const client = Session.connect({ url, token });
 * const session = yield* Session.follow(client.notebook("n1"));
 * ```
 */
export const follow = (client, options = {}) => Effect.acquireRelease(Effect.sync(() => new NotebookSession(client)), (session) => Effect.sync(() => session.close())).pipe(Effect.tap((session) => waitFor(session, ({ phase }) => phase === "live", options)));
/** A runtime request was refused, or the stream could not confirm readiness. */
export class RuntimeStartFailed extends Schema.TaggedError()("@mori/clients/RuntimeStartFailed", {
    message: Schema.String,
    problem: Schema.NullOr(Schema.Union([Schemas.Problem, UnknownProblem])),
}) {
}
const runtimeFailure = (message) => new RuntimeStartFailed({ message, problem: null });
/**
 * Whether `state` is what a connected, live session shows. Readiness authorizes new
 * work, so it holds only for such a state. A closed session keeps its last state for
 * reading, never for confirming.
 */
const observed = (state) => state.status === "connected" && state.phase === "live";
/** Whether a live session shows a runtime on its way to another state. */
const changing = (state) => observed(state) &&
    (state.runtime?.state.status === "starting" ||
        state.runtime?.state.status === "stopping");
/**
 * Waits for a ready runtime, starting one when permitted by the caller and host.
 *
 * A missing runtime returns null when starting is disabled or unsupported. A
 * pending decision is returned as a failure unless `decide` supplies option ids. A
 * runtime that is stopping is waited out, and one that another client starts is joined. A
 * session that closed fails, whatever runtime it last showed.
 */
export const readyRuntime = Effect.fnUntraced(function* (session, options = {}) {
    const timeout = options.timeout ?? 10_000;
    /** Waits for `check`, and without a limit of the caller's while there is news. */
    const wait = (check, limit = options.timeout) => Effect.tryPromise({
        try: async (signal) => {
            for (;;) {
                let news = false;
                try {
                    return await session.waitFor((state) => {
                        news ||= changing(state);
                        return check(state);
                    }, limit ?? timeout, signal);
                }
                catch (error) {
                    const over = signal.aborted || session.state.status === "closed";
                    if (over || limit !== undefined || !news) {
                        throw error;
                    }
                }
            }
        },
        catch: (error) => runtimeFailure(`Could not confirm runtime readiness. ${error instanceof Error ? error.message : String(error)}`),
    });
    // A runtime that is stopping is on its way out, so what follows it counts.
    const state = yield* wait((shown) => observed(shown) && shown.runtime?.state.status !== "stopping");
    const current = state.runtime;
    if (current?.state.status === "ready") {
        return current;
    }
    let runtimeId = current?.id;
    if (current === null || current.state.status === "ended") {
        if (options.start === false || !permits(state, "runtime.start")) {
            return null;
        }
        const start = (decisions) => Effect.tryPromise({
            try: (signal) => session.client.start(decisions === undefined ? { signal } : { decisions, signal }),
            catch: () => runtimeFailure("The host did not confirm the runtime's start."),
        });
        const requested = yield* Effect.result(Effect.gen(function* () {
            let result = yield* start();
            if (!result.ok && result.problem._tag === "DecisionRequiredProblem") {
                const decisions = options.decide?.(result.problem);
                if (decisions !== undefined) {
                    result = yield* start(decisions);
                }
            }
            if (result.ok) {
                return result.data.id;
            }
            return yield* new RuntimeStartFailed({
                message: result.problem.detail ?? result.problem.title,
                problem: result.problem,
            });
        }));
        if (EffectResult.isSuccess(requested)) {
            runtimeId = requested.success;
        }
        else {
            const { problem } = requested.failure;
            if (problem !== null && problem.type !== "urn:marimo:problem:conflict") {
                return yield* requested.failure;
            }
            // Another client's start conflicts with this one, and a start whose answer was
            // lost may have worked. The stream says so, though perhaps after the answer.
            const joined = yield* wait(({ runtime }) => runtime?.state.status === "starting" || runtime?.state.status === "ready", Math.min(timeout, 2 * overtaken)).pipe(Effect.mapError(() => requested.failure));
            runtimeId = joined.runtime?.id;
        }
    }
    let appeared = false;
    const { runtime } = yield* wait((shown) => {
        if (!observed(shown)) {
            return false;
        }
        const status = shown.runtime?.state.status;
        const mine = shown.runtime?.id === runtimeId;
        appeared ||= mine;
        // Once the host showed the runtime, its absence says as much as its end.
        return (status === "ready" ||
            ((mine || appeared) && (status === undefined || status === "ended")));
    });
    if (runtime?.state.status !== "ready") {
        const reason = runtime?.state.status === "ended" ? runtime.state.outcome : null;
        return yield* runtimeFailure(reason?.kind === "failed" && reason.message !== null
            ? reason.message
            : "The runtime ended before it became ready.");
    }
    return runtime;
});
