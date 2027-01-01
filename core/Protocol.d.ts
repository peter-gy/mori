/**
 * The marimo host protocol that mori hosts serve, including its experimental features.
 *
 * {@link Api} is the protocol's HTTP API mounted under {@link basePath}, so a mori host
 * answers at the same URLs as marimo itself.
 *
 * @module
 */
import { Host, Notebook, Schemas } from "../marimo/experimental.js";
import type { Composite as CompositeSchema, Links as LinksSchema, Segment as SegmentSchema } from "../protocol/extensions/composite.js";
import type { OutputPreview } from "../protocol/extensions/output.js";
import { events } from "../protocol/Contract.js";
import type { Schema } from "effect";
import type { HttpApiEndpoint } from "effect/http-api";
export { Host, Notebook, Schemas };
export * as Problems from "../marimo/Problems.js";
export { Api, basePath, events } from "../protocol/Contract.js";
/** One route of an API and the operation it performs. */
export interface Route {
    readonly method: string;
    /** The path with parameters such as `:notebook_id`. */
    readonly path: string;
    /** The operation name, such as `notebook.edit`. */
    readonly operation: string;
}
/** An API whose routes {@link routes} lists, such as {@link Api}. */
export interface Routes {
    readonly groups: Readonly<Record<string, {
        readonly endpoints: Readonly<Record<string, HttpApiEndpoint.Top>>;
    }>>;
}
/** The routes of an API, each named by its operation. */
export declare const routes: (api: Routes) => ReadonlyArray<Route>;
/** Any event the catalog stream carries. */
export declare const CatalogEvent: Schema.Union<readonly (Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"reset">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"ready">;
    readonly id: import("effect/Schema").String;
    readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"project.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"notebook.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"runtime.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"attachment.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.composite">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "mori.composite": Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly engines: Schema.$Array<Schema.String>;
        }>;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.guide">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "mori.guide": Schema.Union<readonly [Schema.Struct<{
            readonly id: Schema.NonEmptyString;
            readonly source: Schema.String;
            readonly title: Schema.String;
            readonly body: Schema.String;
            readonly layer: Schema.Literal<"host">;
            readonly engines: Schema.NullOr<Schema.$Array<Schema.String>>;
        }>, Schema.Struct<{
            readonly id: Schema.NonEmptyString;
            readonly source: Schema.String;
            readonly title: Schema.String;
            readonly body: Schema.String;
            readonly layer: Schema.Literal<"project">;
            readonly project_id: Schema.brand<Schema.String, "ProjectId">;
        }>]> & {
            fields: {
                id: Schema.NonEmptyString;
            };
        };
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.composite.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: Schema.brand<Schema.String, "NotebookId">;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.guide.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: Schema.NonEmptyString;
    }>;
}>)[]>;
/** A decoded catalog stream event. */
export type CatalogEvent = typeof CatalogEvent.Type;
/** Any event a notebook stream carries. */
export declare const NotebookEvent: Schema.Union<readonly (Schema.Struct<{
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
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"reset">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"ready">;
    readonly id: import("effect/Schema").String;
    readonly data: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Never>;
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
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
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"notebook.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"cell.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"runtime.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RuntimeId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"attachment.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "AttachmentId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"run.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"execution.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"console.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
    }>;
}> | Schema.Struct<{
    readonly event: import("effect/Schema").Literal<"variable.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.binding">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "mori.binding": Schema.Struct<{
            readonly id: Schema.String;
            readonly label: Schema.optionalKey<Schema.NonEmptyString>;
            readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
            readonly revision: Schema.Int;
            readonly control: Schema.Union<readonly [Schema.Struct<{
                readonly kind: Schema.Literal<"number">;
                readonly min: Schema.Finite;
                readonly max: Schema.Finite;
                readonly step: Schema.Finite;
                readonly continuous: Schema.optionalKey<Schema.Literal<true>>;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"boolean">;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"text">;
            }>, Schema.Struct<{
                readonly kind: Schema.Literal<"json">;
            }>]>;
            readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
        }>;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.links">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "mori.links": Schema.Struct<{
            readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly host_id: Schema.String;
            readonly links: Schema.$Record<Schema.String, Schema.Struct<{
                readonly locator: Schema.String;
                readonly grant: Schema.NullOr<Schema.String>;
                readonly notebook: Schema.NullOr<Schema.Struct<{
                    readonly id: Schema.brand<Schema.String, "NotebookId">;
                    readonly name: Schema.String;
                    readonly path: Schema.String;
                }>>;
                readonly status: Schema.Literals<readonly ["resolving", "resolved", "unresolved", "ambiguous", "disconnected", "cyclic"]>;
                readonly message: Schema.NullOr<Schema.String>;
                readonly names: Schema.$Record<Schema.String, Schema.Struct<{
                    readonly source: Schema.String;
                    readonly state: Schema.Literals<readonly ["held", "pending", "unbound", "disconnected", "ended"]>;
                    readonly freshness: Schema.Literals<readonly ["current", "outdated", "unbound", "unknown"]>;
                    readonly samples: Schema.$Array<Schema.Struct<{
                        readonly local_revision: Schema.Struct<{
                            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                            readonly update: Schema.Number;
                        }>;
                        readonly source_revision: Schema.Struct<{
                            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                            readonly update: Schema.Number;
                        }>;
                        readonly digest: Schema.String;
                        readonly capture: Schema.Literals<readonly ["sample", "snapshot"]>;
                        readonly captured_at: Schema.brand<Schema.String, "Timestamp">;
                        readonly ancestry: Schema.$Array<Schema.Struct<{
                            readonly host_id: Schema.NullOr<Schema.String>;
                            readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
                            readonly cell_id: Schema.brand<Schema.String, "CellId">;
                            readonly name: Schema.String;
                            readonly locator: Schema.String;
                        }>>;
                        readonly depth: Schema.Int;
                    }>>;
                }>>;
            }>>;
        }>;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.segment">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "mori.segment": Schema.Struct<{
            readonly id: Schema.String;
            readonly run_id: Schema.brand<Schema.String, "RunId">;
            readonly engine: Schema.NullOr<Schema.String>;
            readonly execution_ids: Schema.$Array<Schema.brand<Schema.String, "ExecutionId">>;
            readonly inputs: Schema.$Array<Schema.Struct<{
                readonly name: Schema.String;
                readonly revision: Schema.Struct<{
                    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                    readonly update: Schema.Number;
                }>;
                readonly digest: Schema.String;
                readonly encoding: Schema.Literals<readonly ["json", "arrow"]>;
                readonly bytes: Schema.Int;
                readonly capture_ms: Schema.NullOr<Schema.Number>;
                readonly materialize_ms: Schema.NullOr<Schema.Number>;
            }>>;
        }>;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.syntax">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "mori.syntax": Schema.Struct<{
            readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly engine: Schema.NullOr<Schema.String>;
            readonly language: Schema.String;
            readonly cells: Schema.$Record<Schema.String, Schema.Struct<{
                readonly etag: Schema.brand<Schema.String, "Etag">;
                readonly engine: Schema.NullOr<Schema.String>;
                readonly language: Schema.String;
                readonly parameters: Schema.$Array<Schema.Struct<{
                    readonly name: Schema.String;
                    readonly range: Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>;
                    readonly literal: Schema.Union<readonly [Schema.Struct<{
                        readonly kind: Schema.Literal<"number">;
                        readonly value: Schema.Finite;
                        readonly integer: Schema.Boolean;
                    }>, Schema.Struct<{
                        readonly kind: Schema.Literal<"boolean">;
                        readonly value: Schema.Boolean;
                        readonly spelling: Schema.Tuple<readonly [Schema.String, Schema.String]>;
                    }>, Schema.Struct<{
                        readonly kind: Schema.Literal<"text">;
                        readonly value: Schema.String;
                        readonly quote: Schema.Literals<readonly ["\"", "'"]>;
                    }>]>;
                }>>;
                readonly sql: Schema.NullOr<Schema.Struct<{
                    readonly range: Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>;
                    readonly quoted: Schema.NullOr<Schema.Struct<{
                        readonly quote: Schema.NonEmptyString;
                        readonly escapes: Schema.Boolean;
                        readonly braces: Schema.Boolean;
                    }>>;
                }>>;
                readonly manual: Schema.Boolean;
                readonly reversible: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"analysis">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly analysis: Schema.Struct<{
            readonly notebook_id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
            readonly document_etag: import("effect/Schema").brand<import("effect/Schema").String, "Etag">;
            readonly cells: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Struct<{
                readonly defs: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly refs: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly parents: import("effect/Schema").optionalKey<import("effect/Schema").$Array<import("effect/Schema").brand<import("effect/Schema").String, "CellId">>>;
                readonly diagnostics: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                    readonly source: import("effect/Schema").String;
                    readonly kind: import("effect/Schema").String;
                    readonly severity: import("effect/Schema").Literals<readonly ["error", "warning", "information", "hint"]>;
                    readonly message: import("effect/Schema").String;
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
                }>>;
            }>>;
        }>;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.binding.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: Schema.String;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"mori.segment.removed">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly id: Schema.String;
    }>;
}>)[]>;
/** A decoded notebook stream event. */
export type NotebookEvent = typeof NotebookEvent.Type;
/** Any event either stream carries. */
export type Event = CatalogEvent | NotebookEvent;
/** The name of an event, such as `cell` or `cell.removed`. */
export type EventName = Event["event"];
/** The kinds `kinds` accepts, such as `cell`, `analysis`, or `custom`. */
export type ObjectKind = typeof events.ObjectKind.Type;
/** The engines of a composite notebook. */
export type Composite = typeof CompositeSchema.Type;
/** The link cells of a composite notebook and the samples they hold. */
export type Links = typeof LinksSchema.Type;
/** One engine segment of a composite run. */
export type Segment = typeof SegmentSchema.Type;
export type HostObject = Of<typeof Schemas.Host>;
export type Project = Of<typeof Schemas.Project>;
export type NotebookRecord = Of<typeof Schemas.Notebook>;
export type Document = Of<typeof Schemas.Document>;
export type Cell = Of<typeof Schemas.Cell>;
export type CellConfig = Of<typeof Schemas.CellConfig>;
export type CellInput = Of<typeof Schemas.CellInput>;
export type Change = Of<typeof Schemas.Change>;
export type EditResponse = Of<typeof Schemas.EditResponse>;
export type CellVersion = Of<typeof Schemas.CellVersion>;
export type Runtime = Of<typeof Schemas.Runtime>;
export type RuntimeState = Of<typeof Schemas.RuntimeState>;
export type Attachment = Of<typeof Schemas.Attachment>;
export type Run = Of<typeof Schemas.Run>;
export type RunOrigin = Of<typeof Schemas.RunOrigin>;
export type RunOutcome = Of<typeof Schemas.RunOutcome>;
export type Execution = Of<typeof Schemas.Execution>;
export type ExecutionOutcome = Of<typeof Schemas.ExecutionOutcome>;
export type Revision = Of<typeof Schemas.Revision>;
export type Media = Of<typeof Schemas.Media>;
export type Output = Of<typeof Schemas.Output>;
/** A reference to the full text of a retained output. */
export type Preview = typeof OutputPreview.Type;
export type Console = Of<typeof Schemas.Console>;
export type ConsoleContent = Of<typeof Schemas.ConsoleContent>;
export type Variable = Of<typeof Schemas.Variable>;
export type Input = Of<typeof Schemas.Input>;
export type Analysis = Of<typeof Schemas.Analysis>;
export type CellAnalysis = Of<typeof Schemas.CellAnalysis>;
export type Decision = Of<typeof Schemas.Decision>;
export type HostRecord = Of<typeof Schemas.HostRecord>;
export type Json = Of<typeof Schemas.Custom>["data"];
export type NotebookId = Of<typeof Schemas.NotebookId>;
export type ProjectId = Of<typeof Schemas.ProjectId>;
export type CellId = Of<typeof Schemas.CellId>;
export type RunId = Of<typeof Schemas.RunId>;
export type ExecutionId = Of<typeof Schemas.ExecutionId>;
export type ItemId = Of<typeof Schemas.ItemId>;
export type RuntimeId = Of<typeof Schemas.RuntimeId>;
export type AttachmentId = Of<typeof Schemas.AttachmentId>;
export type Etag = Of<typeof Schemas.Etag>;
export type CodeFingerprint = Of<typeof Schemas.CodeFingerprint>;
export type Timestamp = Of<typeof Schemas.Timestamp>;
/** The decoded type of a protocol schema. */
export type Of<S extends Schema.Top> = S["Type"];
