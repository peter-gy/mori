import { type ObjectDefinition } from "./Objects.js";
import type { Feature } from "./experimental/defineFeature.js";
export declare function makeHostContract<const F extends Feature>(features: readonly F[]): {
    Api: import("effect/http-api/HttpApi").HttpApi<"Host", import("effect/http-api/HttpApiGroup").HttpApiGroup<"Notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"delete", "DELETE", "/notebooks/:notebook_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Void>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"edit", "POST", "/notebooks/:notebook_id/edits", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly changes: import("effect/Schema").$Array<import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"create_cell">;
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly code: import("effect/Schema").String;
                readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly config: import("effect/Schema").optionalKey<import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").optionalKey<import("effect/Schema").NullOr<import("effect/Schema").Number>>;
                    readonly disabled: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly hide_code: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly expand_output: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                }>>;
            }>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"replace_cell">;
            readonly base_etag: import("effect/Schema").String;
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly code: import("effect/Schema").String;
                readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly config: import("effect/Schema").optionalKey<import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").optionalKey<import("effect/Schema").NullOr<import("effect/Schema").Number>>;
                    readonly disabled: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly hide_code: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly expand_output: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                }>>;
            }>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"delete_cell">;
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
            readonly base_etag: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"set_order">;
            readonly base_etag: import("effect/Schema").String;
            readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>]>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly document: import("effect/Schema").Struct<{
            readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
            readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
            readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly version: import("effect/Schema").Number;
        }>;
        readonly cells: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
            readonly version: import("effect/Schema").Number;
        }>>>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"open", "POST", "/notebooks/:notebook_id/open", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly url: import("effect/Schema").String;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"reply", "POST", "/notebooks/:notebook_id/runtime/inputs/:input_id/reply", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly inputId: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly inputId: "input_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly value: import("effect/Schema").String;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
        readonly seq: import("effect/Schema").Number;
        readonly prompt: import("effect/Schema").String;
        readonly password: import("effect/Schema").Boolean;
        readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"interrupt", "POST", "/notebooks/:notebook_id/runtime/interrupt", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"starting">;
            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ready">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"stopping">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ended">;
            readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"stopped">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"cancel", "DELETE", "/notebooks/:notebook_id/runtime/runs/:run_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runId: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly runId: "run_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"cells">;
            readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"code">;
            readonly code: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"runtime">;
        }>]>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"queued">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"running">;
            readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"completed">;
            readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"succeeded">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"cancelled">;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"restart", "POST", "/notebooks/:notebook_id/runtime/restart", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"starting">;
            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ready">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"stopping">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ended">;
            readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"stopped">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"run", "POST", "/notebooks/:notebook_id/runtime/runs", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly cells: import("effect/Schema").$Array<import("effect/Schema").Struct<{
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
            readonly etag: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
        }>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"cells">;
            readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"code">;
            readonly code: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"runtime">;
        }>]>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"queued">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"running">;
            readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"completed">;
            readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"succeeded">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"cancelled">;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"execute", "POST", "/notebooks/:notebook_id/runtime/execute", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly code: import("effect/Schema").String;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"cells">;
            readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"code">;
            readonly code: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"runtime">;
        }>]>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"queued">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"running">;
            readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"completed">;
            readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"succeeded">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"cancelled">;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"start", "PUT", "/notebooks/:notebook_id/runtime", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly decisions: import("effect/Schema").optionalKey<import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").String>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").decodeTo<import("effect/Schema").Struct<{
        readonly status: import("effect/Schema").Literal<200>;
        readonly body: import("effect/Schema").toType<import("effect/Schema").Codec<{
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
        }, {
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
        }, never, never>>;
    }>, import("effect/Schema").Codec<{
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
    }, {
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
    }, never, never>, never, never> | import("effect/Schema").decodeTo<import("effect/Schema").Struct<{
        readonly status: import("effect/Schema").Literal<202>;
        readonly body: import("effect/Schema").toType<import("effect/Schema").Codec<{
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
        }, {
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
        }, never, never>>;
    }>, import("effect/Schema").Codec<{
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
    }, {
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
    }, never, never>, never, never>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").DecisionRequiredProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"stop", "DELETE", "/notebooks/:notebook_id/runtime", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"starting">;
            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ready">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"stopping">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ended">;
            readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"stopped">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"save", "POST", "/notebooks/:notebook_id/save", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly decisions: import("effect/Schema").optionalKey<import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").String>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
        readonly expectedEtag: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>, {
        readonly idempotencyKey: "idempotency-key";
        readonly expectedEtag: "if-match";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly document: import("effect/Schema").Struct<{
            readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
            readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
            readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly version: import("effect/Schema").Number;
        }>;
        readonly cells: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
            readonly version: import("effect/Schema").Number;
        }>>>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").DecisionRequiredProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"update", "PATCH", "/notebooks/:notebook_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly path: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
        readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly name: import("effect/Schema").String;
        readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
        readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/notebooks/:notebook_id/events", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly kinds: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly runId: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
    }>, {
        readonly kinds: "kinds";
        readonly runId: "run_id";
    }>>, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly cursor: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly attachmentIdentity: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly attachmentKind: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly attachmentName: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>, {
        readonly cursor: "last-event-id";
        readonly attachmentIdentity: "marimo-attachment-identity";
        readonly attachmentKind: "marimo-attachment-kind";
        readonly attachmentName: "marimo-attachment-name";
    }>>, import("effect/http-api/HttpApiSchema").StreamSse<import("effect/Schema").decodeTo<import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"custom">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly custom: import("effect/Schema").Struct<{
                readonly type: import("effect/Schema").String;
                readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
            }>;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"reset">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"ready">;
        readonly id: import("effect/Schema").String;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly notebook: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"document">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly document: import("effect/Schema").Struct<{
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
                readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly code: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly config: import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").NullOr<import("effect/Schema").Number>;
                    readonly disabled: import("effect/Schema").Boolean;
                    readonly hide_code: import("effect/Schema").Boolean;
                    readonly expand_output: import("effect/Schema").Boolean;
                }>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly runtime: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"starting">;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ready">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"stopping">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ended">;
                    readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"stopped">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly attachment: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly kind: import("effect/Schema").String;
                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly run: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"cells">;
                    readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"code">;
                    readonly code: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"runtime">;
                }>]>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly execution: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly run_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
                readonly runtime_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">>;
                readonly caused_by_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">>;
                readonly cell_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly created_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly error: import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").String;
                            readonly message: import("effect/Schema").String;
                            readonly source: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly severity: import("effect/Schema").Literals<readonly ["error", "warning", "information", "hint"]>;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly traceback: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly mimetype: import("effect/Schema").String;
                                readonly data: import("effect/Schema").String;
                            }>>;
                            readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly message: import("effect/Schema").String;
                            }>>;
                        }>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"skipped">;
                        readonly reason: import("effect/Schema").String;
                        readonly message: import("effect/Schema").String;
                        readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                            readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly message: import("effect/Schema").String;
                        }>>;
                    }>]>;
                    readonly depends_on: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                        readonly update: import("effect/Schema").Number;
                    }>>>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"output">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly output: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly media: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                    readonly mimetype: import("effect/Schema").String;
                    readonly data: import("effect/Schema").String;
                }>>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly console: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly content: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"text">;
                    readonly stream: import("effect/Schema").Literals<readonly ["stdout", "stderr"]>;
                    readonly text: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"media">;
                    readonly media: import("effect/Schema").Struct<{
                        readonly mimetype: import("effect/Schema").String;
                        readonly data: import("effect/Schema").String;
                    }>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"input">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly input: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly prompt: import("effect/Schema").String;
                readonly password: import("effect/Schema").Boolean;
                readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly variable: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly name: import("effect/Schema").String;
                readonly revision: import("effect/Schema").Struct<{
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly update: import("effect/Schema").Number;
                }>;
                readonly type: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly preview: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | ((F["objects"][number] extends infer T ? T extends F["objects"][number] ? T extends ObjectDefinition ? "notebook" extends infer T_1 ? T_1 extends "notebook" ? T_1 extends T["streams"][number] ? T : never : never : never : never : never : never) extends infer T_2 ? T_2 extends (F["objects"][number] extends infer T_3 ? T_3 extends F["objects"][number] ? T_3 extends ObjectDefinition ? "notebook" extends infer T_4 ? T_4 extends "notebook" ? T_4 extends T_3["streams"][number] ? T_3 : never : never : never : never : never : never) ? T_2 extends ObjectDefinition ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<T_2["kind"]>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & { readonly [K in T_2["kind"]]: T_2["put"]; }>;
    }> : never : never : never) | ((F["objects"][number] extends infer T_5 ? T_5 extends F["objects"][number] ? T_5 extends ObjectDefinition ? "notebook" extends infer T_6 ? T_6 extends "notebook" ? T_6 extends T_5["streams"][number] ? T_5 : never : never : never : never : never : never) extends infer T_7 ? T_7 extends (F["objects"][number] extends infer T_8 ? T_8 extends F["objects"][number] ? T_8 extends ObjectDefinition ? "notebook" extends infer T_9 ? T_9 extends "notebook" ? T_9 extends T_8["streams"][number] ? T_8 : never : never : never : never : never : never) ? T_7 extends ObjectDefinition & {
        readonly patch?: infer S;
    } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_7["kind"]}.patched`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly patch: S;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_10 ? T_10 extends F["objects"][number] ? T_10 extends ObjectDefinition ? "notebook" extends infer T_11 ? T_11 extends "notebook" ? T_11 extends T_10["streams"][number] ? T_10 : never : never : never : never : never : never) extends infer T_12 ? T_12 extends (F["objects"][number] extends infer T_13 ? T_13 extends F["objects"][number] ? T_13 extends ObjectDefinition ? "notebook" extends infer T_14 ? T_14 extends "notebook" ? T_14 extends T_13["streams"][number] ? T_13 : never : never : never : never : never : never) ? T_12 extends ObjectDefinition & {
        readonly post?: infer S_1;
    } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_12["kind"]}.posted`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly message: S_1;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_15 ? T_15 extends F["objects"][number] ? T_15 extends ObjectDefinition ? "notebook" extends infer T_16 ? T_16 extends "notebook" ? T_16 extends T_15["streams"][number] ? T_15 : never : never : never : never : never : never) extends infer T_17 ? T_17 extends (F["objects"][number] extends infer T_18 ? T_18 extends F["objects"][number] ? T_18 extends ObjectDefinition ? "notebook" extends infer T_19 ? T_19 extends "notebook" ? T_19 extends T_18["streams"][number] ? T_18 : never : never : never : never : never : never) ? T_17 extends ObjectDefinition & {
        readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
    } ? true extends T_17["delete" & keyof T_17] ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_17["kind"]}.removed`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: T_17["put"]["fields"]["id"];
        }>;
    }> : never : never : never : never))[]>, import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").String;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
    }>, never, never>, import("effect/Schema").Never, (import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"custom">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly custom: import("effect/Schema").Struct<{
                readonly type: import("effect/Schema").String;
                readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
            }>;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"reset">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"ready">;
        readonly id: import("effect/Schema").String;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly notebook: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"document">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly document: import("effect/Schema").Struct<{
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
                readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly code: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly config: import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").NullOr<import("effect/Schema").Number>;
                    readonly disabled: import("effect/Schema").Boolean;
                    readonly hide_code: import("effect/Schema").Boolean;
                    readonly expand_output: import("effect/Schema").Boolean;
                }>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly runtime: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"starting">;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ready">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"stopping">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ended">;
                    readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"stopped">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly attachment: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly kind: import("effect/Schema").String;
                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly run: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"cells">;
                    readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"code">;
                    readonly code: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"runtime">;
                }>]>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly execution: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly run_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
                readonly runtime_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">>;
                readonly caused_by_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">>;
                readonly cell_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly created_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly error: import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").String;
                            readonly message: import("effect/Schema").String;
                            readonly source: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly severity: import("effect/Schema").Literals<readonly ["error", "warning", "information", "hint"]>;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly traceback: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly mimetype: import("effect/Schema").String;
                                readonly data: import("effect/Schema").String;
                            }>>;
                            readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly message: import("effect/Schema").String;
                            }>>;
                        }>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"skipped">;
                        readonly reason: import("effect/Schema").String;
                        readonly message: import("effect/Schema").String;
                        readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                            readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly message: import("effect/Schema").String;
                        }>>;
                    }>]>;
                    readonly depends_on: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                        readonly update: import("effect/Schema").Number;
                    }>>>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"output">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly output: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly media: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                    readonly mimetype: import("effect/Schema").String;
                    readonly data: import("effect/Schema").String;
                }>>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly console: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly content: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"text">;
                    readonly stream: import("effect/Schema").Literals<readonly ["stdout", "stderr"]>;
                    readonly text: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"media">;
                    readonly media: import("effect/Schema").Struct<{
                        readonly mimetype: import("effect/Schema").String;
                        readonly data: import("effect/Schema").String;
                    }>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"input">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly input: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly prompt: import("effect/Schema").String;
                readonly password: import("effect/Schema").Boolean;
                readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly variable: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly name: import("effect/Schema").String;
                readonly revision: import("effect/Schema").Struct<{
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly update: import("effect/Schema").Number;
                }>;
                readonly type: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly preview: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | ((F["objects"][number] extends infer T_20 ? T_20 extends F["objects"][number] ? T_20 extends ObjectDefinition ? "notebook" extends infer T_21 ? T_21 extends "notebook" ? T_21 extends T_20["streams"][number] ? T_20 : never : never : never : never : never : never) extends infer T_22 ? T_22 extends (F["objects"][number] extends infer T_23 ? T_23 extends F["objects"][number] ? T_23 extends ObjectDefinition ? "notebook" extends infer T_24 ? T_24 extends "notebook" ? T_24 extends T_23["streams"][number] ? T_23 : never : never : never : never : never : never) ? T_22 extends ObjectDefinition ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<T_22["kind"]>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & { readonly [K_1 in T_22["kind"]]: T_22["put"]; }>;
    }> : never : never : never) | ((F["objects"][number] extends infer T_25 ? T_25 extends F["objects"][number] ? T_25 extends ObjectDefinition ? "notebook" extends infer T_26 ? T_26 extends "notebook" ? T_26 extends T_25["streams"][number] ? T_25 : never : never : never : never : never : never) extends infer T_27 ? T_27 extends (F["objects"][number] extends infer T_28 ? T_28 extends F["objects"][number] ? T_28 extends ObjectDefinition ? "notebook" extends infer T_29 ? T_29 extends "notebook" ? T_29 extends T_28["streams"][number] ? T_28 : never : never : never : never : never : never) ? T_27 extends ObjectDefinition & {
        readonly patch?: infer S;
    } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_27["kind"]}.patched`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly patch: S;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_30 ? T_30 extends F["objects"][number] ? T_30 extends ObjectDefinition ? "notebook" extends infer T_31 ? T_31 extends "notebook" ? T_31 extends T_30["streams"][number] ? T_30 : never : never : never : never : never : never) extends infer T_32 ? T_32 extends (F["objects"][number] extends infer T_33 ? T_33 extends F["objects"][number] ? T_33 extends ObjectDefinition ? "notebook" extends infer T_34 ? T_34 extends "notebook" ? T_34 extends T_33["streams"][number] ? T_33 : never : never : never : never : never : never) ? T_32 extends ObjectDefinition & {
        readonly post?: infer S_1;
    } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_32["kind"]}.posted`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly message: S_1;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_35 ? T_35 extends F["objects"][number] ? T_35 extends ObjectDefinition ? "notebook" extends infer T_36 ? T_36 extends "notebook" ? T_36 extends T_35["streams"][number] ? T_35 : never : never : never : never : never : never) extends infer T_37 ? T_37 extends (F["objects"][number] extends infer T_38 ? T_38 extends F["objects"][number] ? T_38 extends ObjectDefinition ? "notebook" extends infer T_39 ? T_39 extends "notebook" ? T_39 extends T_38["streams"][number] ? T_38 : never : never : never : never : never : never) ? T_37 extends ObjectDefinition & {
        readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
    } ? true extends T_37["delete" & keyof T_37] ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_37["kind"]}.removed`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: T_37["put"]["fields"]["id"];
        }>;
    }> : never : never : never : never))["Type"]>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").AddMiddleware<import("effect/http-api/HttpApiEndpoint").AddMiddleware<F["notebookEndpoints"][number], import("./api/Host.js").RequestValidation>, import("./api/Host.js").HostToken>, false> | import("effect/http-api/HttpApiGroup").AddMiddleware<import("effect/http-api/HttpApiGroup").AddMiddleware<F["groups"][number], import("./api/Host.js").RequestValidation>, import("./api/Host.js").HostToken> | import("effect/http-api/HttpApiGroup").HttpApiGroup<"Host", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"create", "POST", "/notebooks", never, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
        readonly path: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
        readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly name: import("effect/Schema").String;
        readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
        readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/events", never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly kinds: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>, {
        readonly kinds: "kinds";
    }>>, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly cursor: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>, {
        readonly cursor: "last-event-id";
    }>>, import("effect/http-api/HttpApiSchema").StreamSse<import("effect/Schema").decodeTo<import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"reset">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"ready">;
        readonly id: import("effect/Schema").String;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"host">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly host: import("effect/Schema").Struct<{
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"project">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly project: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly name: import("effect/Schema").String;
                readonly root: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly status: import("effect/Schema").Literals<readonly ["indexing", "indexed", "partial"]>;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly notebook: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly runtime: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"starting">;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ready">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"stopping">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ended">;
                    readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"stopped">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly attachment: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly kind: import("effect/Schema").String;
                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"project.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
        }>;
    }> | ((F["objects"][number] extends infer T_40 ? T_40 extends F["objects"][number] ? T_40 extends ObjectDefinition ? "catalog" extends infer T_41 ? T_41 extends "catalog" ? T_41 extends T_40["streams"][number] ? T_40 : never : never : never : never : never : never) extends infer T_42 ? T_42 extends (F["objects"][number] extends infer T_43 ? T_43 extends F["objects"][number] ? T_43 extends ObjectDefinition ? "catalog" extends infer T_44 ? T_44 extends "catalog" ? T_44 extends T_43["streams"][number] ? T_43 : never : never : never : never : never : never) ? T_42 extends ObjectDefinition ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<T_42["kind"]>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & { readonly [K_2 in T_42["kind"]]: T_42["put"]; }>;
    }> : never : never : never) | ((F["objects"][number] extends infer T_45 ? T_45 extends F["objects"][number] ? T_45 extends ObjectDefinition ? "catalog" extends infer T_46 ? T_46 extends "catalog" ? T_46 extends T_45["streams"][number] ? T_45 : never : never : never : never : never : never) extends infer T_47 ? T_47 extends (F["objects"][number] extends infer T_48 ? T_48 extends F["objects"][number] ? T_48 extends ObjectDefinition ? "catalog" extends infer T_49 ? T_49 extends "catalog" ? T_49 extends T_48["streams"][number] ? T_48 : never : never : never : never : never : never) ? T_47 extends ObjectDefinition & {
        readonly patch?: infer S;
    } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_47["kind"]}.patched`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly patch: S;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_50 ? T_50 extends F["objects"][number] ? T_50 extends ObjectDefinition ? "catalog" extends infer T_51 ? T_51 extends "catalog" ? T_51 extends T_50["streams"][number] ? T_50 : never : never : never : never : never : never) extends infer T_52 ? T_52 extends (F["objects"][number] extends infer T_53 ? T_53 extends F["objects"][number] ? T_53 extends ObjectDefinition ? "catalog" extends infer T_54 ? T_54 extends "catalog" ? T_54 extends T_53["streams"][number] ? T_53 : never : never : never : never : never : never) ? T_52 extends ObjectDefinition & {
        readonly post?: infer S_1;
    } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_52["kind"]}.posted`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly message: S_1;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_55 ? T_55 extends F["objects"][number] ? T_55 extends ObjectDefinition ? "catalog" extends infer T_56 ? T_56 extends "catalog" ? T_56 extends T_55["streams"][number] ? T_55 : never : never : never : never : never : never) extends infer T_57 ? T_57 extends (F["objects"][number] extends infer T_58 ? T_58 extends F["objects"][number] ? T_58 extends ObjectDefinition ? "catalog" extends infer T_59 ? T_59 extends "catalog" ? T_59 extends T_58["streams"][number] ? T_58 : never : never : never : never : never : never) ? T_57 extends ObjectDefinition & {
        readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
    } ? true extends T_57["delete" & keyof T_57] ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_57["kind"]}.removed`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: T_57["put"]["fields"]["id"];
        }>;
    }> : never : never : never : never))[]>, import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").String;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
    }>, never, never>, import("effect/Schema").Never, (import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"reset">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"ready">;
        readonly id: import("effect/Schema").String;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"host">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly host: import("effect/Schema").Struct<{
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"project">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly project: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly name: import("effect/Schema").String;
                readonly root: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly status: import("effect/Schema").Literals<readonly ["indexing", "indexed", "partial"]>;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly notebook: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly runtime: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"starting">;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ready">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"stopping">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ended">;
                    readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"stopped">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly attachment: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly kind: import("effect/Schema").String;
                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"project.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
        }>;
    }> | ((F["objects"][number] extends infer T_60 ? T_60 extends F["objects"][number] ? T_60 extends ObjectDefinition ? "catalog" extends infer T_61 ? T_61 extends "catalog" ? T_61 extends T_60["streams"][number] ? T_60 : never : never : never : never : never : never) extends infer T_62 ? T_62 extends (F["objects"][number] extends infer T_63 ? T_63 extends F["objects"][number] ? T_63 extends ObjectDefinition ? "catalog" extends infer T_64 ? T_64 extends "catalog" ? T_64 extends T_63["streams"][number] ? T_63 : never : never : never : never : never : never) ? T_62 extends ObjectDefinition ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<T_62["kind"]>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & { readonly [K_3 in T_62["kind"]]: T_62["put"]; }>;
    }> : never : never : never) | ((F["objects"][number] extends infer T_65 ? T_65 extends F["objects"][number] ? T_65 extends ObjectDefinition ? "catalog" extends infer T_66 ? T_66 extends "catalog" ? T_66 extends T_65["streams"][number] ? T_65 : never : never : never : never : never : never) extends infer T_67 ? T_67 extends (F["objects"][number] extends infer T_68 ? T_68 extends F["objects"][number] ? T_68 extends ObjectDefinition ? "catalog" extends infer T_69 ? T_69 extends "catalog" ? T_69 extends T_68["streams"][number] ? T_68 : never : never : never : never : never : never) ? T_67 extends ObjectDefinition & {
        readonly patch?: infer S;
    } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_67["kind"]}.patched`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly patch: S;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_70 ? T_70 extends F["objects"][number] ? T_70 extends ObjectDefinition ? "catalog" extends infer T_71 ? T_71 extends "catalog" ? T_71 extends T_70["streams"][number] ? T_70 : never : never : never : never : never : never) extends infer T_72 ? T_72 extends (F["objects"][number] extends infer T_73 ? T_73 extends F["objects"][number] ? T_73 extends ObjectDefinition ? "catalog" extends infer T_74 ? T_74 extends "catalog" ? T_74 extends T_73["streams"][number] ? T_73 : never : never : never : never : never : never) ? T_72 extends ObjectDefinition & {
        readonly post?: infer S_1;
    } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_72["kind"]}.posted`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly message: S_1;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_75 ? T_75 extends F["objects"][number] ? T_75 extends ObjectDefinition ? "catalog" extends infer T_76 ? T_76 extends "catalog" ? T_76 extends T_75["streams"][number] ? T_75 : never : never : never : never : never : never) extends infer T_77 ? T_77 extends (F["objects"][number] extends infer T_78 ? T_78 extends F["objects"][number] ? T_78 extends ObjectDefinition ? "catalog" extends infer T_79 ? T_79 extends "catalog" ? T_79 extends T_78["streams"][number] ? T_78 : never : never : never : never : never : never) ? T_77 extends ObjectDefinition & {
        readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
    } ? true extends T_77["delete" & keyof T_77] ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_77["kind"]}.removed`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: T_77["put"]["fields"]["id"];
        }>;
    }> : never : never : never : never))["Type"]>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").AddMiddleware<import("effect/http-api/HttpApiEndpoint").AddMiddleware<F["catalogEndpoints"][number], import("./api/Host.js").RequestValidation>, import("./api/Host.js").HostToken>, false>>;
    events: {
        CatalogStreamEvent: import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"reset">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"ready">;
            readonly id: import("effect/Schema").String;
            readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"host">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly host: import("effect/Schema").Struct<{
                    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"project">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly project: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                    readonly name: import("effect/Schema").String;
                    readonly root: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly status: import("effect/Schema").Literals<readonly ["indexing", "indexed", "partial"]>;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"notebook">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly notebook: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                    readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly name: import("effect/Schema").String;
                    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                    readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"runtime">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly runtime: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"starting">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"ready">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"stopping">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"ended">;
                        readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                        readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"stopped">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"failed">;
                            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                        }>]>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"attachment">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly attachment: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly kind: import("effect/Schema").String;
                    readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"project.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"notebook.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"runtime.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"attachment.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
            }>;
        }> | ((F["objects"][number] extends infer T_80 ? T_80 extends F["objects"][number] ? T_80 extends ObjectDefinition ? "catalog" extends infer T_81 ? T_81 extends "catalog" ? T_81 extends T_80["streams"][number] ? T_80 : never : never : never : never : never : never) extends infer T_82 ? T_82 extends (F["objects"][number] extends infer T_83 ? T_83 extends F["objects"][number] ? T_83 extends ObjectDefinition ? "catalog" extends infer T_84 ? T_84 extends "catalog" ? T_84 extends T_83["streams"][number] ? T_83 : never : never : never : never : never : never) ? T_82 extends ObjectDefinition ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<T_82["kind"]>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & { readonly [K_4 in T_82["kind"]]: T_82["put"]; }>;
        }> : never : never : never) | ((F["objects"][number] extends infer T_85 ? T_85 extends F["objects"][number] ? T_85 extends ObjectDefinition ? "catalog" extends infer T_86 ? T_86 extends "catalog" ? T_86 extends T_85["streams"][number] ? T_85 : never : never : never : never : never : never) extends infer T_87 ? T_87 extends (F["objects"][number] extends infer T_88 ? T_88 extends F["objects"][number] ? T_88 extends ObjectDefinition ? "catalog" extends infer T_89 ? T_89 extends "catalog" ? T_89 extends T_88["streams"][number] ? T_88 : never : never : never : never : never : never) ? T_87 extends ObjectDefinition & {
            readonly patch?: infer S;
        } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_87["kind"]}.patched`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly patch: S;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> : never : never : never : never) | ((F["objects"][number] extends infer T_90 ? T_90 extends F["objects"][number] ? T_90 extends ObjectDefinition ? "catalog" extends infer T_91 ? T_91 extends "catalog" ? T_91 extends T_90["streams"][number] ? T_90 : never : never : never : never : never : never) extends infer T_92 ? T_92 extends (F["objects"][number] extends infer T_93 ? T_93 extends F["objects"][number] ? T_93 extends ObjectDefinition ? "catalog" extends infer T_94 ? T_94 extends "catalog" ? T_94 extends T_93["streams"][number] ? T_93 : never : never : never : never : never : never) ? T_92 extends ObjectDefinition & {
            readonly post?: infer S_1;
        } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_92["kind"]}.posted`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly message: S_1;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> : never : never : never : never) | ((F["objects"][number] extends infer T_95 ? T_95 extends F["objects"][number] ? T_95 extends ObjectDefinition ? "catalog" extends infer T_96 ? T_96 extends "catalog" ? T_96 extends T_95["streams"][number] ? T_95 : never : never : never : never : never : never) extends infer T_97 ? T_97 extends (F["objects"][number] extends infer T_98 ? T_98 extends F["objects"][number] ? T_98 extends ObjectDefinition ? "catalog" extends infer T_99 ? T_99 extends "catalog" ? T_99 extends T_98["streams"][number] ? T_98 : never : never : never : never : never : never) ? T_97 extends ObjectDefinition & {
            readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
        } ? true extends T_97["delete" & keyof T_97] ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_97["kind"]}.removed`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: T_97["put"]["fields"]["id"];
            }>;
        }> : never : never : never : never))[]>;
        NotebookStreamEvent: import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"custom">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly custom: import("effect/Schema").Struct<{
                    readonly type: import("effect/Schema").String;
                    readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
                }>;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"reset">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"ready">;
            readonly id: import("effect/Schema").String;
            readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"notebook">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly notebook: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                    readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly name: import("effect/Schema").String;
                    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                    readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"document">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly document: import("effect/Schema").Struct<{
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                    readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                    readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
                    readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly version: import("effect/Schema").Number;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"cell">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly cell: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly code: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly name: import("effect/Schema").String;
                    readonly config: import("effect/Schema").Struct<{
                        readonly column: import("effect/Schema").NullOr<import("effect/Schema").Number>;
                        readonly disabled: import("effect/Schema").Boolean;
                        readonly hide_code: import("effect/Schema").Boolean;
                        readonly expand_output: import("effect/Schema").Boolean;
                    }>;
                    readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                    readonly version: import("effect/Schema").Number;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"runtime">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly runtime: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"starting">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"ready">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"stopping">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"ended">;
                        readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                        readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"stopped">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"failed">;
                            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                        }>]>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"attachment">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly attachment: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly kind: import("effect/Schema").String;
                    readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"run">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly run: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                    readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cells">;
                        readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"code">;
                        readonly code: import("effect/Schema").String;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"runtime">;
                    }>]>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"queued">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"running">;
                        readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"completed">;
                        readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                        readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                        readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"succeeded">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"failed">;
                            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"cancelled">;
                        }>]>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"execution">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly execution: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly run_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
                    readonly runtime_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">>;
                    readonly caused_by_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">>;
                    readonly cell_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                    readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                    readonly created_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"queued">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"running">;
                        readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"completed">;
                        readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                        readonly completed_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                        readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"succeeded">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"failed">;
                            readonly error: import("effect/Schema").Struct<{
                                readonly kind: import("effect/Schema").String;
                                readonly message: import("effect/Schema").String;
                                readonly source: import("effect/Schema").NullOr<import("effect/Schema").String>;
                                readonly severity: import("effect/Schema").Literals<readonly ["error", "warning", "information", "hint"]>;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                                readonly traceback: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly mimetype: import("effect/Schema").String;
                                    readonly data: import("effect/Schema").String;
                                }>>;
                                readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                    readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                    readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                        readonly start: import("effect/Schema").Struct<{
                                            readonly line: import("effect/Schema").Number;
                                            readonly character: import("effect/Schema").Number;
                                        }>;
                                        readonly end: import("effect/Schema").Struct<{
                                            readonly line: import("effect/Schema").Number;
                                            readonly character: import("effect/Schema").Number;
                                        }>;
                                    }>>;
                                    readonly message: import("effect/Schema").String;
                                }>>;
                            }>;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"cancelled">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"skipped">;
                            readonly reason: import("effect/Schema").String;
                            readonly message: import("effect/Schema").String;
                            readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly message: import("effect/Schema").String;
                            }>>;
                        }>]>;
                        readonly depends_on: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                            readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                            readonly update: import("effect/Schema").Number;
                        }>>>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"output">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly output: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly media: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                        readonly mimetype: import("effect/Schema").String;
                        readonly data: import("effect/Schema").String;
                    }>>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"console">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly console: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly seq: import("effect/Schema").Number;
                    readonly content: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"text">;
                        readonly stream: import("effect/Schema").Literals<readonly ["stdout", "stderr"]>;
                        readonly text: import("effect/Schema").String;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"media">;
                        readonly media: import("effect/Schema").Struct<{
                            readonly mimetype: import("effect/Schema").String;
                            readonly data: import("effect/Schema").String;
                        }>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"input">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly input: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly seq: import("effect/Schema").Number;
                    readonly prompt: import("effect/Schema").String;
                    readonly password: import("effect/Schema").Boolean;
                    readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"variable">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly variable: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly name: import("effect/Schema").String;
                    readonly revision: import("effect/Schema").Struct<{
                        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                        readonly update: import("effect/Schema").Number;
                    }>;
                    readonly type: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly preview: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"notebook.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"cell.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"runtime.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"attachment.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"run.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"execution.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"console.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"variable.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
            }>;
        }> | ((F["objects"][number] extends infer T_100 ? T_100 extends F["objects"][number] ? T_100 extends ObjectDefinition ? "notebook" extends infer T_101 ? T_101 extends "notebook" ? T_101 extends T_100["streams"][number] ? T_100 : never : never : never : never : never : never) extends infer T_102 ? T_102 extends (F["objects"][number] extends infer T_103 ? T_103 extends F["objects"][number] ? T_103 extends ObjectDefinition ? "notebook" extends infer T_104 ? T_104 extends "notebook" ? T_104 extends T_103["streams"][number] ? T_103 : never : never : never : never : never : never) ? T_102 extends ObjectDefinition ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<T_102["kind"]>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & { readonly [K_5 in T_102["kind"]]: T_102["put"]; }>;
        }> : never : never : never) | ((F["objects"][number] extends infer T_105 ? T_105 extends F["objects"][number] ? T_105 extends ObjectDefinition ? "notebook" extends infer T_106 ? T_106 extends "notebook" ? T_106 extends T_105["streams"][number] ? T_105 : never : never : never : never : never : never) extends infer T_107 ? T_107 extends (F["objects"][number] extends infer T_108 ? T_108 extends F["objects"][number] ? T_108 extends ObjectDefinition ? "notebook" extends infer T_109 ? T_109 extends "notebook" ? T_109 extends T_108["streams"][number] ? T_108 : never : never : never : never : never : never) ? T_107 extends ObjectDefinition & {
            readonly patch?: infer S;
        } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_107["kind"]}.patched`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly patch: S;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> : never : never : never : never) | ((F["objects"][number] extends infer T_110 ? T_110 extends F["objects"][number] ? T_110 extends ObjectDefinition ? "notebook" extends infer T_111 ? T_111 extends "notebook" ? T_111 extends T_110["streams"][number] ? T_110 : never : never : never : never : never : never) extends infer T_112 ? T_112 extends (F["objects"][number] extends infer T_113 ? T_113 extends F["objects"][number] ? T_113 extends ObjectDefinition ? "notebook" extends infer T_114 ? T_114 extends "notebook" ? T_114 extends T_113["streams"][number] ? T_113 : never : never : never : never : never : never) ? T_112 extends ObjectDefinition & {
            readonly post?: infer S_1;
        } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_112["kind"]}.posted`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly message: S_1;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> : never : never : never : never) | ((F["objects"][number] extends infer T_115 ? T_115 extends F["objects"][number] ? T_115 extends ObjectDefinition ? "notebook" extends infer T_116 ? T_116 extends "notebook" ? T_116 extends T_115["streams"][number] ? T_115 : never : never : never : never : never : never) extends infer T_117 ? T_117 extends (F["objects"][number] extends infer T_118 ? T_118 extends F["objects"][number] ? T_118 extends ObjectDefinition ? "notebook" extends infer T_119 ? T_119 extends "notebook" ? T_119 extends T_118["streams"][number] ? T_118 : never : never : never : never : never : never) ? T_117 extends ObjectDefinition & {
            readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
        } ? true extends T_117["delete" & keyof T_117] ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_117["kind"]}.removed`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: T_117["put"]["fields"]["id"];
            }>;
        }> : never : never : never : never))[]>;
        Event: import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"custom">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly custom: import("effect/Schema").Struct<{
                    readonly type: import("effect/Schema").String;
                    readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
                }>;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"reset">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"ready">;
            readonly id: import("effect/Schema").String;
            readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"host">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly host: import("effect/Schema").Struct<{
                    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"project">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly project: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                    readonly name: import("effect/Schema").String;
                    readonly root: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly status: import("effect/Schema").Literals<readonly ["indexing", "indexed", "partial"]>;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"notebook">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly notebook: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                    readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly name: import("effect/Schema").String;
                    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                    readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"document">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly document: import("effect/Schema").Struct<{
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                    readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                    readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
                    readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly version: import("effect/Schema").Number;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"cell">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly cell: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly code: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly name: import("effect/Schema").String;
                    readonly config: import("effect/Schema").Struct<{
                        readonly column: import("effect/Schema").NullOr<import("effect/Schema").Number>;
                        readonly disabled: import("effect/Schema").Boolean;
                        readonly hide_code: import("effect/Schema").Boolean;
                        readonly expand_output: import("effect/Schema").Boolean;
                    }>;
                    readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                    readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                    readonly version: import("effect/Schema").Number;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"runtime">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly runtime: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"starting">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"ready">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"stopping">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"ended">;
                        readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                        readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"stopped">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"failed">;
                            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                        }>]>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"attachment">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly attachment: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly kind: import("effect/Schema").String;
                    readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"run">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly run: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
                    readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                    readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                    readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cells">;
                        readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"code">;
                        readonly code: import("effect/Schema").String;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"runtime">;
                    }>]>;
                    readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"queued">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"running">;
                        readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"completed">;
                        readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                        readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                        readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"succeeded">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"failed">;
                            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"cancelled">;
                        }>]>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"execution">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly execution: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly run_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
                    readonly runtime_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">>;
                    readonly caused_by_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">>;
                    readonly cell_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                    readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                    readonly created_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"queued">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"running">;
                        readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    }>, import("effect/Schema").Struct<{
                        readonly status: import("effect/Schema").Literal<"completed">;
                        readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                        readonly completed_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                        readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"succeeded">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"failed">;
                            readonly error: import("effect/Schema").Struct<{
                                readonly kind: import("effect/Schema").String;
                                readonly message: import("effect/Schema").String;
                                readonly source: import("effect/Schema").NullOr<import("effect/Schema").String>;
                                readonly severity: import("effect/Schema").Literals<readonly ["error", "warning", "information", "hint"]>;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                                readonly traceback: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly mimetype: import("effect/Schema").String;
                                    readonly data: import("effect/Schema").String;
                                }>>;
                                readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                    readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                    readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                        readonly start: import("effect/Schema").Struct<{
                                            readonly line: import("effect/Schema").Number;
                                            readonly character: import("effect/Schema").Number;
                                        }>;
                                        readonly end: import("effect/Schema").Struct<{
                                            readonly line: import("effect/Schema").Number;
                                            readonly character: import("effect/Schema").Number;
                                        }>;
                                    }>>;
                                    readonly message: import("effect/Schema").String;
                                }>>;
                            }>;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"cancelled">;
                        }>, import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").Literal<"skipped">;
                            readonly reason: import("effect/Schema").String;
                            readonly message: import("effect/Schema").String;
                            readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly message: import("effect/Schema").String;
                            }>>;
                        }>]>;
                        readonly depends_on: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                            readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                            readonly update: import("effect/Schema").Number;
                        }>>>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"output">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly output: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly media: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                        readonly mimetype: import("effect/Schema").String;
                        readonly data: import("effect/Schema").String;
                    }>>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"console">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly console: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly seq: import("effect/Schema").Number;
                    readonly content: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"text">;
                        readonly stream: import("effect/Schema").Literals<readonly ["stdout", "stderr"]>;
                        readonly text: import("effect/Schema").String;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"media">;
                        readonly media: import("effect/Schema").Struct<{
                            readonly mimetype: import("effect/Schema").String;
                            readonly data: import("effect/Schema").String;
                        }>;
                    }>]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"input">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly input: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly seq: import("effect/Schema").Number;
                    readonly prompt: import("effect/Schema").String;
                    readonly password: import("effect/Schema").Boolean;
                    readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
                }>;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"variable">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly variable: import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly name: import("effect/Schema").String;
                    readonly revision: import("effect/Schema").Struct<{
                        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                        readonly update: import("effect/Schema").Number;
                    }>;
                    readonly type: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    readonly preview: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>;
            }>;
        }> | (F["objects"][number] extends infer T_120 ? T_120 extends F["objects"][number] ? T_120 extends ObjectDefinition ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<T_120["kind"]>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & { readonly [K_6 in T_120["kind"]]: T_120["put"]; }>;
        }> : never : never : never) | (F["objects"][number] extends infer T_121 ? T_121 extends F["objects"][number] ? T_121 extends ObjectDefinition & {
            readonly patch?: infer S;
        } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_121["kind"]}.patched`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly patch: S;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> : never : never : never : never) | (F["objects"][number] extends infer T_122 ? T_122 extends F["objects"][number] ? T_122 extends ObjectDefinition & {
            readonly post?: infer S_1;
        } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_122["kind"]}.posted`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly message: S_1;
            } & {
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }> : never : never : never : never) | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"project.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"notebook.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"cell.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"runtime.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"attachment.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"run.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"execution.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"console.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
            }>;
        }> | import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<"variable.removed">;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
            }>;
        }> | (F["objects"][number] extends infer T_123 ? T_123 extends F["objects"][number] ? T_123 extends ObjectDefinition & {
            readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
        } ? true extends T_123["delete" & keyof T_123] ? import("effect/Schema").Struct<{
            readonly event: import("effect/Schema").Literal<`${T_123["kind"]}.removed`>;
            readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly data: import("effect/Schema").Struct<{
                readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            } & {
                readonly id: T_123["put"]["fields"]["id"];
            }>;
        }> : never : never : never : never))[]>;
        ObjectKind: import("effect/Schema").Literals<readonly [...string[], "custom"]>;
    };
    notebookGroup: import("effect/http-api/HttpApiGroup").HttpApiGroup<"Notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"delete", "DELETE", "/notebooks/:notebook_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Void>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"edit", "POST", "/notebooks/:notebook_id/edits", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly changes: import("effect/Schema").$Array<import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"create_cell">;
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly code: import("effect/Schema").String;
                readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly config: import("effect/Schema").optionalKey<import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").optionalKey<import("effect/Schema").NullOr<import("effect/Schema").Number>>;
                    readonly disabled: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly hide_code: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly expand_output: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                }>>;
            }>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"replace_cell">;
            readonly base_etag: import("effect/Schema").String;
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly code: import("effect/Schema").String;
                readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
                readonly config: import("effect/Schema").optionalKey<import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").optionalKey<import("effect/Schema").NullOr<import("effect/Schema").Number>>;
                    readonly disabled: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly hide_code: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                    readonly expand_output: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
                }>>;
            }>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"delete_cell">;
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
            readonly base_etag: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"set_order">;
            readonly base_etag: import("effect/Schema").String;
            readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>]>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly document: import("effect/Schema").Struct<{
            readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
            readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
            readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly version: import("effect/Schema").Number;
        }>;
        readonly cells: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
            readonly version: import("effect/Schema").Number;
        }>>>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"open", "POST", "/notebooks/:notebook_id/open", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly url: import("effect/Schema").String;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"reply", "POST", "/notebooks/:notebook_id/runtime/inputs/:input_id/reply", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly inputId: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly inputId: "input_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly value: import("effect/Schema").String;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
        readonly seq: import("effect/Schema").Number;
        readonly prompt: import("effect/Schema").String;
        readonly password: import("effect/Schema").Boolean;
        readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"interrupt", "POST", "/notebooks/:notebook_id/runtime/interrupt", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"starting">;
            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ready">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"stopping">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ended">;
            readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"stopped">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"cancel", "DELETE", "/notebooks/:notebook_id/runtime/runs/:run_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runId: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly runId: "run_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"cells">;
            readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"code">;
            readonly code: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"runtime">;
        }>]>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"queued">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"running">;
            readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"completed">;
            readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"succeeded">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"cancelled">;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"restart", "POST", "/notebooks/:notebook_id/runtime/restart", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"starting">;
            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ready">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"stopping">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ended">;
            readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"stopped">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"run", "POST", "/notebooks/:notebook_id/runtime/runs", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly cells: import("effect/Schema").$Array<import("effect/Schema").Struct<{
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
            readonly etag: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
        }>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"cells">;
            readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"code">;
            readonly code: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"runtime">;
        }>]>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"queued">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"running">;
            readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"completed">;
            readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"succeeded">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"cancelled">;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"execute", "POST", "/notebooks/:notebook_id/runtime/execute", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly code: import("effect/Schema").String;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"cells">;
            readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"code">;
            readonly code: import("effect/Schema").String;
        }>, import("effect/Schema").Struct<{
            readonly kind: import("effect/Schema").Literal<"runtime">;
        }>]>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"queued">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"running">;
            readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"completed">;
            readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"succeeded">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"cancelled">;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"start", "PUT", "/notebooks/:notebook_id/runtime", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly decisions: import("effect/Schema").optionalKey<import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").String>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").decodeTo<import("effect/Schema").Struct<{
        readonly status: import("effect/Schema").Literal<200>;
        readonly body: import("effect/Schema").toType<import("effect/Schema").Codec<{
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
        }, {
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
        }, never, never>>;
    }>, import("effect/Schema").Codec<{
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
    }, {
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
    }, never, never>, never, never> | import("effect/Schema").decodeTo<import("effect/Schema").Struct<{
        readonly status: import("effect/Schema").Literal<202>;
        readonly body: import("effect/Schema").toType<import("effect/Schema").Codec<{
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
        }, {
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
        }, never, never>>;
    }>, import("effect/Schema").Codec<{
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
    }, {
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
    }, never, never>, never, never>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").DecisionRequiredProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"stop", "DELETE", "/notebooks/:notebook_id/runtime", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"starting">;
            readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ready">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"stopping">;
        }>, import("effect/Schema").Struct<{
            readonly status: import("effect/Schema").Literal<"ended">;
            readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"stopped">;
            }>, import("effect/Schema").Struct<{
                readonly kind: import("effect/Schema").Literal<"failed">;
                readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>]>;
        }>]>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"save", "POST", "/notebooks/:notebook_id/save", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly decisions: import("effect/Schema").optionalKey<import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").String>>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
        readonly expectedEtag: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>, {
        readonly idempotencyKey: "idempotency-key";
        readonly expectedEtag: "if-match";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly document: import("effect/Schema").Struct<{
            readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
            readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
            readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly version: import("effect/Schema").Number;
        }>;
        readonly cells: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
            readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
            readonly version: import("effect/Schema").Number;
        }>>>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").DecisionRequiredProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"update", "PATCH", "/notebooks/:notebook_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly path: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
        readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
        readonly name: import("effect/Schema").String;
        readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
        readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    }>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | F["notebookEndpoints"][number] | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/notebooks/:notebook_id/events", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly kinds: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly runId: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
    }>, {
        readonly kinds: "kinds";
        readonly runId: "run_id";
    }>>, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
        readonly cursor: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly attachmentIdentity: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly attachmentKind: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly attachmentName: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    }>, {
        readonly cursor: "last-event-id";
        readonly attachmentIdentity: "marimo-attachment-identity";
        readonly attachmentKind: "marimo-attachment-kind";
        readonly attachmentName: "marimo-attachment-name";
    }>>, import("effect/http-api/HttpApiSchema").StreamSse<import("effect/Schema").decodeTo<import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"custom">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly custom: import("effect/Schema").Struct<{
                readonly type: import("effect/Schema").String;
                readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
            }>;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"reset">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"ready">;
        readonly id: import("effect/Schema").String;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly notebook: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"document">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly document: import("effect/Schema").Struct<{
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
                readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly code: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly config: import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").NullOr<import("effect/Schema").Number>;
                    readonly disabled: import("effect/Schema").Boolean;
                    readonly hide_code: import("effect/Schema").Boolean;
                    readonly expand_output: import("effect/Schema").Boolean;
                }>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly runtime: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"starting">;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ready">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"stopping">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ended">;
                    readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"stopped">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly attachment: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly kind: import("effect/Schema").String;
                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly run: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"cells">;
                    readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"code">;
                    readonly code: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"runtime">;
                }>]>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly execution: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly run_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
                readonly runtime_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">>;
                readonly caused_by_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">>;
                readonly cell_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly created_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly error: import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").String;
                            readonly message: import("effect/Schema").String;
                            readonly source: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly severity: import("effect/Schema").Literals<readonly ["error", "warning", "information", "hint"]>;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly traceback: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly mimetype: import("effect/Schema").String;
                                readonly data: import("effect/Schema").String;
                            }>>;
                            readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly message: import("effect/Schema").String;
                            }>>;
                        }>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"skipped">;
                        readonly reason: import("effect/Schema").String;
                        readonly message: import("effect/Schema").String;
                        readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                            readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly message: import("effect/Schema").String;
                        }>>;
                    }>]>;
                    readonly depends_on: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                        readonly update: import("effect/Schema").Number;
                    }>>>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"output">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly output: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly media: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                    readonly mimetype: import("effect/Schema").String;
                    readonly data: import("effect/Schema").String;
                }>>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly console: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly content: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"text">;
                    readonly stream: import("effect/Schema").Literals<readonly ["stdout", "stderr"]>;
                    readonly text: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"media">;
                    readonly media: import("effect/Schema").Struct<{
                        readonly mimetype: import("effect/Schema").String;
                        readonly data: import("effect/Schema").String;
                    }>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"input">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly input: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly prompt: import("effect/Schema").String;
                readonly password: import("effect/Schema").Boolean;
                readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly variable: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly name: import("effect/Schema").String;
                readonly revision: import("effect/Schema").Struct<{
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly update: import("effect/Schema").Number;
                }>;
                readonly type: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly preview: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | ((F["objects"][number] extends infer T_124 ? T_124 extends F["objects"][number] ? T_124 extends ObjectDefinition ? "notebook" extends infer T_125 ? T_125 extends "notebook" ? T_125 extends T_124["streams"][number] ? T_124 : never : never : never : never : never : never) extends infer T_126 ? T_126 extends (F["objects"][number] extends infer T_127 ? T_127 extends F["objects"][number] ? T_127 extends ObjectDefinition ? "notebook" extends infer T_128 ? T_128 extends "notebook" ? T_128 extends T_127["streams"][number] ? T_127 : never : never : never : never : never : never) ? T_126 extends ObjectDefinition ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<T_126["kind"]>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & { readonly [K_7 in T_126["kind"]]: T_126["put"]; }>;
    }> : never : never : never) | ((F["objects"][number] extends infer T_129 ? T_129 extends F["objects"][number] ? T_129 extends ObjectDefinition ? "notebook" extends infer T_130 ? T_130 extends "notebook" ? T_130 extends T_129["streams"][number] ? T_129 : never : never : never : never : never : never) extends infer T_131 ? T_131 extends (F["objects"][number] extends infer T_132 ? T_132 extends F["objects"][number] ? T_132 extends ObjectDefinition ? "notebook" extends infer T_133 ? T_133 extends "notebook" ? T_133 extends T_132["streams"][number] ? T_132 : never : never : never : never : never : never) ? T_131 extends ObjectDefinition & {
        readonly patch?: infer S;
    } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_131["kind"]}.patched`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly patch: S;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_134 ? T_134 extends F["objects"][number] ? T_134 extends ObjectDefinition ? "notebook" extends infer T_135 ? T_135 extends "notebook" ? T_135 extends T_134["streams"][number] ? T_134 : never : never : never : never : never : never) extends infer T_136 ? T_136 extends (F["objects"][number] extends infer T_137 ? T_137 extends F["objects"][number] ? T_137 extends ObjectDefinition ? "notebook" extends infer T_138 ? T_138 extends "notebook" ? T_138 extends T_137["streams"][number] ? T_137 : never : never : never : never : never : never) ? T_136 extends ObjectDefinition & {
        readonly post?: infer S_1;
    } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_136["kind"]}.posted`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly message: S_1;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_139 ? T_139 extends F["objects"][number] ? T_139 extends ObjectDefinition ? "notebook" extends infer T_140 ? T_140 extends "notebook" ? T_140 extends T_139["streams"][number] ? T_139 : never : never : never : never : never : never) extends infer T_141 ? T_141 extends (F["objects"][number] extends infer T_142 ? T_142 extends F["objects"][number] ? T_142 extends ObjectDefinition ? "notebook" extends infer T_143 ? T_143 extends "notebook" ? T_143 extends T_142["streams"][number] ? T_142 : never : never : never : never : never : never) ? T_141 extends ObjectDefinition & {
        readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
    } ? true extends T_141["delete" & keyof T_141] ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_141["kind"]}.removed`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: T_141["put"]["fields"]["id"];
        }>;
    }> : never : never : never : never))[]>, import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").String;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
    }>, never, never>, import("effect/Schema").Never, (import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"custom">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly custom: import("effect/Schema").Struct<{
                readonly type: import("effect/Schema").String;
                readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
            }>;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"reset">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"ready">;
        readonly id: import("effect/Schema").String;
        readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly notebook: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
                readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"document">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly document: import("effect/Schema").Struct<{
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly order: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly app_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly saved_etag: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
                readonly order_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly app_config_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly cell: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly code: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly name: import("effect/Schema").String;
                readonly config: import("effect/Schema").Struct<{
                    readonly column: import("effect/Schema").NullOr<import("effect/Schema").Number>;
                    readonly disabled: import("effect/Schema").Boolean;
                    readonly hide_code: import("effect/Schema").Boolean;
                    readonly expand_output: import("effect/Schema").Boolean;
                }>;
                readonly etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly version: import("effect/Schema").Number;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly runtime: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly marimo_version: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"starting">;
                    readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ready">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"stopping">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"ended">;
                    readonly ended_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"stopped">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly attachment: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly identity: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly kind: import("effect/Schema").String;
                readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly run: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
                readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
                readonly runtime_id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
                readonly origin: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"cells">;
                    readonly cell_ids: import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"code">;
                    readonly code: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"runtime">;
                }>]>;
                readonly created_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly message: import("effect/Schema").NullOr<import("effect/Schema").String>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>]>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly execution: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly run_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
                readonly runtime_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">>;
                readonly caused_by_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">>;
                readonly cell_id: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>;
                readonly code_fingerprint: import("effect/Schema").brand<import("effect/Schema").String, "CodeFingerprint">;
                readonly created_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                readonly state: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"queued">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"running">;
                    readonly started_at: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
                }>, import("effect/Schema").Struct<{
                    readonly status: import("effect/Schema").Literal<"completed">;
                    readonly started_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly completed_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
                    readonly outcome: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"succeeded">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"failed">;
                        readonly error: import("effect/Schema").Struct<{
                            readonly kind: import("effect/Schema").String;
                            readonly message: import("effect/Schema").String;
                            readonly source: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly severity: import("effect/Schema").Literals<readonly ["error", "warning", "information", "hint"]>;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly name: import("effect/Schema").NullOr<import("effect/Schema").String>;
                            readonly traceback: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly mimetype: import("effect/Schema").String;
                                readonly data: import("effect/Schema").String;
                            }>>;
                            readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                                readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                                readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                    readonly start: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                    readonly end: import("effect/Schema").Struct<{
                                        readonly line: import("effect/Schema").Number;
                                        readonly character: import("effect/Schema").Number;
                                    }>;
                                }>>;
                                readonly message: import("effect/Schema").String;
                            }>>;
                        }>;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"cancelled">;
                    }>, import("effect/Schema").Struct<{
                        readonly kind: import("effect/Schema").Literal<"skipped">;
                        readonly reason: import("effect/Schema").String;
                        readonly message: import("effect/Schema").String;
                        readonly related: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                            readonly cell_id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
                            readonly range: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                                readonly start: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                                readonly end: import("effect/Schema").Struct<{
                                    readonly line: import("effect/Schema").Number;
                                    readonly character: import("effect/Schema").Number;
                                }>;
                            }>>;
                            readonly message: import("effect/Schema").String;
                        }>>;
                    }>]>;
                    readonly depends_on: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                        readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                        readonly update: import("effect/Schema").Number;
                    }>>>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"output">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly output: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly media: import("effect/Schema").NullOr<import("effect/Schema").Struct<{
                    readonly mimetype: import("effect/Schema").String;
                    readonly data: import("effect/Schema").String;
                }>>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly console: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly content: import("effect/Schema").Union<readonly [import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"text">;
                    readonly stream: import("effect/Schema").Literals<readonly ["stdout", "stderr"]>;
                    readonly text: import("effect/Schema").String;
                }>, import("effect/Schema").Struct<{
                    readonly kind: import("effect/Schema").Literal<"media">;
                    readonly media: import("effect/Schema").Struct<{
                        readonly mimetype: import("effect/Schema").String;
                        readonly data: import("effect/Schema").String;
                    }>;
                }>]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"input">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly input: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly seq: import("effect/Schema").Number;
                readonly prompt: import("effect/Schema").String;
                readonly password: import("effect/Schema").Boolean;
                readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly variable: import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
                readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                readonly name: import("effect/Schema").String;
                readonly revision: import("effect/Schema").Struct<{
                    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
                    readonly update: import("effect/Schema").Number;
                }>;
                readonly type: import("effect/Schema").NullOr<import("effect/Schema").String>;
                readonly preview: import("effect/Schema").NullOr<import("effect/Schema").String>;
            }>;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"notebook.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"cell.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"runtime.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"attachment.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"run.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"execution.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"console.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<"variable.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
        }>;
    }> | ((F["objects"][number] extends infer T_144 ? T_144 extends F["objects"][number] ? T_144 extends ObjectDefinition ? "notebook" extends infer T_145 ? T_145 extends "notebook" ? T_145 extends T_144["streams"][number] ? T_144 : never : never : never : never : never : never) extends infer T_146 ? T_146 extends (F["objects"][number] extends infer T_147 ? T_147 extends F["objects"][number] ? T_147 extends ObjectDefinition ? "notebook" extends infer T_148 ? T_148 extends "notebook" ? T_148 extends T_147["streams"][number] ? T_147 : never : never : never : never : never : never) ? T_146 extends ObjectDefinition ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<T_146["kind"]>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & { readonly [K_8 in T_146["kind"]]: T_146["put"]; }>;
    }> : never : never : never) | ((F["objects"][number] extends infer T_149 ? T_149 extends F["objects"][number] ? T_149 extends ObjectDefinition ? "notebook" extends infer T_150 ? T_150 extends "notebook" ? T_150 extends T_149["streams"][number] ? T_149 : never : never : never : never : never : never) extends infer T_151 ? T_151 extends (F["objects"][number] extends infer T_152 ? T_152 extends F["objects"][number] ? T_152 extends ObjectDefinition ? "notebook" extends infer T_153 ? T_153 extends "notebook" ? T_153 extends T_152["streams"][number] ? T_152 : never : never : never : never : never : never) ? T_151 extends ObjectDefinition & {
        readonly patch?: infer S;
    } ? S extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_151["kind"]}.patched`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly patch: S;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_154 ? T_154 extends F["objects"][number] ? T_154 extends ObjectDefinition ? "notebook" extends infer T_155 ? T_155 extends "notebook" ? T_155 extends T_154["streams"][number] ? T_154 : never : never : never : never : never : never) extends infer T_156 ? T_156 extends (F["objects"][number] extends infer T_157 ? T_157 extends F["objects"][number] ? T_157 extends ObjectDefinition ? "notebook" extends infer T_158 ? T_158 extends "notebook" ? T_158 extends T_157["streams"][number] ? T_157 : never : never : never : never : never : never) ? T_156 extends ObjectDefinition & {
        readonly post?: infer S_1;
    } ? S_1 extends import("effect/Schema").Constraint ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_156["kind"]}.posted`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly message: S_1;
        } & {
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">;
        }>;
    }> : never : never : never : never) | ((F["objects"][number] extends infer T_159 ? T_159 extends F["objects"][number] ? T_159 extends ObjectDefinition ? "notebook" extends infer T_160 ? T_160 extends "notebook" ? T_160 extends T_159["streams"][number] ? T_159 : never : never : never : never : never : never) extends infer T_161 ? T_161 extends (F["objects"][number] extends infer T_162 ? T_162 extends F["objects"][number] ? T_162 extends ObjectDefinition ? "notebook" extends infer T_163 ? T_163 extends "notebook" ? T_163 extends T_162["streams"][number] ? T_162 : never : never : never : never : never : never) ? T_161 extends ObjectDefinition & {
        readonly put: import("./Objects.js").RemovableObjectDefinition["put"];
    } ? true extends T_161["delete" & keyof T_161] ? import("effect/Schema").Struct<{
        readonly event: import("effect/Schema").Literal<`${T_161["kind"]}.removed`>;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: import("effect/Schema").Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: T_161["put"]["fields"]["id"];
        }>;
    }> : never : never : never : never))["Type"]>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, never, never>, false>;
};
