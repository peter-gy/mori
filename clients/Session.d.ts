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
import type { CatalogStreamEvent, NotebookClient, NotebookStreamEvent, Problem } from "./Client.js";
import { Effect, Schema } from "effect";
import type { Clock, Scope } from "effect";
import type { Execution, Run } from "./Events.js";
import type { Binding } from "../protocol/extensions/bindings.js";
import type { Composite, Links, Segment } from "../protocol/extensions/composite.js";
import type { Guide } from "../protocol/extensions/guide.js";
import * as Syntax from "../protocol/extensions/syntax.js";
import type { AnalysisOutput, AttachmentOutput, CellOutput, ConsoleOutput, DocumentOutput, HostOutput, InputOutput, JsonValueOutput, NotebookOutput, OutputOutput, ProjectOutput, RuntimeOutput, VariableOutput } from "../protocol/Schemas.js";
/** Who a notebook stream says is attached, sent as `Marimo-Attachment-*` headers. */
export interface Attachment {
    /** Such as `browser`, `cli`, or `agent`. The host defaults to `client`. */
    readonly kind?: string | undefined;
    /** A label to show people, such as `mori-auditor`. */
    readonly name?: string | undefined;
    /** An opaque identity that groups the streams of one client. */
    readonly identity?: string | undefined;
}
/** Where a host's API is and how to authenticate with it. */
export interface Connection {
    /** The API base URL, such as `http://127.0.0.1:2718/api/marimo/v1`. */
    readonly url: string | URL;
    readonly token?: string | undefined;
    /** Sent on notebook streams so other clients see who is attached. */
    readonly attachment?: Attachment | undefined;
    /** Prefix for generated `Idempotency-Key` values, enabling echo attribution. */
    readonly sessionId?: string | undefined;
    /** Sends each request. Defaults to `globalThis.fetch`. */
    readonly fetch?: typeof globalThis.fetch | undefined;
    /** Times deadlines, retries and reconnects. Defaults to the system clock. */
    readonly clock?: Clock.Clock | undefined;
}
/**
 * A client for the host whose event streams announce `attachment`.
 *
 * The headers go only on event-stream requests, which is where a host reads them, so
 * other requests stay simple for hosts that answer cross-origin.
 */
export declare function connect(connection: Connection): Client;
/** Whether a stream is receiving events. */
export type Status = "connecting" | "connected" | "closed";
declare const SessionClosed_base: Schema.Class<SessionClosed, Schema.TaggedStruct<"@mori/clients/SessionClosed", {
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** The stream stopped before the state a caller waited for arrived. */
export declare class SessionClosed extends SessionClosed_base {
}
declare const SessionTimeout_base: Schema.Class<SessionTimeout, Schema.TaggedStruct<"@mori/clients/SessionTimeout", {
    readonly timeoutMs: Schema.Number;
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** A wait on a session timed out before its predicate held. */
export declare class SessionTimeout extends SessionTimeout_base {
}
declare const RunLost_base: Schema.Class<RunLost, Schema.TaggedStruct<"@mori/clients/RunLost", {
    readonly runId: Schema.String;
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** The host no longer keeps a run a caller waited for, so nobody learns its outcome. */
export declare class RunLost extends RunLost_base {
}
/** What the catalog stream has said about the host. */
export interface CatalogState {
    /** `live` when complete and current, `replay` while a complete state catches up. */
    readonly phase: "snapshot" | "replay" | "live";
    readonly status: Status;
    readonly host: HostOutput | null;
    readonly composites: ReadonlyMap<string, typeof Composite.Type>;
    /** The agent guides the host declares, by id. */
    readonly guides: ReadonlyMap<string, Guide>;
    readonly projects: ReadonlyMap<string, ProjectOutput>;
    readonly notebooks: ReadonlyMap<string, NotebookOutput>;
    readonly runtimes: ReadonlyMap<string, RuntimeOutput>;
    readonly attachments: ReadonlyMap<string, AttachmentOutput>;
}
/**
 * A host's catalog, followed until {@link HostSession.close}.
 *
 * `ready` resolves with the first complete snapshot. Projects may still be indexing
 * then, so more notebooks can arrive afterwards.
 */
export declare class HostSession {
    #private;
    /** The client the session follows, for opening notebooks and creating them. */
    readonly client: Client;
    /** Settles with the state at the end of the first snapshot. */
    readonly ready: Promise<CatalogState>;
    constructor(client: Client);
    /** The state after the latest event, which later events leave as it is. */
    get state(): CatalogState;
    /**
     * Calls `listener` after every event, which can read the new {@link state}. Returns a
     * function that stops it.
     */
    subscribe(listener: (event: CatalogStreamEvent | null) => void): () => void;
    /**
     * Settles once `predicate` holds, or rejects when the stream stops or after `timeout` ms,
     * then with the refusal when a host behind a proxy is still out of reach.
     *
     * {@link HostSession.close} rejects every pending wait with {@link SessionClosed}.
     */
    waitFor(predicate: (state: CatalogState) => boolean, timeout?: number): Promise<CatalogState>;
    /** Follows one of the host's notebooks with the same client. */
    notebook(id: string, options?: NotebookSessionOptions): NotebookSession;
    /** Stops following the catalog. */
    close(): void;
}
/** The notebook a reference names: an id, a project-relative path, or a name. */
export declare function notebookNamed(notebooks: Iterable<NotebookOutput>, reference: string): NotebookOutput | undefined;
/** The attachments of each notebook in a catalog, by notebook id. */
export declare function attachmentsByNotebook(state: CatalogState): ReadonlyMap<string, ReadonlyArray<AttachmentOutput>>;
/** The runtime of each notebook in a catalog, by notebook id. */
export declare function runtimesByNotebook(state: CatalogState): ReadonlyMap<string, RuntimeOutput>;
/** A custom event as the notebook stream delivered it. */
export interface CustomEvent {
    /** The producer's namespaced type, such as `mori.audit.completed`. */
    readonly type: string;
    readonly data: JsonValueOutput;
    /** The `Idempotency-Key` of the request that published it, when one did. */
    readonly requestId: string | null;
    readonly time: string;
    /** The stream position it arrived at. */
    readonly cursor: string | null;
}
/** The `marimo.breakpoints` extension record delivered on a marimo notebook stream. */
export type BreakpointsRecord = Extract<NotebookStreamEvent, {
    readonly event: "marimo.breakpoints";
}>["data"]["marimo.breakpoints"];
/** The `marimo.configuration` extension record delivered on a marimo notebook stream. */
export type ConfigurationRecord = Extract<NotebookStreamEvent, {
    readonly event: "marimo.configuration";
}>["data"]["marimo.configuration"];
/** Returns the `request_id` carried by a stream event, or null when absent. */
export declare function requestIdOf(event: CatalogStreamEvent | NotebookStreamEvent): string | null;
/** Everything a notebook stream has said about one notebook. */
export interface NotebookState {
    /** The link cells of a composite notebook and the samples they hold. */
    readonly links: typeof Links.Type | null;
    /**
     * How to read and edit each cell, or null while the host has described none. The
     * session exposes a revision's record together with that revision's cells.
     */
    readonly syntax: Syntax.Syntax | null;
    /** The notebook's debugger breakpoints when served by a marimo host. */
    readonly breakpoints: BreakpointsRecord | null;
    /** The notebook's resolved configuration when served by a marimo host. */
    readonly configuration: ConfigurationRecord | null;
    /** `live` when complete and current, `replay` while a complete state catches up. */
    readonly phase: "snapshot" | "replay" | "live";
    readonly status: Status;
    readonly notebook: NotebookOutput | null;
    readonly document: DocumentOutput | null;
    readonly cells: ReadonlyMap<string, CellOutput>;
    /** The latest analysis, which can describe an earlier document. See {@link analysis}. */
    readonly analysis: AnalysisOutput | null;
    readonly runtime: RuntimeOutput | null;
    readonly attachments: ReadonlyMap<string, AttachmentOutput>;
    readonly runs: ReadonlyMap<string, Run>;
    /**
     * The run each request made or joined, by the request's `Idempotency-Key`. Several
     * commits can share a run that waited for them all. A run the runtime scheduled on its
     * own has no request, and neither does one whose events a snapshot sent after its work
     * was done.
     */
    readonly requests: ReadonlyMap<string, string>;
    readonly executions: ReadonlyMap<string, Execution>;
    /** Outputs by item id. */
    readonly outputs: ReadonlyMap<string, OutputOutput>;
    /** Inputs declared by the live runtime, keyed by binding id. */
    readonly bindings: ReadonlyMap<string, typeof Binding.Type>;
    /** The engine segments of a composite notebook's runs, by segment id. */
    readonly segments: ReadonlyMap<string, typeof Segment.Type>;
    /** Console entries by item id. */
    readonly consoles: ReadonlyMap<string, ConsoleOutput>;
    readonly variables: ReadonlyMap<string, VariableOutput>;
    readonly inputs: ReadonlyMap<string, InputOutput>;
    /** The latest custom events, oldest first. Custom events never arrive in a snapshot. */
    readonly custom: ReadonlyArray<CustomEvent>;
}
/** How a notebook session follows its stream. */
export interface NotebookSessionOptions {
    /** The event kinds to follow. Defaults to the whole notebook stream. */
    readonly kinds?: ReadonlyArray<string> | undefined;
    /** Follow the run and its executions and items. */
    readonly runId?: string | undefined;
    /** How many custom events {@link NotebookState.custom} keeps. Defaults to 200. */
    readonly customLimit?: number | undefined;
}
/**
 * One notebook's state, followed until {@link NotebookSession.close}.
 *
 * Opening the session opens the notebook's stream, which attaches this client to the
 * notebook for as long as it stays open. The notebook client also carries the
 * notebook's operations, so a caller edits and runs through `session.client`.
 */
export declare class NotebookSession {
    #private;
    readonly client: NotebookClient;
    /** Settles with the state at the end of the first snapshot. */
    readonly ready: Promise<NotebookState>;
    constructor(client: NotebookClient, options?: NotebookSessionOptions);
    /** The state after the latest event, which later events leave as it is. */
    get state(): NotebookState;
    /**
     * The id of the latest event since the snapshot ended, or null before then.
     *
     * A stream opened with this cursor, as `client.events({ cursor })` opens one, receives
     * every later change and no snapshot.
     */
    get cursor(): string | null;
    /**
     * Why the stream stopped, when it stopped on its own: `NotebookRemoved` once the host
     * removed the notebook, or the `EventUnreadable` or `StreamRefused` that ended it.
     */
    get error(): unknown;
    /**
     * Calls `listener` after every event, which can read the new {@link state}. Returns a
     * function that stops it.
     */
    subscribe(listener: (event: NotebookStreamEvent | null) => void): () => void;
    /**
     * Settles once `predicate` holds, or rejects when the stream stops or after `timeout` ms,
     * then with the refusal when a host behind a proxy is still out of reach.
     *
     * {@link NotebookSession.close} rejects every pending wait with {@link SessionClosed}.
     */
    waitFor(predicate: (state: NotebookState) => boolean, timeout?: number, signal?: AbortSignal): Promise<NotebookState>;
    /**
     * Waits until a run the host accepted has completed and returns it.
     *
     * Rejects with {@link RunLost} once the host no longer keeps the run, as when it
     * restarted or another process took its address.
     */
    settled(runId: string, timeout?: number): Promise<Run>;
    /**
     * A check of whether the host dropped a run that it had accepted by this call.
     *
     * A reply can overtake the run's own events, so a run {@link NotebookState.runs}
     * does not hold may still arrive. Once this holds, it never will. A run that nothing
     * was heard of for a second is asked for, on a stream of that run alone.
     */
    dropped(runId: string): () => boolean;
    /** Whether `event` was echoed from a mutation sent by this session's client. */
    isOwnEvent(event: NotebookStreamEvent): boolean;
    /** Closes the stream, which detaches this client from the notebook. */
    close(): void;
}
/** What an output shows, with the table and the capped text its media describes. */
export interface Shown {
    /** The media to draw, without mori's descriptions, or null when it shows nothing. */
    readonly media: OutputOutput["media"];
    /** What the output shows as data, and the inputs that lead there. */
    readonly results: Parts.Results | undefined;
    /** The table the output shows, addressed by its output and execution. */
    readonly relation: Relations.Relation | undefined;
    /** The full text behind a capped text output, addressed by its output. */
    readonly preview: Output.OutputPreview | undefined;
    /** The HTTP request and response behind the output, when an HTTP cell made it. */
    readonly exchange: Http.Exchange | undefined;
}
/**
 * Reads an output record whole: the media it shows, the table its `relation` feature
 * description names, the full text its `output` feature preview names, and the HTTP
 * exchange its `mori.http` metadata describes.
 */
export declare function shown(output: OutputOutput): Shown;
/** The tables the notebook's outputs show, by output id. */
export declare function tables(state: Pick<NotebookState, "outputs">): ReadonlyMap<string, Relations.Relation>;
/** The previews of capped text outputs, by output id. */
export declare function previews(state: Pick<NotebookState, "outputs">): ReadonlyMap<string, Output.OutputPreview>;
/** The analysis when it describes the current document, and null otherwise. */
export declare function analysis(state: NotebookState): AnalysisOutput | null;
/** The link cells when they describe the current document, and null otherwise. */
export declare function links(state: NotebookState): typeof Links.Type | null;
/** The cells in document order. Cells the order does not list yet come last. */
export declare function cells(state: Pick<NotebookState, "document" | "cells">): ReadonlyArray<CellOutput>;
/**
 * The cells of `ids` as the state shows them, each with its `etag`, for a run that is
 * refused once one of them has changed.
 *
 * A cell the state does not show is named without an `etag`, so the host runs it as it
 * is then.
 */
export declare const revisions: (state: Pick<NotebookState, "cells">, ids: Iterable<string>) => ReadonlyArray<{
    readonly id: string;
    readonly etag?: string;
}>;
/**
 * The ids of the cells a reference names: the cell with that id, else the cells with
 * that name, else the cells whose code defines a variable of that name.
 */
export declare function named(state: Pick<NotebookState, "document" | "cells" | "analysis">, reference: string): ReadonlyArray<string>;
/**
 * The language for new code. Reading existing literals can use the marimo convention,
 * but generating a Python cell requires a declaration or a marimo configuration.
 */
export declare const language: (state: Pick<NotebookState, "syntax" | "configuration">) => string | null;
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
export declare function describe(state: Pick<NotebookState, "cells" | "syntax">): ReadonlyMap<string, Syntax.Description>;
/**
 * Whether each cell names an engine of its own, as in a composite document. False while
 * the host has not said so.
 */
export declare const isComposite: ({ syntax }: Pick<NotebookState, "syntax">) => boolean;
/** The engines that the cells belong to, in the order of the cells. */
export declare const engines: (state: Pick<NotebookState, "cells" | "syntax">) => ReadonlyArray<string>;
/** The output, console, and inputs one execution produced. */
export interface Results {
    readonly output: OutputOutput | null;
    readonly console: ReadonlyArray<ConsoleOutput>;
    readonly inputs: ReadonlyArray<InputOutput>;
    readonly variables: ReadonlyArray<VariableOutput>;
}
/** What an execution produced, with console entries and inputs in `seq` order. */
export declare function results(state: NotebookState, executionId: string): Results;
/** Whether the notebook permits an operation for this client, such as `runtime.run`. */
export declare function permits(state: NotebookState, operation: string): boolean;
declare const SessionFailed_base: Schema.Class<SessionFailed, Schema.TaggedStruct<"@mori/clients/SessionFailed", {
    readonly message: Schema.String;
    readonly cause: Schema.Defect;
}>, import("effect/Cause").YieldableError>;
/**
 * A session did not show what a caller waited for.
 *
 * The `cause` says why, such as a {@link StreamRefused} with status 401 for a wrong
 * token, or a {@link SessionTimeout} for a host that does not answer.
 */
export declare class SessionFailed extends SessionFailed_base {
}
/** {@link NotebookSession.waitFor} as an effect, which answers the state. */
export declare const waitFor: (session: NotebookSession, predicate: (state: NotebookState) => boolean, options?: {
    /** How many milliseconds to wait. Defaults to 10 seconds. */
    readonly timeout?: number | undefined;
}) => Effect.Effect<NotebookState, SessionFailed, never>;
/**
 * Follows a notebook until the scope closes, and answers once its state is complete.
 *
 * @example
 * ```ts
 * const client = Session.connect({ url, token });
 * const session = yield* Session.follow(client.notebook("n1"));
 * ```
 */
export declare const follow: (client: NotebookClient, options?: {
    /** How many milliseconds the host may take to show it. Defaults to 10 seconds. */
    readonly timeout?: number | undefined;
}) => Effect.Effect<NotebookSession, SessionFailed, Scope.Scope>;
/** How a caller lets a runtime start and handles decisions the host requests. */
export interface RuntimeOptions {
    /** Start a missing runtime. Defaults to true. */
    readonly start?: boolean;
    /**
     * Wait for a ready runtime for this many milliseconds.
     *
     * Without it, a runtime the host shows `starting` or `stopping` is waited for however
     * long that takes, and the wait ends after 10 seconds without news of one.
     */
    readonly timeout?: number;
    /** Answers a decision with option ids, or leaves it to the caller by returning undefined. */
    readonly decide?: (problem: Extract<Problem, {
        type: "urn:marimo:problem:decision-required";
    }>) => Readonly<Record<string, string>> | undefined;
}
declare const RuntimeStartFailed_base: Schema.Class<RuntimeStartFailed, Schema.TaggedStruct<"@mori/clients/RuntimeStartFailed", {
    readonly message: Schema.String;
    readonly problem: Schema.NullOr<Schema.Union<readonly [Schema.Union<readonly [typeof import("../marimo/Problems.js").InvalidRequestProblem, typeof import("../marimo/Problems.js").UnauthorizedProblem, typeof import("../marimo/Problems.js").ForbiddenProblem, typeof import("../marimo/Problems.js").NotFoundProblem, typeof import("../marimo/Problems.js").MethodNotAllowedProblem, typeof import("../marimo/Problems.js").ConflictProblem, typeof import("../marimo/Problems.js").NoRuntimeProblem, typeof import("../marimo/Problems.js").DecisionRequiredProblem, typeof import("../marimo/Problems.js").PreconditionFailedProblem, typeof import("../marimo/Problems.js").InternalProblem, typeof import("../marimo/Problems.js").UnsupportedOperationProblem]>, typeof UnknownProblem]>>;
}>, import("effect/Cause").YieldableError>;
/** A runtime request was refused, or the stream could not confirm readiness. */
export declare class RuntimeStartFailed extends RuntimeStartFailed_base {
}
/**
 * Waits for a ready runtime, starting one when permitted by the caller and host.
 *
 * A missing runtime returns null when starting is disabled or unsupported. A
 * pending decision is returned as a failure unless `decide` supplies option ids. A
 * runtime that is stopping is waited out, and one that another client starts is joined. A
 * session that closed fails, whatever runtime it last showed.
 */
export declare const readyRuntime: (session: NotebookSession, options?: RuntimeOptions | undefined) => Effect.Effect<{
    readonly id: string;
    readonly notebook_id: string;
    readonly marimo_version: string | null;
    readonly created_at: string;
    readonly state: {
        readonly status: "starting";
        readonly message: string | null;
    } | {
        readonly status: "ready";
    } | {
        readonly status: "stopping";
    } | {
        readonly status: "ended";
        readonly ended_at: string;
        readonly outcome: {
            readonly kind: "stopped";
        } | {
            readonly kind: "failed";
            readonly message: string | null;
        };
    };
} | null, RuntimeStartFailed, never>;
export {};
