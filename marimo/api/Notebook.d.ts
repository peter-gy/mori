import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema } from "effect/http-api";
import * as Problems from "../Problems.js";
export declare const Delete: HttpApiEndpoint.HttpApiEndpoint<"delete", "DELETE", "/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Edit: HttpApiEndpoint.HttpApiEndpoint<"edit", "POST", "/notebooks/:notebook_id/edits", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly changes: Schema.$Array<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"create_cell">;
        readonly cell: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly code: Schema.String;
            readonly name: Schema.optionalKey<Schema.String>;
            readonly config: Schema.optionalKey<Schema.Struct<{
                readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
                readonly disabled: Schema.optionalKey<Schema.Boolean>;
                readonly hide_code: Schema.optionalKey<Schema.Boolean>;
                readonly expand_output: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"replace_cell">;
        readonly base_etag: Schema.String;
        readonly cell: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly code: Schema.String;
            readonly name: Schema.optionalKey<Schema.String>;
            readonly config: Schema.optionalKey<Schema.Struct<{
                readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
                readonly disabled: Schema.optionalKey<Schema.Boolean>;
                readonly hide_code: Schema.optionalKey<Schema.Boolean>;
                readonly expand_output: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"delete_cell">;
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly base_etag: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"set_order">;
        readonly base_etag: Schema.String;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>]>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly document: Schema.Struct<{
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
        readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
        readonly order_etag: Schema.brand<Schema.String, "Etag">;
        readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
        readonly version: Schema.Number;
    }>;
    readonly cells: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly version: Schema.Number;
    }>>>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.PreconditionFailedProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Open: HttpApiEndpoint.HttpApiEndpoint<"open", "POST", "/notebooks/:notebook_id/open", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly url: Schema.String;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Reply: HttpApiEndpoint.HttpApiEndpoint<"reply", "POST", "/notebooks/:notebook_id/runtime/inputs/:input_id/reply", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly inputId: Schema.brand<Schema.String, "ItemId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly inputId: "input_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly value: Schema.String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ItemId">;
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
    readonly seq: Schema.Number;
    readonly prompt: Schema.String;
    readonly password: Schema.Boolean;
    readonly status: Schema.Literals<readonly ["pending", "answered", "cancelled"]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Interrupt: HttpApiEndpoint.HttpApiEndpoint<"interrupt", "POST", "/notebooks/:notebook_id/runtime/interrupt", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RuntimeId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly marimo_version: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"starting">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ready">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"stopping">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ended">;
        readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"stopped">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Cancel: HttpApiEndpoint.HttpApiEndpoint<"cancel", "DELETE", "/notebooks/:notebook_id/runtime/runs/:run_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly runId: Schema.brand<Schema.String, "RunId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly runId: "run_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RunId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly origin: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"cells">;
        readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"code">;
        readonly code: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"runtime">;
    }>]>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Restart: HttpApiEndpoint.HttpApiEndpoint<"restart", "POST", "/notebooks/:notebook_id/runtime/restart", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RuntimeId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly marimo_version: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"starting">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ready">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"stopping">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ended">;
        readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"stopped">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Run: HttpApiEndpoint.HttpApiEndpoint<"run", "POST", "/notebooks/:notebook_id/runtime/runs", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly cells: Schema.$Array<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly etag: Schema.optionalKey<Schema.brand<Schema.String, "Etag">>;
    }>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RunId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly origin: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"cells">;
        readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"code">;
        readonly code: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"runtime">;
    }>]>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.PreconditionFailedProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Execute: HttpApiEndpoint.HttpApiEndpoint<"execute", "POST", "/notebooks/:notebook_id/runtime/execute", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly code: Schema.String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RunId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly origin: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"cells">;
        readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"code">;
        readonly code: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"runtime">;
    }>]>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Start: HttpApiEndpoint.HttpApiEndpoint<"start", "PUT", "/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly decisions: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.decodeTo<Schema.Struct<{
    readonly status: Schema.Literal<200>;
    readonly body: Schema.toType<Schema.Codec<{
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
}>, Schema.Codec<{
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
}, never, never>, never, never> | Schema.decodeTo<Schema.Struct<{
    readonly status: Schema.Literal<202>;
    readonly body: Schema.toType<Schema.Codec<{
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
}>, Schema.Codec<{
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
}, never, never>, never, never>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.DecisionRequiredProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Stop: HttpApiEndpoint.HttpApiEndpoint<"stop", "DELETE", "/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RuntimeId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly marimo_version: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"starting">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ready">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"stopping">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ended">;
        readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"stopped">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Save: HttpApiEndpoint.HttpApiEndpoint<"save", "POST", "/notebooks/:notebook_id/save", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly decisions: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
    readonly expectedEtag: Schema.optionalKey<Schema.String>;
}>, {
    readonly idempotencyKey: "idempotency-key";
    readonly expectedEtag: "if-match";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly document: Schema.Struct<{
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
        readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
        readonly order_etag: Schema.brand<Schema.String, "Etag">;
        readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
        readonly version: Schema.Number;
    }>;
    readonly cells: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly version: Schema.Number;
    }>>>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.DecisionRequiredProblem | typeof Problems.PreconditionFailedProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const Update: HttpApiEndpoint.HttpApiEndpoint<"update", "PATCH", "/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly path: Schema.optionalKey<Schema.String>;
    readonly name: Schema.optionalKey<Schema.String>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "NotebookId">;
    readonly project_id: Schema.brand<Schema.String, "ProjectId">;
    readonly path: Schema.NullOr<Schema.String>;
    readonly name: Schema.String;
    readonly operations: Schema.$Array<Schema.String>;
    readonly modified_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const group: <E extends Schema.Constraint, const Endpoints extends readonly HttpApiEndpoint.Constraint[] = readonly []>(events: E, ...endpoints: Endpoints) => import("effect/http-api/HttpApiGroup").HttpApiGroup<"Notebook", [HttpApiEndpoint.HttpApiEndpoint<"delete", "DELETE", "/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"edit", "POST", "/notebooks/:notebook_id/edits", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly changes: Schema.$Array<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"create_cell">;
        readonly cell: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly code: Schema.String;
            readonly name: Schema.optionalKey<Schema.String>;
            readonly config: Schema.optionalKey<Schema.Struct<{
                readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
                readonly disabled: Schema.optionalKey<Schema.Boolean>;
                readonly hide_code: Schema.optionalKey<Schema.Boolean>;
                readonly expand_output: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"replace_cell">;
        readonly base_etag: Schema.String;
        readonly cell: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly code: Schema.String;
            readonly name: Schema.optionalKey<Schema.String>;
            readonly config: Schema.optionalKey<Schema.Struct<{
                readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
                readonly disabled: Schema.optionalKey<Schema.Boolean>;
                readonly hide_code: Schema.optionalKey<Schema.Boolean>;
                readonly expand_output: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"delete_cell">;
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly base_etag: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"set_order">;
        readonly base_etag: Schema.String;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>]>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly document: Schema.Struct<{
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
        readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
        readonly order_etag: Schema.brand<Schema.String, "Etag">;
        readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
        readonly version: Schema.Number;
    }>;
    readonly cells: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly version: Schema.Number;
    }>>>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.PreconditionFailedProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"events", "GET", "/notebooks/:notebook_id/events", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly kinds: Schema.optionalKey<Schema.String>;
    readonly runId: Schema.optionalKey<Schema.brand<Schema.String, "RunId">>;
}>, {
    readonly kinds: "kinds";
    readonly runId: "run_id";
}>>, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly cursor: Schema.optionalKey<Schema.String>;
    readonly attachmentIdentity: Schema.optionalKey<Schema.String>;
    readonly attachmentKind: Schema.optionalKey<Schema.String>;
    readonly attachmentName: Schema.optionalKey<Schema.String>;
}>, {
    readonly cursor: "last-event-id";
    readonly attachmentIdentity: "marimo-attachment-identity";
    readonly attachmentKind: "marimo-attachment-kind";
    readonly attachmentName: "marimo-attachment-name";
}>>, [Exclude<HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]>, HttpApiSchema.WithHeaders<Schema.Top, Schema.Top> | HttpApiSchema.StreamSchema | HttpApiSchema.Upgrade<Schema.Top>>] extends [never] ? HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> extends infer T ? T extends HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> ? T extends HttpApiSchema.StreamSchema ? T : never : never : never : (HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> extends infer T_1 ? T_1 extends HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> ? T_1 extends HttpApiSchema.StreamSchema ? T_1 : never : never : never) | Schema.toCodecJson<Exclude<HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]>, HttpApiSchema.WithHeaders<Schema.Top, Schema.Top> | HttpApiSchema.StreamSchema | HttpApiSchema.Upgrade<Schema.Top>>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"open", "POST", "/notebooks/:notebook_id/open", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly url: Schema.String;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"reply", "POST", "/notebooks/:notebook_id/runtime/inputs/:input_id/reply", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly inputId: Schema.brand<Schema.String, "ItemId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly inputId: "input_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly value: Schema.String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ItemId">;
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
    readonly seq: Schema.Number;
    readonly prompt: Schema.String;
    readonly password: Schema.Boolean;
    readonly status: Schema.Literals<readonly ["pending", "answered", "cancelled"]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"interrupt", "POST", "/notebooks/:notebook_id/runtime/interrupt", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RuntimeId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly marimo_version: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"starting">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ready">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"stopping">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ended">;
        readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"stopped">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"cancel", "DELETE", "/notebooks/:notebook_id/runtime/runs/:run_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly runId: Schema.brand<Schema.String, "RunId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly runId: "run_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RunId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly origin: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"cells">;
        readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"code">;
        readonly code: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"runtime">;
    }>]>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"restart", "POST", "/notebooks/:notebook_id/runtime/restart", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RuntimeId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly marimo_version: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"starting">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ready">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"stopping">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ended">;
        readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"stopped">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"run", "POST", "/notebooks/:notebook_id/runtime/runs", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly cells: Schema.$Array<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly etag: Schema.optionalKey<Schema.brand<Schema.String, "Etag">>;
    }>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RunId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly origin: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"cells">;
        readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"code">;
        readonly code: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"runtime">;
    }>]>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.PreconditionFailedProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"execute", "POST", "/notebooks/:notebook_id/runtime/execute", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly code: Schema.String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RunId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly origin: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"cells">;
        readonly cell_ids: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"code">;
        readonly code: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"runtime">;
    }>]>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"queued">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"running">;
        readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"completed">;
        readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly completed_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"succeeded">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"cancelled">;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"start", "PUT", "/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly decisions: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.decodeTo<Schema.Struct<{
    readonly status: Schema.Literal<200>;
    readonly body: Schema.toType<Schema.Codec<{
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
}>, Schema.Codec<{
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
}, never, never>, never, never> | Schema.decodeTo<Schema.Struct<{
    readonly status: Schema.Literal<202>;
    readonly body: Schema.toType<Schema.Codec<{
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
}>, Schema.Codec<{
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
}, never, never>, never, never>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.DecisionRequiredProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"stop", "DELETE", "/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RuntimeId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly marimo_version: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"starting">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ready">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"stopping">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ended">;
        readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"stopped">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>]>;
    }>]>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"save", "POST", "/notebooks/:notebook_id/save", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly decisions: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
    readonly expectedEtag: Schema.optionalKey<Schema.String>;
}>, {
    readonly idempotencyKey: "idempotency-key";
    readonly expectedEtag: "if-match";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly document: Schema.Struct<{
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
        readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
        readonly order_etag: Schema.brand<Schema.String, "Etag">;
        readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
        readonly version: Schema.Number;
    }>;
    readonly cells: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly version: Schema.Number;
    }>>>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.DecisionRequiredProblem | typeof Problems.PreconditionFailedProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"update", "PATCH", "/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly path: Schema.optionalKey<Schema.String>;
    readonly name: Schema.optionalKey<Schema.String>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "NotebookId">;
    readonly project_id: Schema.brand<Schema.String, "ProjectId">;
    readonly path: Schema.NullOr<Schema.String>;
    readonly name: Schema.String;
    readonly operations: Schema.$Array<Schema.String>;
    readonly modified_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, ...Endpoints][number], false>;
