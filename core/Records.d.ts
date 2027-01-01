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
import { Duration, Effect, Stream } from "effect";
import type { Scope } from "effect";
import type * as Bindings from "../protocol/extensions/bindings.js";
import type * as Guide from "../protocol/extensions/guide.js";
import type * as Syntax from "../protocol/extensions/syntax.js";
import type * as Protocol from "./Protocol.js";
/** The record each kind of object has. */
export interface Kinds {
    readonly host: Protocol.HostObject;
    readonly "mori.guide": Guide.Guide;
    readonly project: Protocol.Project;
    readonly notebook: Protocol.NotebookRecord;
    readonly cell: Protocol.Cell;
    readonly document: Protocol.Document;
    readonly analysis: Protocol.Analysis;
    readonly "mori.syntax": Syntax.Syntax;
    readonly "mori.composite": Protocol.Composite;
    readonly runtime: Protocol.Runtime;
    readonly attachment: Protocol.Attachment;
    readonly "mori.links": Protocol.Links;
    readonly "mori.binding": Bindings.Binding;
    readonly run: Protocol.Run;
    readonly execution: Protocol.Execution;
    readonly output: Protocol.Output;
    readonly console: Protocol.Console;
    readonly variable: Protocol.Variable;
    readonly input: Protocol.Input;
    readonly "mori.segment": Protocol.Segment;
}
/** A kind of object that has a record. */
export type Kind = keyof Kinds;
/** A kind whose objects can be removed. */
export type Removable = {
    [K in Kind]: `${K}.removed` extends Protocol.EventName ? K : never;
}[Kind];
/** One event as a stream sends it. */
export interface Entry {
    /** The event name, such as `cell`, `cell.removed`, `custom`, `ready`, or `reset`. */
    readonly event: Protocol.EventName;
    /** The cursor. Absent on snapshot and reset events. */
    readonly id?: string | undefined;
    /** The event's data as it is sent. Live and replayed events carry `time`. */
    readonly data: Readonly<Record<string, Protocol.Json>>;
}
/** What a write did. */
export type Change = {
    readonly _tag: "Put";
    readonly kind: Kind;
    readonly record: Kinds[Kind];
} | {
    readonly _tag: "Removed";
    readonly kind: Removable;
    readonly id: string;
} | {
    readonly _tag: "Custom";
    readonly kind: "custom";
};
/** The event of a write, with the change it made. */
export interface Written extends Entry {
    readonly id: string;
    readonly change: Change;
    /** The run the object belongs to, for the `run_id` filter. */
    readonly runId: string | null;
    /** The key of the request that caused the write. */
    readonly requestId: string | null;
}
/** Which events a stream sends. */
export interface Filter {
    /** The kinds to send. A kind also selects its removals. Defaults to every kind. */
    readonly kinds?: ReadonlySet<string> | undefined;
    /**
     * Sends only one run, its executions, and their items. No custom event belongs to a
     * run. Defaults to every run and what belongs to none.
     */
    readonly runId?: string | undefined;
}
/** How a stream opens. */
export interface OpenOptions extends Filter {
    /** The client's last cursor, when resuming. */
    readonly cursor?: string | undefined;
}
/** The records of one stream. */
export interface Records {
    /** Writes a record, which replaces the one its object had. */
    readonly put: <K extends Kind>(kind: K, record: Kinds[K], requestId?: string | null) => void;
    /**
     * Removes an object's record and every record it owns, which readers learn from the
     * one event. An object without a record is left alone, and nothing is sent.
     */
    readonly remove: (kind: Removable, id: string, requestId?: string | null) => void;
    /** Sends a custom event, which no snapshot carries. */
    readonly emit: (custom: {
        readonly type: string;
        readonly data: Protocol.Json;
    }, requestId?: string | null) => void;
    /** The current record of an object. */
    readonly get: <K extends Kind>(kind: K, id: string) => Kinds[K] | undefined;
    /** The current records of a kind, in the order their objects were first written. */
    readonly all: <K extends Kind>(kind: K) => ReadonlyArray<Kinds[K]>;
    /** The write behind each current record, an owner before what it owns. */
    readonly current: () => ReadonlyArray<Written>;
    /**
     * Opens a stream: the snapshot or what the reader missed, `ready`, then live events.
     *
     * With a cursor of this store, the reader is sent the current records, removals, and
     * custom events written after it, in order, with their original ids, times, and
     * request ids. A record written twice since then is sent once. A cursor from another
     * store, or older than a removal or custom event this store no longer keeps, sends
     * `reset` and a snapshot.
     *
     * A snapshot is every record, an owner before what it owns, and names a request only
     * while the run it caused is unfinished.
     *
     * A reader that falls behind keeps its stream. Once it took the events it holds, it is
     * sent what it missed as a resume is, each record once, or `reset` and a snapshot, and
     * another `ready`. So a burst of writes costs a slow client no more than what is current
     * when it gets there. The stream ends after {@link Records.end}.
     */
    readonly open: (options?: OpenOptions) => Effect.Effect<Stream.Stream<Entry>, never, Scope.Scope>;
    /**
     * Hands every later write to `deliver`, inside the write, until the scope closes.
     *
     * A follower sees each event at once, in order, with no queue that could fall behind,
     * so `deliver` must only record the event. A follower that throws is detached and
     * logged.
     */
    readonly follow: (deliver: (written: Written) => void) => Effect.Effect<void, never, Scope.Scope>;
    /** Ends every stream once its reader took what it holds, and any opened later. */
    readonly end: () => void;
}
/** How a store is configured. */
export interface Options {
    /** How many removals and custom events a resume can replay. Defaults to 1000. */
    readonly history?: number | undefined;
    /** How many undelivered events a reader may hold before it catches up. Defaults to 1000. */
    readonly backlog?: number | undefined;
}
/** The record a write put, when it is of `kind`. */
export declare const recordOf: <K extends Kind>(kind: K, { change }: Written) => Kinds[K] | undefined;
/**
 * Makes an empty store.
 *
 * Cursors are `<epoch>-<position>`. The epoch is random, so a cursor of another stream,
 * or from before a restart, resets instead of resuming in the wrong place.
 */
export declare const make: (options?: Options | undefined) => Effect.Effect<Records, never, never>;
/** Encodes one event as a server-sent event frame. */
export declare const frame: (entry: Entry) => string;
/** The comment a stream writes when it has been idle. */
export declare const ping = ": ping\n\n";
/** How {@link sse} encodes a stream. */
export interface SseOptions {
    /** How long a stream stays silent before it writes {@link ping}. Defaults to 15 seconds. */
    readonly pingInterval?: Duration.Input | undefined;
}
/**
 * Encodes events as a server-sent event body.
 *
 * Writes {@link ping} whenever nothing else has been written for `pingInterval`, so
 * clients and proxies can tell an idle stream from a lost one.
 */
export declare function sse(events: Stream.Stream<Entry>, options?: SseOptions): Stream.Stream<Uint8Array>;
