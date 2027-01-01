import type { SchemaRepresentation } from "effect";
import { Api } from "./stable.js";
export { Create, group, HostToken, RequestValidation } from "./api/Host.js";
export { Api };
export declare const Group: import("effect/http-api/HttpApiGroup").HttpApiGroup<"Host", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"create", "POST", "/notebooks", never, never, import("effect/Schema").toCodecJson<import("effect/Schema").Struct<{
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
}>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never>, false>;
export declare const Events: import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/events", never, import("effect/Schema").toCodecStringTree<import("effect/Schema").encodeKeys<import("effect/Schema").Struct<{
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
}>, import("effect/Schema").toCodecJson<typeof import("./Problems.js").InvalidRequestProblem | typeof import("./Problems.js").ForbiddenProblem | typeof import("./Problems.js").NotFoundProblem | typeof import("./Problems.js").InternalProblem>, import("./api/Host.js").RequestValidation | import("./api/Host.js").HostToken, never>;
export declare const StreamEvent: import("effect/Schema").Union<readonly (import("effect/Schema").Struct<{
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
export type StreamEvent = typeof StreamEvent.Type;
/**
 * How `OpenApi.fromApi` names the schemas of this protocol.
 *
 * Effect calls the wire schema of a class `<Class>Encoded`, so a problem would
 * be published as `NotFoundProblemEncoded`. With this policy it is published
 * as `NotFoundProblem`, the name of its class.
 *
 * ```ts
 * OpenApi.fromApi(Host.Api, { referencePolicy: Host.referencePolicy });
 * ```
 */
export declare const referencePolicy: SchemaRepresentation.ReferencePolicy;
