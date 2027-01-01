/** The objects a host publishes and the event streams that carry each. */
import type { Schema } from "effect";
/** The catalog stream is `/events`. A notebook stream is `/notebooks/{notebook_id}/events`. */
export type StreamName = "catalog" | "notebook";
type Identified = Schema.Constraint & {
    readonly fields: {
        readonly id: Schema.Constraint;
    };
    readonly Type: {
        readonly id: unknown;
    };
};
export type ObjectDefinition = {
    /** The full record uses this name for both the event and the field in `data`. */
    readonly kind: string;
    readonly streams: ReadonlyArray<StreamName>;
    readonly removable?: never;
} & ({
    readonly put: Schema.Constraint;
    readonly patch?: never;
    readonly post?: never;
    readonly delete?: false;
} | {
    readonly put: Identified;
    readonly patch?: Identified;
    readonly post?: Identified;
    readonly delete?: boolean;
});
export type RemovableObjectDefinition = ObjectDefinition & {
    readonly delete: true;
};
export declare const objects: readonly [{
    readonly kind: "host";
    readonly put: Schema.Struct<{
        readonly operations: Schema.$Array<Schema.String>;
    }>;
    readonly streams: readonly ["catalog"];
}, {
    readonly kind: "project";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "ProjectId">;
        readonly name: Schema.String;
        readonly root: Schema.NullOr<Schema.String>;
        readonly status: Schema.Literals<readonly ["indexing", "indexed", "partial"]>;
        readonly message: Schema.NullOr<Schema.String>;
        readonly operations: Schema.$Array<Schema.String>;
    }>;
    readonly streams: readonly ["catalog"];
    readonly delete: true;
}, {
    readonly kind: "notebook";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "NotebookId">;
        readonly project_id: Schema.brand<Schema.String, "ProjectId">;
        readonly path: Schema.NullOr<Schema.String>;
        readonly name: Schema.String;
        readonly operations: Schema.$Array<Schema.String>;
        readonly modified_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    }>;
    readonly streams: readonly ["catalog", "notebook"];
    readonly delete: true;
}, {
    readonly kind: "document";
    readonly put: Schema.Struct<{
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
        readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
        readonly order_etag: Schema.brand<Schema.String, "Etag">;
        readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
        readonly version: Schema.Number;
    }>;
    readonly streams: readonly ["notebook"];
}, {
    readonly kind: "cell";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly code: Schema.NullOr<Schema.String>;
        readonly name: Schema.String;
        readonly config: Schema.Struct<{
            readonly column: Schema.NullOr<Schema.Number>;
            readonly disabled: Schema.Boolean;
            readonly hide_code: Schema.Boolean;
            readonly expand_output: Schema.Boolean;
        }>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly version: Schema.Number;
    }>;
    readonly streams: readonly ["notebook"];
    readonly delete: true;
}, {
    readonly kind: "runtime";
    readonly put: Schema.Struct<{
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
    }>;
    readonly streams: readonly ["catalog", "notebook"];
    readonly delete: true;
}, {
    readonly kind: "attachment";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "AttachmentId">;
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly identity: Schema.NullOr<Schema.String>;
        readonly kind: Schema.String;
        readonly name: Schema.NullOr<Schema.String>;
        readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    }>;
    readonly streams: readonly ["catalog", "notebook"];
    readonly delete: true;
}, {
    readonly kind: "run";
    readonly put: Schema.Struct<{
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
    }>;
    readonly streams: readonly ["notebook"];
    readonly delete: true;
}, {
    readonly kind: "execution";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "ExecutionId">;
        readonly run_id: Schema.NullOr<Schema.brand<Schema.String, "RunId">>;
        readonly runtime_id: Schema.NullOr<Schema.brand<Schema.String, "RuntimeId">>;
        readonly caused_by_id: Schema.NullOr<Schema.brand<Schema.String, "ExecutionId">>;
        readonly cell_id: Schema.NullOr<Schema.brand<Schema.String, "CellId">>;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly created_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly state: Schema.Union<readonly [Schema.Struct<{
            readonly status: Schema.Literal<"queued">;
        }>, Schema.Struct<{
            readonly status: Schema.Literal<"running">;
            readonly started_at: Schema.brand<Schema.String, "Timestamp">;
        }>, Schema.Struct<{
            readonly status: Schema.Literal<"completed">;
            readonly started_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
            readonly completed_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
            readonly outcome: Schema.Union<readonly [Schema.Struct<{
                readonly kind: Schema.Literal<"succeeded">;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"failed">;
                readonly error: Schema.Struct<{
                    readonly kind: Schema.String;
                    readonly message: Schema.String;
                    readonly source: Schema.NullOr<Schema.String>;
                    readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
                    readonly range: Schema.NullOr<Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>>;
                    readonly name: Schema.NullOr<Schema.String>;
                    readonly traceback: Schema.NullOr<Schema.Struct<{
                        readonly mimetype: Schema.String;
                        readonly data: Schema.String;
                    }>>;
                    readonly related: Schema.$Array<Schema.Struct<{
                        readonly cell_id: Schema.brand<Schema.String, "CellId">;
                        readonly range: Schema.NullOr<Schema.Struct<{
                            readonly start: Schema.Struct<{
                                readonly line: Schema.Number;
                                readonly character: Schema.Number;
                            }>;
                            readonly end: Schema.Struct<{
                                readonly line: Schema.Number;
                                readonly character: Schema.Number;
                            }>;
                        }>>;
                        readonly message: Schema.String;
                    }>>;
                }>;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"cancelled">;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"skipped">;
                readonly reason: Schema.String;
                readonly message: Schema.String;
                readonly related: Schema.$Array<Schema.Struct<{
                    readonly cell_id: Schema.brand<Schema.String, "CellId">;
                    readonly range: Schema.NullOr<Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>>;
                    readonly message: Schema.String;
                }>>;
            }>]>;
            readonly depends_on: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
                readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                readonly update: Schema.Number;
            }>>>;
        }>]>;
    }>;
    readonly streams: readonly ["notebook"];
    readonly delete: true;
}, {
    readonly kind: "output";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "ItemId">;
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly media: Schema.NullOr<Schema.Struct<{
            readonly mimetype: Schema.String;
            readonly data: Schema.String;
        }>>;
    }>;
    readonly streams: readonly ["notebook"];
}, {
    readonly kind: "console";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "ItemId">;
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly seq: Schema.Number;
        readonly content: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"text">;
            readonly stream: Schema.Literals<readonly ["stdout", "stderr"]>;
            readonly text: Schema.String;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"media">;
            readonly media: Schema.Struct<{
                readonly mimetype: Schema.String;
                readonly data: Schema.String;
            }>;
        }>]>;
    }>;
    readonly streams: readonly ["notebook"];
    readonly delete: true;
}, {
    readonly kind: "input";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "ItemId">;
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly seq: Schema.Number;
        readonly prompt: Schema.String;
        readonly password: Schema.Boolean;
        readonly status: Schema.Literals<readonly ["pending", "answered", "cancelled"]>;
    }>;
    readonly streams: readonly ["notebook"];
}, {
    readonly kind: "variable";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "ItemId">;
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly name: Schema.String;
        readonly revision: Schema.Struct<{
            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
            readonly update: Schema.Number;
        }>;
        readonly type: Schema.NullOr<Schema.String>;
        readonly preview: Schema.NullOr<Schema.String>;
    }>;
    readonly streams: readonly ["notebook"];
    readonly delete: true;
}];
export {};
