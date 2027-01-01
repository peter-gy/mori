export declare const Api: import("effect/http-api/HttpApi").HttpApi<"Host", import("effect/http-api/HttpApiGroup").HttpApiGroup<"Notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"delete", "DELETE", "/notebooks/:notebook_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, import("effect/Schema").toCodecJson<import("effect/Schema").Void>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"edit", "POST", "/notebooks/:notebook_id/edits", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"open", "POST", "/notebooks/:notebook_id/open", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
    readonly url: import("effect/Schema").String;
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"reply", "POST", "/notebooks/:notebook_id/runtime/inputs/:input_id/reply", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"interrupt", "POST", "/notebooks/:notebook_id/runtime/interrupt", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"cancel", "DELETE", "/notebooks/:notebook_id/runtime/runs/:run_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"restart", "POST", "/notebooks/:notebook_id/runtime/restart", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"run", "POST", "/notebooks/:notebook_id/runtime/runs", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"execute", "POST", "/notebooks/:notebook_id/runtime/execute", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"start", "PUT", "/notebooks/:notebook_id/runtime", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}, never, never>, never, never>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").DecisionRequiredProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"stop", "DELETE", "/notebooks/:notebook_id/runtime", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").NoRuntimeProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"save", "POST", "/notebooks/:notebook_id/save", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").DecisionRequiredProblem | typeof import("./Problems.js").PreconditionFailedProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"update", "PATCH", "/notebooks/:notebook_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/notebooks/:notebook_id/events", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>)[]>, import("effect/Schema").Struct<{
    readonly event: import("effect/Schema").String;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
}>, never, never>, import("effect/Schema").Never, {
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
        readonly time: string & import("effect/Brand").Brand<"Timestamp">;
        readonly custom: {
            readonly type: string;
            readonly data: import("effect/Schema").Json;
        };
        readonly request_id?: string;
    };
    readonly event: "custom";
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "notebook";
    readonly id?: string;
} | {
    readonly data: {
        readonly document: {
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
            readonly app_config: {
                readonly [x: string]: import("effect/Schema").Json;
            };
            readonly etag: string & import("effect/Brand").Brand<"Etag">;
            readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
            readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
            readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
            readonly version: number;
        };
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
                    readonly kind: "cancelled";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                };
            };
        };
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
                    readonly kind: "cancelled";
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
            readonly status: "cancelled" | "pending" | "answered";
        };
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "variable";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "notebook.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"CellId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "cell.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "runtime.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"AttachmentId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "attachment.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"RunId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "run.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"ExecutionId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "execution.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"ItemId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "console.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"ItemId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "variable.removed";
    readonly id?: string;
}>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never>, false> | import("effect/http-api/HttpApiGroup").HttpApiGroup<"Host", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"create", "POST", "/notebooks", never, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/events", never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>)[]>, import("effect/Schema").Struct<{
    readonly event: import("effect/Schema").String;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
}>, never, never>, import("effect/Schema").Never, {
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "attachment";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"ProjectId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "project.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "notebook.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "runtime.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"AttachmentId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "attachment.removed";
    readonly id?: string;
}>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, import("./Host.js").RequestValidation | import("./Host.js").HostToken, never>, false>>, events: {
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
    }>)[]>;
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
    }>)[]>;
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
    }>)[]>;
    ObjectKind: import("effect/Schema").Literals<readonly [...string[], "custom"]>;
}, notebookGroup: import("effect/http-api/HttpApiGroup").HttpApiGroup<"Notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"delete", "DELETE", "/notebooks/:notebook_id", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").ConflictProblem | typeof import("./Problems.js").InternalProblem | typeof import("./Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/notebooks/:notebook_id/events", import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>)[]>, import("effect/Schema").Struct<{
    readonly event: import("effect/Schema").String;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
}>, never, never>, import("effect/Schema").Never, {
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
        readonly time: string & import("effect/Brand").Brand<"Timestamp">;
        readonly custom: {
            readonly type: string;
            readonly data: import("effect/Schema").Json;
        };
        readonly request_id?: string;
    };
    readonly event: "custom";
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "notebook";
    readonly id?: string;
} | {
    readonly data: {
        readonly document: {
            readonly notebook_id: string & import("effect/Brand").Brand<"NotebookId">;
            readonly order: readonly (string & import("effect/Brand").Brand<"CellId">)[];
            readonly app_config: {
                readonly [x: string]: import("effect/Schema").Json;
            };
            readonly etag: string & import("effect/Brand").Brand<"Etag">;
            readonly saved_etag: (string & import("effect/Brand").Brand<"Etag">) | null;
            readonly order_etag: string & import("effect/Brand").Brand<"Etag">;
            readonly app_config_etag: string & import("effect/Brand").Brand<"Etag">;
            readonly version: number;
        };
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
                    readonly kind: "cancelled";
                } | {
                    readonly kind: "failed";
                    readonly message: string | null;
                };
            };
        };
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
                    readonly kind: "cancelled";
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
            readonly status: "cancelled" | "pending" | "answered";
        };
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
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
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "variable";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"NotebookId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "notebook.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"CellId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "cell.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"RuntimeId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "runtime.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"AttachmentId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "attachment.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"RunId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "run.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"ExecutionId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "execution.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"ItemId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "console.removed";
    readonly id?: string;
} | {
    readonly data: {
        readonly id: string & import("effect/Brand").Brand<"ItemId">;
        readonly time?: string & import("effect/Brand").Brand<"Timestamp">;
        readonly request_id?: string;
    };
    readonly event: "variable.removed";
    readonly id?: string;
}>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, never, never>, false>;
