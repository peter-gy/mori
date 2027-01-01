export { Custom } from "./model/Events.js";
export declare const CatalogStreamEvent: import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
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
}>)[]>, NotebookStreamEvent: import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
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
}>)[]>, Event: import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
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
}>)[]>, ObjectKind: import("effect/Schema").Literals<readonly [...string[], "custom"]>;
