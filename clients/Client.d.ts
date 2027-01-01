import * as Relations from "../protocol/extensions/relations.js";
import { clientEvents, UnknownProblem } from "../protocol/Contract.js";
import { Commit, StaleBindingProblem } from "../protocol/extensions/bindings.js";
import { Solve } from "../protocol/extensions/results.js";
import { Try } from "../protocol/extensions/cells.js";
import { Configure } from "../protocol/extensions/config.js";
import * as Contract from "../protocol/Client.js";
import { Schemas } from "../protocol/Schemas.js";
import * as Sql from "../protocol/extensions/sql.js";
import { Clock, Effect, Schema } from "effect";
import * as Events from "./Events.js";
/** An event name from a newer host or extension, kept intact for forward compatibility. */
export interface UnknownEvent {
    readonly event: "unknown";
    readonly name: string;
    readonly id?: string | undefined;
    readonly data: Schema.Json;
}
export type CatalogStreamEvent = typeof clientEvents.CatalogStreamEvent.Type | UnknownEvent;
export type NotebookStreamEvent = Events.NotebookStreamEvent | UnknownEvent;
export type Problem = typeof Schemas.Problem.Type | UnknownProblem;
export type ApiClient = Effect.Success<ReturnType<typeof Contract.make>>;
export type SetConfigurationPayload = Parameters<ApiClient["marimo.configuration"]["setConfiguration"]>[0]["payload"];
export type Result<A, P = Problem> = {
    readonly ok: true;
    readonly data: A;
    readonly status: number;
    /**
     * The `Idempotency-Key` the host took the request under, which the events it caused
     * carry as `request_id`. Null for a read.
     */
    readonly requestId: string | null;
} | {
    readonly ok: false;
    readonly problem: P;
    readonly status: number;
};
export interface ClientOptions {
    readonly fetch?: typeof fetch | undefined;
    readonly token?: string | undefined;
    /** Prefix for generated `Idempotency-Key` values, enabling O(1) echo attribution. */
    readonly sessionId?: string | undefined;
    /** Times deadlines, retries and reconnects. Defaults to the system clock. */
    readonly clock?: Clock.Clock | undefined;
}
interface Mutation {
    readonly signal?: AbortSignal | undefined;
    /**
     * The `Idempotency-Key` to send the request under. A caller that outlives this client,
     * such as a page that reloads, keeps it with the request to send both again, which the
     * host answers as it did the first time. Edits, runs, saves, configurations and binding
     * commits take one. Defaults to a key of the client's own.
     */
    readonly key?: string | undefined;
    /**
     * Hears which key the request really goes out under, before it leaves. An identical
     * request that got no answer gives its key to this one, and a request that comes again
     * after this client is gone needs that key.
     */
    readonly onKey?: ((key: string) => void) | undefined;
    /**
     * The marimo session a run belongs to, sent as `Marimo-Session-Id`. The reference
     * host reads it to decide whether the run may prompt for input.
     */
    readonly runtimeSession?: string | undefined;
}
interface Follow {
    readonly kinds?: ReadonlyArray<string> | undefined;
    readonly runId?: string | undefined;
    /**
     * Resumes after this event id instead of opening with a snapshot. The host replays
     * what followed it, or sends `reset` and a fresh snapshot when it no longer can.
     */
    readonly cursor?: string | undefined;
    readonly onStatus?: ((status: "connecting" | "connected" | "closed") => void) | undefined;
    /** Called before each request for a connection. */
    readonly onRequest?: (() => void) | undefined;
    /** Called with each refusal, after which the stream may connect again or end. */
    readonly onRefused?: ((refusal: StreamRefused) => void) | undefined;
}
declare const RequestRefused_base: Schema.Class<RequestRefused, Schema.TaggedStruct<"@mori/clients/RequestRefused", {
    readonly status: Schema.Number;
    readonly problem: Schema.Union<readonly [Schema.Union<readonly [typeof import("../marimo/Problems.js").InvalidRequestProblem, typeof import("../marimo/Problems.js").UnauthorizedProblem, typeof import("../marimo/Problems.js").ForbiddenProblem, typeof import("../marimo/Problems.js").NotFoundProblem, typeof import("../marimo/Problems.js").MethodNotAllowedProblem, typeof import("../marimo/Problems.js").ConflictProblem, typeof import("../marimo/Problems.js").NoRuntimeProblem, typeof import("../marimo/Problems.js").DecisionRequiredProblem, typeof import("../marimo/Problems.js").PreconditionFailedProblem, typeof import("../marimo/Problems.js").InternalProblem, typeof import("../marimo/Problems.js").UnsupportedOperationProblem]>, typeof UnknownProblem]>;
    /** The problem's detail, or its title without one. */
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** The host answered a request with a problem and did not do what it asked for. */
export declare class RequestRefused extends RequestRefused_base {
}
declare const RequestUnanswered_base: Schema.Class<RequestUnanswered, Schema.TaggedStruct<"@mori/clients/RequestUnanswered", {
    readonly message: Schema.String;
    readonly cause: Schema.Defect;
}>, import("effect/Cause").YieldableError>;
/** A request got no answer, so the host may or may not have done what it asked for. */
export declare class RequestUnanswered extends RequestUnanswered_base {
}
/**
 * Sends a request as an effect that succeeds with the data of its answer.
 *
 * Interrupting it aborts the `signal` it gives to `send`.
 *
 * @example
 * ```ts
 * const notebook = client.notebook("n1");
 * const { id } = yield* Client.answer((signal) =>
 *   notebook.run({ cells: [{ id: "growth" }], signal }),
 * );
 * ```
 */
export declare const answer: <A>(send: (signal: AbortSignal) => Promise<Result<A>>) => Effect.Effect<A, RequestRefused | RequestUnanswered>;
declare const StreamRefused_base: Schema.Class<StreamRefused, Schema.TaggedStruct<"@mori/clients/StreamRefused", {
    readonly status: Schema.Number;
    /**
     * The problem type a host gives, such as `urn:marimo:problem:not-found`, or the code
     * a gateway gives, such as `session-required`. Null when the answer names none.
     */
    readonly reason: Schema.NullOr<Schema.String>;
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** A host refused a stream request or answered it with another media type. */
export declare class StreamRefused extends StreamRefused_base {
}
declare const EventUnreadable_base: Schema.Class<EventUnreadable, Schema.TaggedStruct<"@mori/clients/EventUnreadable", {
    /** The event's name, such as `run`, or null for an event that is too large to read. */
    readonly event: Schema.NullOr<Schema.String>;
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/**
 * The host sent an event this version knows by name but cannot read, or one that has
 * more than 64 Mi characters.
 *
 * It ends the stream, since reconnecting would bring the same event again and skipping
 * it would leave the records behind it wrong.
 */
export declare class EventUnreadable extends EventUnreadable_base {
}
declare const NotebookRemoved_base: Schema.Class<NotebookRemoved, Schema.TaggedStruct<"@mori/clients/NotebookRemoved", {
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** The host removed the notebook and ended its stream. */
export declare class NotebookRemoved extends NotebookRemoved_base {
}
/**
 * A host connection using the API URL the host advertises.
 *
 * The client owns its requests' `Idempotency-Key`s. A mutation whose outcome is
 * uncertain is sent again with the same key. Its promise rejects, or answers a 5xx, only
 * when the outcome is still unknown after about a minute. The same request sent again
 * through the same client takes that key too while nothing shows that the notebook moved
 * on, as `Mutations` describes.
 */
export declare class Client {
    #private;
    /** Session prefix carried by every generated `Idempotency-Key` from this client. */
    readonly sessionId: string;
    constructor(url: string | URL, options?: ClientOptions);
    /** Whether `requestId` matches an `Idempotency-Key` generated by this client. */
    isOwnRequest(requestId: string | null | undefined): boolean;
    events(options?: Follow): {
        close: () => void;
        /**
         * Calls `onEvent` with each event until the stream ends for good, then `onEnd` once.
         *
         * A lost connection, or a host that a proxy cannot reach, is retried without an end.
         * {@link NotebookRemoved} is the end of a removed notebook's stream,
         * {@link EventUnreadable} and {@link StreamRefused} are failures, and closing the
         * stream ends it with no error.
         */
        subscribe(onEvent: (event: {
            readonly data: {
                readonly [x: string]: never;
            };
            readonly event: "reset";
            readonly id?: string;
        } | {
            readonly event: "ready";
            readonly id: string;
            readonly data: {
                readonly [x: string]: never;
            };
        } | {
            readonly data: {
                readonly host: {
                    readonly operations: readonly string[];
                };
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "host";
            readonly id?: string;
        } | {
            readonly data: {
                readonly project: {
                    readonly id: string & import("effect/Brand").Brand<"ProjectId">;
                    readonly name: string;
                    readonly root: string | null;
                    readonly status: "indexing" | "indexed" | "partial";
                    readonly message: string | null;
                    readonly operations: readonly string[];
                };
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "project";
            readonly id?: string;
        } | {
            readonly data: {
                readonly notebook: {
                    readonly id: string & import("effect/Brand").Brand<"NotebookId">;
                    readonly project_id: string & import("effect/Brand").Brand<"ProjectId">;
                    readonly path: string | null;
                    readonly name: string;
                    readonly operations: readonly string[];
                    readonly modified_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                };
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "notebook";
            readonly id?: string;
        } | {
            readonly data: {
                readonly runtime: {
                    readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
                    readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                    readonly marimo_version: string | null;
                    readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
                    readonly state: {
                        readonly status: "starting";
                        readonly message: string | null;
                    } | {
                        readonly status: "ready";
                    } | {
                        readonly status: "stopping";
                    } | {
                        readonly status: "ended";
                        readonly ended_at: string & import("effect/Brand").Brand<"Timestamp">;
                        readonly outcome: {
                            readonly kind: "stopped";
                        } | {
                            readonly kind: "failed";
                            readonly message: string | null;
                        };
                    };
                };
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "runtime";
            readonly id?: string;
        } | {
            readonly data: {
                readonly attachment: {
                    readonly id: string & import("effect/Brand").Brand<"AttachmentId">;
                    readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                    readonly identity: string | null;
                    readonly kind: string;
                    readonly name: string | null;
                    readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "attachment";
            readonly id?: string;
        } | {
            readonly data: {
                readonly id: string & import("effect/Brand").Brand<"ProjectId">;
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "project.removed";
            readonly id?: string;
        } | {
            readonly data: {
                readonly id: string & import("effect/Brand").Brand<"NotebookId">;
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "notebook.removed";
            readonly id?: string;
        } | {
            readonly data: {
                readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "runtime.removed";
            readonly id?: string;
        } | {
            readonly data: {
                readonly id: string & import("effect/Brand").Brand<"AttachmentId">;
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "attachment.removed";
            readonly id?: string;
        } | {
            readonly data: {
                readonly "mori.composite": {
                    readonly id: string & import("effect/Brand").Brand<"NotebookId">;
                    readonly document_etag: string & import("effect/Brand").Brand<"Etag">;
                    readonly engines: readonly string[];
                };
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "mori.composite";
            readonly id?: string;
        } | {
            readonly data: {
                readonly "mori.guide": {
                    readonly id: string;
                    readonly source: string;
                    readonly title: string;
                    readonly body: string;
                    readonly layer: "host";
                    readonly engines: readonly string[] | null;
                } | {
                    readonly id: string;
                    readonly source: string;
                    readonly title: string;
                    readonly body: string;
                    readonly layer: "project";
                    readonly project_id: string & import("effect/Brand").Brand<"ProjectId">;
                };
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "mori.guide";
            readonly id?: string;
        } | {
            readonly data: {
                readonly id: string & import("effect/Brand").Brand<"NotebookId">;
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "mori.composite.removed";
            readonly id?: string;
        } | {
            readonly data: {
                readonly id: string;
                readonly request_id?: string;
                readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
            };
            readonly event: "mori.guide.removed";
            readonly id?: string;
        } | UnknownEvent) => void, onEnd: (error?: unknown) => void): void;
    };
    createNotebook(payload: typeof Schemas.CreateNotebookRequest.Encoded, options?: Mutation): Promise<Result<{
        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly project_id: string & import("effect/Brand").Brand<"ProjectId">;
        readonly path: string | null;
        readonly name: string;
        readonly operations: readonly string[];
        readonly modified_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
    }, Problem>>;
    /** Lists the file types a project imports and the largest file it accepts. */
    fileFormats(projectId: string, options?: Mutation): Promise<Result<{
        readonly formats: readonly {
            readonly extension: string;
            readonly label: string;
        }[];
        readonly max_bytes: number;
    }, Problem>>;
    /** Lists the project data notebooks available for SQL joins. */
    sqlSources(projectId: string, options?: Mutation): Promise<Result<readonly {
        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly name: string;
        readonly path: string | null;
        readonly dialect: "duckdb" | "sqlite";
        readonly mode: "snapshot" | "database";
    }[], Problem>>;
    /** Creates a scratch SQL notebook over two admitted data notebooks. */
    sqlJoin(projectId: string, left: string, right: string, options?: Mutation): Promise<Result<{
        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly project_id: string & import("effect/Brand").Brand<"ProjectId">;
        readonly path: string | null;
        readonly name: string;
        readonly operations: readonly string[];
        readonly modified_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
    }, Problem>>;
    /** Sends a supported data file to an import-enabled project. */
    importFile(projectId: string, filename: string, bytes: Uint8Array, options?: Mutation): Promise<Result<{
        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly project_id: string & import("effect/Brand").Brand<"ProjectId">;
        readonly path: string | null;
        readonly name: string;
        readonly operations: readonly string[];
        readonly modified_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
    }, Problem>>;
    notebook(id: string): {
        id: string;
        sessionId: string;
        isOwnRequest: (requestId: string | null | undefined) => boolean;
        events: (options?: Follow) => {
            close: () => void;
            /**
             * Calls `onEvent` with each event until the stream ends for good, then `onEnd` once.
             *
             * A lost connection, or a host that a proxy cannot reach, is retried without an end.
             * {@link NotebookRemoved} is the end of a removed notebook's stream,
             * {@link EventUnreadable} and {@link StreamRefused} are failures, and closing the
             * stream ends it with no error.
             */
            subscribe(onEvent: (event: {
                readonly data: {
                    readonly custom: {
                        readonly type: string;
                        readonly data: Schema.Json;
                    };
                    readonly time: string & import("effect/Brand").Brand<"Timestamp">;
                    readonly request_id?: string;
                };
                readonly event: "custom";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly [x: string]: never;
                };
                readonly event: "reset";
                readonly id?: string;
            } | {
                readonly event: "ready";
                readonly id: string;
                readonly data: {
                    readonly [x: string]: never;
                };
            } | {
                readonly data: {
                    readonly notebook: {
                        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly project_id: string & import("effect/Brand").Brand<"ProjectId">;
                        readonly path: string | null;
                        readonly name: string;
                        readonly operations: readonly string[];
                        readonly modified_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "notebook";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly document: {
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                        readonly app_config: {
                            readonly [x: string]: Schema.Json;
                        };
                        readonly etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
                        readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly version: number;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "document";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly cell: {
                        readonly id: string & import("effect/Brand").Brand<"CellId">;
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly code: string | null;
                        readonly name: string;
                        readonly config: {
                            readonly column: number | null;
                            readonly disabled: boolean;
                            readonly hide_code: boolean;
                            readonly expand_output: boolean;
                        };
                        readonly etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
                        readonly version: number;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "cell";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly runtime: {
                        readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly marimo_version: string | null;
                        readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
                        readonly state: {
                            readonly status: "starting";
                            readonly message: string | null;
                        } | {
                            readonly status: "ready";
                        } | {
                            readonly status: "stopping";
                        } | {
                            readonly status: "ended";
                            readonly ended_at: string & import("effect/Brand").Brand<"Timestamp">;
                            readonly outcome: {
                                readonly kind: "stopped";
                            } | {
                                readonly kind: "failed";
                                readonly message: string | null;
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "runtime";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly attachment: {
                        readonly id: string & import("effect/Brand").Brand<"AttachmentId">;
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly identity: string | null;
                        readonly kind: string;
                        readonly name: string | null;
                        readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "attachment";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly run: {
                        readonly id: string & import("effect/Brand").Brand<"RunId">;
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
                        readonly origin: {
                            readonly kind: "cells";
                            readonly cell_ids: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                        } | {
                            readonly kind: "code";
                            readonly code: string;
                        } | {
                            readonly kind: "runtime";
                        };
                        readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
                        readonly state: {
                            readonly status: "queued";
                        } | {
                            readonly status: "running";
                            readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
                        } | {
                            readonly status: "completed";
                            readonly started_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                            readonly completed_at: string & import("effect/Brand").Brand<"Timestamp">;
                            readonly outcome: {
                                readonly kind: "succeeded";
                            } | {
                                readonly kind: "failed";
                                readonly message: string | null;
                            } | {
                                readonly kind: "cancelled";
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "run";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly execution: {
                        readonly id: string & import("effect/Brand").Brand<"ExecutionId">;
                        readonly run_id: (string & import("effect/Brand").Brand<"RunId">) | null;
                        readonly runtime_id: (string & import("effect/Brand").Brand<"RuntimeId">) | null;
                        readonly caused_by_id: (string & import("effect/Brand").Brand<"ExecutionId">) | null;
                        readonly cell_id: (string & import("effect/Brand").Brand<"CellId">) | null;
                        readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
                        readonly created_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                        readonly state: {
                            readonly status: "queued";
                        } | {
                            readonly status: "running";
                            readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
                        } | {
                            readonly status: "completed";
                            readonly started_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                            readonly completed_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                            readonly outcome: {
                                readonly kind: "succeeded";
                            } | {
                                readonly kind: "failed";
                                readonly error: {
                                    readonly kind: string;
                                    readonly message: string;
                                    readonly source: string | null;
                                    readonly severity: "error" | "warning" | "information" | "hint";
                                    readonly range: {
                                        readonly start: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                        readonly end: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                    } | null;
                                    readonly name: string | null;
                                    readonly traceback: {
                                        readonly mimetype: string;
                                        readonly data: string;
                                    } | null;
                                    readonly related: readonly {
                                        readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
                                        readonly range: {
                                            readonly start: {
                                                readonly line: number;
                                                readonly character: number;
                                            };
                                            readonly end: {
                                                readonly line: number;
                                                readonly character: number;
                                            };
                                        } | null;
                                        readonly message: string;
                                    }[];
                                };
                            } | {
                                readonly kind: "cancelled";
                            } | {
                                readonly kind: "skipped";
                                readonly reason: string;
                                readonly message: string;
                                readonly related: readonly {
                                    readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
                                    readonly range: {
                                        readonly start: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                        readonly end: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                    } | null;
                                    readonly message: string;
                                }[];
                            };
                            readonly depends_on: {
                                readonly [x: string]: {
                                    readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                                    readonly update: number;
                                } | null;
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "execution";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly output: {
                        readonly id: string & import("effect/Brand").Brand<"ItemId">;
                        readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                        readonly media: {
                            readonly mimetype: string;
                            readonly data: string;
                        } | null;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "output";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly console: {
                        readonly id: string & import("effect/Brand").Brand<"ItemId">;
                        readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                        readonly seq: number;
                        readonly content: {
                            readonly kind: "text";
                            readonly stream: "stdout" | "stderr";
                            readonly text: string;
                        } | {
                            readonly kind: "media";
                            readonly media: {
                                readonly mimetype: string;
                                readonly data: string;
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "console";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly input: {
                        readonly id: string & import("effect/Brand").Brand<"ItemId">;
                        readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                        readonly seq: number;
                        readonly prompt: string;
                        readonly password: boolean;
                        readonly status: "pending" | "cancelled" | "answered";
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "input";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly variable: {
                        readonly id: string & import("effect/Brand").Brand<"ItemId">;
                        readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                        readonly name: string;
                        readonly revision: {
                            readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                            readonly update: number;
                        };
                        readonly type: string | null;
                        readonly preview: string | null;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "variable";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"NotebookId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "notebook.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"CellId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "cell.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "runtime.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"AttachmentId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "attachment.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"RunId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "run.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"ExecutionId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "execution.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"ItemId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "console.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string & import("effect/Brand").Brand<"ItemId">;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "variable.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly "mori.binding": {
                        readonly value: Schema.Json;
                        readonly revision: number;
                        readonly id: string;
                        readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
                        readonly control: {
                            readonly kind: "number";
                            readonly min: number;
                            readonly max: number;
                            readonly step: number;
                            readonly continuous?: true;
                        } | {
                            readonly kind: "boolean";
                        } | {
                            readonly kind: "text";
                        } | {
                            readonly kind: "json";
                        };
                        readonly label?: string;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "mori.binding";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly "mori.links": {
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly document_etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly host_id: string;
                        readonly links: {
                            readonly [x: string]: {
                                readonly locator: string;
                                readonly grant: string | null;
                                readonly notebook: {
                                    readonly id: string & import("effect/Brand").Brand<"NotebookId">;
                                    readonly name: string;
                                    readonly path: string;
                                } | null;
                                readonly status: "disconnected" | "resolving" | "resolved" | "unresolved" | "ambiguous" | "cyclic";
                                readonly message: string | null;
                                readonly names: {
                                    readonly [x: string]: {
                                        readonly source: string;
                                        readonly state: "held" | "pending" | "unbound" | "disconnected" | "ended";
                                        readonly freshness: "unbound" | "current" | "outdated" | "unknown";
                                        readonly samples: readonly {
                                            readonly local_revision: {
                                                readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                                                readonly update: number;
                                            };
                                            readonly source_revision: {
                                                readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                                                readonly update: number;
                                            };
                                            readonly digest: string;
                                            readonly capture: "sample" | "snapshot";
                                            readonly captured_at: string & import("effect/Brand").Brand<"Timestamp">;
                                            readonly ancestry: readonly {
                                                readonly host_id: string | null;
                                                readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                                                readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
                                                readonly name: string;
                                                readonly locator: string;
                                            }[];
                                            readonly depth: number;
                                        }[];
                                    };
                                };
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "mori.links";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly "mori.segment": {
                        readonly id: string;
                        readonly run_id: string & import("effect/Brand").Brand<"RunId">;
                        readonly engine: string | null;
                        readonly execution_ids: readonly (string & import("effect/Brand").Brand<"ExecutionId">)[];
                        readonly inputs: readonly {
                            readonly name: string;
                            readonly revision: {
                                readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                                readonly update: number;
                            };
                            readonly digest: string;
                            readonly encoding: "json" | "arrow";
                            readonly bytes: number;
                            readonly capture_ms: number | null;
                            readonly materialize_ms: number | null;
                        }[];
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "mori.segment";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly "mori.syntax": {
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly document_etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly engine: string | null;
                        readonly language: string;
                        readonly cells: {
                            readonly [x: string]: {
                                readonly sql: {
                                    readonly range: {
                                        readonly start: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                        readonly end: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                    };
                                    readonly quoted: {
                                        readonly quote: string;
                                        readonly escapes: boolean;
                                        readonly braces: boolean;
                                    } | null;
                                } | null;
                                readonly etag: string & import("effect/Brand").Brand<"Etag">;
                                readonly engine: string | null;
                                readonly language: string;
                                readonly parameters: readonly {
                                    readonly name: string;
                                    readonly range: {
                                        readonly start: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                        readonly end: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                    };
                                    readonly literal: {
                                        readonly kind: "number";
                                        readonly value: number;
                                        readonly integer: boolean;
                                    } | {
                                        readonly kind: "boolean";
                                        readonly value: boolean;
                                        readonly spelling: readonly [string, string];
                                    } | {
                                        readonly kind: "text";
                                        readonly value: string;
                                        readonly quote: "\"" | "'";
                                    };
                                }[];
                                readonly manual: boolean;
                                readonly reversible?: boolean;
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "mori.syntax";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly analysis: {
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly document_etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly cells: {
                            readonly [x: string]: {
                                readonly defs: readonly string[];
                                readonly refs: readonly string[];
                                readonly diagnostics: readonly {
                                    readonly source: string;
                                    readonly kind: string;
                                    readonly severity: "error" | "warning" | "information" | "hint";
                                    readonly message: string;
                                    readonly range: {
                                        readonly start: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                        readonly end: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                    } | null;
                                    readonly related: readonly {
                                        readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
                                        readonly range: {
                                            readonly start: {
                                                readonly line: number;
                                                readonly character: number;
                                            };
                                            readonly end: {
                                                readonly line: number;
                                                readonly character: number;
                                            };
                                        } | null;
                                        readonly message: string;
                                    }[];
                                }[];
                                readonly parents?: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "analysis";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly "marimo.configuration": {
                        readonly effective_config: {
                            readonly [x: string]: Schema.Json;
                        };
                        readonly source_values: {
                            readonly [x: string]: {
                                readonly [x: string]: Schema.Json;
                            };
                        };
                        readonly sources: readonly {
                            readonly id: string;
                            readonly label: string;
                            readonly writable: boolean;
                        }[];
                        readonly provenance: readonly {
                            readonly path: readonly string[];
                            readonly source_id: string;
                        }[];
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "marimo.configuration";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly "marimo.breakpoints": {
                        readonly cells: {
                            readonly [x: string & import("effect/Brand").Brand<"CellId">]: readonly number[];
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "marimo.breakpoints";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "mori.binding.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly id: string;
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "mori.segment.removed";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly run: {
                        readonly origin: {
                            readonly kind: "unknown";
                            readonly name: string;
                        } | {
                            readonly kind: "cells";
                            readonly cell_ids: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                        } | {
                            readonly kind: "code";
                            readonly code: string;
                        } | {
                            readonly kind: "runtime";
                        };
                        readonly id: string & import("effect/Brand").Brand<"RunId">;
                        readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                        readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
                        readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
                        readonly state: {
                            readonly status: "queued";
                        } | {
                            readonly status: "running";
                            readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
                        } | {
                            readonly status: "completed";
                            readonly started_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                            readonly completed_at: string & import("effect/Brand").Brand<"Timestamp">;
                            readonly outcome: {
                                readonly kind: "succeeded";
                            } | {
                                readonly kind: "failed";
                                readonly message: string | null;
                            } | {
                                readonly kind: "cancelled";
                            };
                        };
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "run";
                readonly id?: string;
            } | {
                readonly data: {
                    readonly execution: {
                        readonly state: {
                            readonly status: "queued";
                        } | {
                            readonly status: "running";
                            readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
                        } | {
                            readonly outcome: {
                                readonly kind: "unknown";
                                readonly name: string;
                            } | {
                                readonly kind: "succeeded";
                            } | {
                                readonly kind: "failed";
                                readonly error: {
                                    readonly kind: string;
                                    readonly message: string;
                                    readonly source: string | null;
                                    readonly severity: "error" | "warning" | "information" | "hint";
                                    readonly range: {
                                        readonly start: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                        readonly end: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                    } | null;
                                    readonly name: string | null;
                                    readonly traceback: {
                                        readonly mimetype: string;
                                        readonly data: string;
                                    } | null;
                                    readonly related: readonly {
                                        readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
                                        readonly range: {
                                            readonly start: {
                                                readonly line: number;
                                                readonly character: number;
                                            };
                                            readonly end: {
                                                readonly line: number;
                                                readonly character: number;
                                            };
                                        } | null;
                                        readonly message: string;
                                    }[];
                                };
                            } | {
                                readonly kind: "cancelled";
                            } | {
                                readonly kind: "skipped";
                                readonly reason: string;
                                readonly message: string;
                                readonly related: readonly {
                                    readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
                                    readonly range: {
                                        readonly start: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                        readonly end: {
                                            readonly line: number;
                                            readonly character: number;
                                        };
                                    } | null;
                                    readonly message: string;
                                }[];
                            };
                            readonly status: "completed";
                            readonly started_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                            readonly completed_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                            readonly depends_on: {
                                readonly [x: string]: {
                                    readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
                                    readonly update: number;
                                } | null;
                            };
                        };
                        readonly id: string & import("effect/Brand").Brand<"ExecutionId">;
                        readonly run_id: (string & import("effect/Brand").Brand<"RunId">) | null;
                        readonly runtime_id: (string & import("effect/Brand").Brand<"RuntimeId">) | null;
                        readonly caused_by_id: (string & import("effect/Brand").Brand<"ExecutionId">) | null;
                        readonly cell_id: (string & import("effect/Brand").Brand<"CellId">) | null;
                        readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
                        readonly created_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                    };
                    readonly request_id?: string;
                    readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
                };
                readonly event: "execution";
                readonly id?: string;
            } | UnknownEvent) => void, onEnd: (error?: unknown) => void): void;
        };
        querySqlCatalog: (payload: typeof Sql.CatalogQuery.Encoded) => Effect.Effect<{
            readonly rows: readonly (readonly (string | null)[])[];
            readonly kind: "page";
            readonly offset: number;
            readonly total: number;
            readonly encoding?: "json";
        } | {
            readonly column: number;
            readonly kind: "profile";
            readonly total: number;
            readonly distinct: number;
            readonly nulls: number;
            readonly min: string | null;
            readonly max: string | null;
            readonly top: readonly {
                readonly value: string;
                readonly count: number;
            }[];
            readonly bins?: readonly {
                readonly low: string;
                readonly high: string;
                readonly count: number;
            }[];
        }, import("../marimo/Problems.js").InvalidRequestProblem | import("../marimo/Problems.js").ForbiddenProblem | import("../marimo/Problems.js").NotFoundProblem | import("../marimo/Problems.js").InternalProblem | import("../marimo/Problems.js").UnsupportedOperationProblem | Sql.StaleCatalogRelationProblem | UnknownProblem | Schema.SchemaError | import("effect/http/HttpClientError").HttpClientError, never>;
        previewSqlDraft: (code: string, options?: Mutation) => Promise<Result<{
            readonly mimetype: string;
            readonly data: string;
        }, Problem>>;
        sqlCatalog: (options?: Mutation) => Promise<Result<{
            readonly dialect: string;
            readonly version: string;
            readonly schemas: readonly string[];
            readonly relations: readonly {
                readonly name: string;
                readonly columns: readonly {
                    readonly type: string;
                    readonly name: string;
                    readonly required?: boolean;
                    readonly primary?: boolean;
                    readonly foreign?: string;
                }[];
                readonly kind: "table" | "view";
                readonly cell: {
                    readonly id: string & import("effect/Brand").Brand<"CellId">;
                    readonly etag: string & import("effect/Brand").Brand<"Etag">;
                } | null;
                readonly schema: string;
                readonly reference: string;
                readonly definition: string;
                readonly revision?: string & import("effect/Brand").Brand<"MoriSqlCatalogRevision">;
            }[];
        }, Problem>>;
        edit: (changes: (typeof Schemas.EditRequest.Encoded)["changes"], options?: Mutation) => Promise<Result<{
            readonly document: {
                readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                readonly app_config: {
                    readonly [x: string]: Schema.Json;
                };
                readonly etag: string & import("effect/Brand").Brand<"Etag">;
                readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
                readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
                readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
                readonly version: number;
            };
            readonly cells: {
                readonly [x: string]: {
                    readonly etag: string & import("effect/Brand").Brand<"Etag">;
                    readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
                    readonly version: number;
                } | null;
            };
        }, Problem>>;
        run: ({ cells, ...options }: typeof Schemas.RunRequest.Encoded & Mutation) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"RunId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly origin: {
                readonly kind: "cells";
                readonly cell_ids: readonly (string & import("effect/Brand").Brand<"CellId">)[];
            } | {
                readonly kind: "code";
                readonly code: string;
            } | {
                readonly kind: "runtime";
            };
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "queued";
            } | {
                readonly status: "running";
                readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
            } | {
                readonly status: "completed";
                readonly started_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                readonly completed_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "succeeded";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                } | {
                    readonly kind: "cancelled";
                };
            };
        }, Problem>>;
        start: (options?: Mutation & typeof Schemas.StartRuntimeRequest.Encoded) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly marimo_version: string | null;
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "starting";
                readonly message: string | null;
            } | {
                readonly status: "ready";
            } | {
                readonly status: "stopping";
            } | {
                readonly status: "ended";
                readonly ended_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "stopped";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                };
            };
        } | {
            readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly marimo_version: string | null;
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "starting";
                readonly message: string | null;
            } | {
                readonly status: "ready";
            } | {
                readonly status: "stopping";
            } | {
                readonly status: "ended";
                readonly ended_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "stopped";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                };
            };
        }, Problem>>;
        delete: (options?: Mutation) => Promise<Result<void, Problem>>;
        open: (options?: Mutation) => Promise<Result<{
            readonly url: string;
        }, Problem>>;
        update: (payload: typeof Schemas.UpdateNotebookRequest.Encoded, options?: Mutation) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly project_id: string & import("effect/Brand").Brand<"ProjectId">;
            readonly path: string | null;
            readonly name: string;
            readonly operations: readonly string[];
            readonly modified_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
        }, Problem>>;
        stop: (options?: Mutation) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly marimo_version: string | null;
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "starting";
                readonly message: string | null;
            } | {
                readonly status: "ready";
            } | {
                readonly status: "stopping";
            } | {
                readonly status: "ended";
                readonly ended_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "stopped";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                };
            };
        }, Problem>>;
        restart: (options?: Mutation) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly marimo_version: string | null;
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "starting";
                readonly message: string | null;
            } | {
                readonly status: "ready";
            } | {
                readonly status: "stopping";
            } | {
                readonly status: "ended";
                readonly ended_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "stopped";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                };
            };
        }, Problem>>;
        cancel: (options: Mutation & {
            runId: string;
        }) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"RunId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly origin: {
                readonly kind: "cells";
                readonly cell_ids: readonly (string & import("effect/Brand").Brand<"CellId">)[];
            } | {
                readonly kind: "code";
                readonly code: string;
            } | {
                readonly kind: "runtime";
            };
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "queued";
            } | {
                readonly status: "running";
                readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
            } | {
                readonly status: "completed";
                readonly started_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                readonly completed_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "succeeded";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                } | {
                    readonly kind: "cancelled";
                };
            };
        }, Problem>>;
        interrupt: (options?: Mutation) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly marimo_version: string | null;
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "starting";
                readonly message: string | null;
            } | {
                readonly status: "ready";
            } | {
                readonly status: "stopping";
            } | {
                readonly status: "ended";
                readonly ended_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "stopped";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                };
            };
        }, Problem>>;
        input: (inputId: string, payload: typeof Schemas.InputReplyRequest.Type, options?: Mutation) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"ItemId">;
            readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
            readonly seq: number;
            readonly prompt: string;
            readonly password: boolean;
            readonly status: "pending" | "cancelled" | "answered";
        }, Problem>>;
        save: (options?: Mutation & typeof Schemas.SaveRequest.Encoded & {
            ifMatch?: string;
        }) => Promise<Result<{
            readonly document: {
                readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                readonly app_config: {
                    readonly [x: string]: Schema.Json;
                };
                readonly etag: string & import("effect/Brand").Brand<"Etag">;
                readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
                readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
                readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
                readonly version: number;
            };
            readonly cells: {
                readonly [x: string]: {
                    readonly etag: string & import("effect/Brand").Brand<"Etag">;
                    readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
                    readonly version: number;
                } | null;
            };
        }, Problem>>;
        emit: (payload: typeof Schemas.EmitRequest.Type, options?: Mutation) => Promise<Result<void, Problem>>;
        execute: ({ code, ...options }: Mutation & {
            code: string;
        }) => Promise<Result<{
            readonly id: string & import("effect/Brand").Brand<"RunId">;
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly origin: {
                readonly kind: "cells";
                readonly cell_ids: readonly (string & import("effect/Brand").Brand<"CellId">)[];
            } | {
                readonly kind: "code";
                readonly code: string;
            } | {
                readonly kind: "runtime";
            };
            readonly created_at: string & import("effect/Brand").Brand<"Timestamp">;
            readonly state: {
                readonly status: "queued";
            } | {
                readonly status: "running";
                readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
            } | {
                readonly status: "completed";
                readonly started_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
                readonly completed_at: string & import("effect/Brand").Brand<"Timestamp">;
                readonly outcome: {
                    readonly kind: "succeeded";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                } | {
                    readonly kind: "cancelled";
                };
            };
        }, Problem>>;
        configure: (payload: typeof Configure.Encoded, options?: Mutation) => Promise<Result<{
            readonly document: {
                readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                readonly app_config: {
                    readonly [x: string]: Schema.Json;
                };
                readonly etag: string & import("effect/Brand").Brand<"Etag">;
                readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
                readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
                readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
                readonly version: number;
            };
            readonly cells: {
                readonly [x: string]: {
                    readonly etag: string & import("effect/Brand").Brand<"Etag">;
                    readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
                    readonly version: number;
                } | null;
            };
        }, Problem>>;
        replaceBreakpoints: (cells: Readonly<Record<string, ReadonlyArray<number>>>, options?: Mutation) => Promise<Result<{
            readonly cells: {
                readonly [x: string & import("effect/Brand").Brand<"CellId">]: readonly number[];
            };
        }, Problem>>;
        setConfiguration: (payload: SetConfigurationPayload, options?: Mutation) => Promise<Result<{
            readonly effective_config: {
                readonly [x: string]: Schema.Json;
            };
            readonly source_values: {
                readonly [x: string]: {
                    readonly [x: string]: Schema.Json;
                };
            };
            readonly sources: readonly {
                readonly id: string;
                readonly label: string;
                readonly writable: boolean;
            }[];
            readonly provenance: readonly {
                readonly path: readonly string[];
                readonly source_id: string;
            }[];
        }, Problem>>;
        commitBinding: (id: string, payload: typeof Commit.Encoded, options?: Mutation) => Promise<Result<{
            readonly value: Schema.Json;
            readonly revision: number;
            readonly id: string;
            readonly runtime_id: string & import("effect/Brand").Brand<"RuntimeId">;
            readonly control: {
                readonly kind: "number";
                readonly min: number;
                readonly max: number;
                readonly step: number;
                readonly continuous?: true;
            } | {
                readonly kind: "boolean";
            } | {
                readonly kind: "text";
            } | {
                readonly kind: "json";
            };
            readonly label?: string;
        }, StaleBindingProblem | Problem>>;
        try: (id: string, payload: typeof Try.Encoded, options?: Mutation) => Promise<Result<{
            readonly kind: "accepted";
            readonly edit: {
                readonly document: {
                    readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
                    readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
                    readonly app_config: {
                        readonly [x: string]: Schema.Json;
                    };
                    readonly etag: string & import("effect/Brand").Brand<"Etag">;
                    readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
                    readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
                    readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
                    readonly version: number;
                };
                readonly cells: {
                    readonly [x: string]: {
                        readonly etag: string & import("effect/Brand").Brand<"Etag">;
                        readonly code_fingerprint: string & import("effect/Brand").Brand<"CodeFingerprint">;
                        readonly version: number;
                    } | null;
                };
            };
            readonly run_id: (string & import("effect/Brand").Brand<"RunId">) | null;
        } | {
            readonly kind: "refused";
            readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
            readonly error: {
                readonly source: string;
                readonly kind: string;
                readonly severity: "error" | "warning" | "information" | "hint";
                readonly message: string;
                readonly range: {
                    readonly start: {
                        readonly line: number;
                        readonly character: number;
                    };
                    readonly end: {
                        readonly line: number;
                        readonly character: number;
                    };
                } | null;
                readonly related: readonly {
                    readonly cell_id: string & import("effect/Brand").Brand<"CellId">;
                    readonly range: {
                        readonly start: {
                            readonly line: number;
                            readonly character: number;
                        };
                        readonly end: {
                            readonly line: number;
                            readonly character: number;
                        };
                    } | null;
                    readonly message: string;
                }[];
            };
        } | {
            readonly kind: "stopped";
            readonly by: "interrupt" | "newer-try" | "other-work";
        }, Problem>>;
        solve: (payload: typeof Solve.Encoded) => Effect.Effect<{
            readonly input: string;
            readonly value: number;
            readonly result: number;
            readonly text: string;
            readonly kind: "found";
        } | {
            readonly input: string;
            readonly value: number;
            readonly result: number;
            readonly text: string;
            readonly kind: "closest" | "most" | "least";
            readonly shown: "proven" | "tried" | "rushed";
        } | {
            readonly kind: "unrelated";
            readonly input: string;
            readonly shown: "proven" | "tried" | "rushed";
        } | {
            readonly kind: "refused";
            readonly reason: "outdated" | "no-number" | "no-input" | "several-inputs" | "fails" | "too-long" | "varies";
            readonly message: string;
            readonly inputs: readonly string[];
        } | {
            readonly kind: "stopped";
        }, import("../marimo/Problems.js").InvalidRequestProblem | import("../marimo/Problems.js").ForbiddenProblem | import("../marimo/Problems.js").NotFoundProblem | import("../marimo/Problems.js").InternalProblem | import("../marimo/Problems.js").UnsupportedOperationProblem | import("../marimo/Problems.js").ConflictProblem | import("../marimo/Problems.js").NoRuntimeProblem | import("../marimo/Problems.js").PreconditionFailedProblem | UnknownProblem | Schema.SchemaError | import("effect/http/HttpClientError").HttpClientError, never>;
        queryRelation: (execution: string, revision: string, query: Relations.Query) => Effect.Effect<{
            readonly rows: readonly (readonly (string | null)[])[];
            readonly kind: "page";
            readonly offset: number;
            readonly total: number;
            readonly encoding?: "json";
        } | {
            readonly column: number;
            readonly kind: "profile";
            readonly total: number;
            readonly distinct: number;
            readonly nulls: number;
            readonly min: string | null;
            readonly max: string | null;
            readonly top: readonly {
                readonly value: string;
                readonly count: number;
            }[];
            readonly bins?: readonly {
                readonly low: string;
                readonly high: string;
                readonly count: number;
            }[];
        }, import("../marimo/Problems.js").InvalidRequestProblem | import("../marimo/Problems.js").ForbiddenProblem | import("../marimo/Problems.js").NotFoundProblem | import("../marimo/Problems.js").InternalProblem | import("../marimo/Problems.js").UnsupportedOperationProblem | Relations.StaleRelationProblem | UnknownProblem | Schema.SchemaError | import("effect/http/HttpClientError").HttpClientError, never>;
        exportRelation: (execution: string, revision: string, format: Relations.ExportFormat, selection: Relations.ExportSelection) => Effect.Effect<Response, UnknownProblem | Schema.SchemaError | import("effect/http/HttpClientError").HttpClientError, never>;
        readOutput: (id: string, revision: string) => Effect.Effect<string, import("../marimo/Problems.js").InvalidRequestProblem | import("../marimo/Problems.js").ForbiddenProblem | import("../marimo/Problems.js").NotFoundProblem | import("../marimo/Problems.js").InternalProblem | import("../marimo/Problems.js").UnsupportedOperationProblem | UnknownProblem | Schema.SchemaError | import("effect/http/HttpClientError").HttpClientError, never>;
        readValue: (name: string, revision: typeof Schemas.Revision.Encoded, accept?: string) => Effect.Effect<Response, UnknownProblem | Schema.SchemaError | import("effect/http/HttpClientError").HttpClientError, never>;
    };
}
export type NotebookClient = ReturnType<Client["notebook"]>;
export {};
