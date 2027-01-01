/** The HTTP operations and stream records shared by mori hosts and clients.
 *
 * mori adds to marimo's host protocol through host API extensions. Each one lives in
 * `extensions/`, declares its records and routes with `defineHostExtension`, and has
 * its spec and conformance tests under the package's `extensions/<name>`. Schemas that
 * mori's clients keep in a notebook's app config, such as the canvas, live in `config/`
 * and travel through the `mori.notebook` extension.
 *
 * @module
 */
import { Host } from "../marimo/experimental.js";
import type { StreamName } from "../marimo/Objects.js";
import { Effect, Schema } from "effect";
import { HttpApi } from "effect/http-api";
import type { HttpApiGroup } from "effect/http-api";
export { eventNames, kindOf } from "./Events.js";
/** mori's host API extensions, the ones a host package adds to the core's last. */
export declare const extensions: readonly [{
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.value", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"read", "GET", "/extensions/mori.value/notebooks/:notebook_id/value", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly name: Schema.String;
        readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
        readonly update: Schema.Int;
    }>, {
        readonly name: "name";
        readonly executionId: "execution_id";
        readonly update: "update";
    }>>, never, Schema.toCodecStringTree<Schema.Struct<{
        readonly accept: Schema.optionalKey<Schema.String>;
    }>>, import("effect/http-api/HttpApiSchema").StreamUint8Array | import("effect/http-api/HttpApiSchema").WithHeaders<Schema.toCodecJson<Schema.Union<readonly [Schema.Null, Schema.Boolean, Schema.Finite, Schema.String, Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>, Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>]>>, Schema.toCodecStringTree<Schema.Struct<{
        "mori-capture": Schema.Literals<readonly ["sample", "snapshot"]>;
        "mori-digest": Schema.String;
        "mori-captured-at": Schema.brand<Schema.String, "Timestamp">;
    }>>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("./extensions/values.js").StaleRevisionProblem | typeof import("./extensions/values.js").NotAcceptableProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.value";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.relation", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"query", "POST", "/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly executionId: "execution_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
        readonly query: Schema.Union<readonly [Schema.Struct<{
            readonly search: Schema.optionalKey<Schema.String>;
            readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
                readonly value: Schema.String;
            }>, Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
            }>]>>>;
            readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
            readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
                readonly column: Schema.Int;
                readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
            }>>>;
            readonly kind: Schema.Literal<"page">;
            readonly offset: Schema.Int;
            readonly limit: Schema.Int;
            readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
        }>, Schema.Struct<{
            readonly search: Schema.optionalKey<Schema.String>;
            readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
                readonly value: Schema.String;
            }>, Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
            }>]>>>;
            readonly kind: Schema.Literal<"profile">;
            readonly column: Schema.Int;
        }>]>;
    }>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly total: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
        readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
        readonly total: Schema.Int;
        readonly distinct: Schema.Int;
        readonly nulls: Schema.Int;
        readonly min: Schema.NullOr<Schema.String>;
        readonly max: Schema.NullOr<Schema.String>;
        readonly top: Schema.$Array<Schema.Struct<{
            readonly value: Schema.String;
            readonly count: Schema.Int;
        }>>;
        readonly bins: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly low: Schema.String;
            readonly high: Schema.String;
            readonly count: Schema.Int;
        }>>>;
    }>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/relations.js").StaleRelationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"export", "POST", "/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/export", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly executionId: "execution_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
        readonly format: Schema.Literals<readonly ["parquet", "sql"]>;
        readonly selection: Schema.Struct<{
            readonly search: Schema.optionalKey<Schema.String>;
            readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
                readonly value: Schema.String;
            }>, Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
            }>]>>>;
            readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
            readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
                readonly column: Schema.Int;
                readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
            }>>>;
        }>;
    }>>, never, import("effect/http-api/HttpApiSchema").StreamUint8Array, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/relations.js").StaleRelationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.relation";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.output", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"read", "GET", "/extensions/mori.output/notebooks/:notebook_id/outputs/:output_id/text", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly outputId: Schema.brand<Schema.String, "ItemId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly outputId: "output_id";
    }>>, Schema.toCodecStringTree<Schema.Struct<{
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriOutputRevision">;
    }>>, never, never, Schema.toCodecJson<Schema.String>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.output";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.binding", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"commit", "POST", "/extensions/mori.binding/notebooks/:notebook_id/bindings/:id/commit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly id: Schema.String;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
        readonly revision: Schema.Int;
        readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly idempotencyKey: Schema.NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, Schema.toCodecJson<Schema.Struct<{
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
    }>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("./extensions/bindings.js").StaleBindingProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, never, never>, false>];
    objects: readonly {
        readonly kind: "mori.binding";
        readonly put: Schema.Struct<{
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
        readonly streams: readonly ["notebook"];
        readonly delete: true;
    }[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.binding";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.cell", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"try", "POST", "/extensions/mori.cell/notebooks/:notebook_id/cells/:id/try", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly id: Schema.brand<Schema.String, "CellId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly base_etag: Schema.brand<Schema.String, "Etag">;
        readonly code: Schema.String;
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly idempotencyKey: Schema.NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"accepted">;
        readonly edit: Schema.Struct<{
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
        }>;
        readonly run_id: Schema.NullOr<Schema.brand<Schema.String, "RunId">>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"refused">;
        readonly cell_id: Schema.brand<Schema.String, "CellId">;
        readonly error: Schema.Struct<{
            readonly source: Schema.String;
            readonly kind: Schema.String;
            readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
            readonly message: Schema.String;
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
        readonly kind: Schema.Literal<"stopped">;
        readonly by: Schema.Literals<readonly ["interrupt", "newer-try", "other-work"]>;
    }>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.cell";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.result", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"solve", "POST", "/extensions/mori.result/notebooks/:notebook_id/solve", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly cell_id: Schema.brand<Schema.String, "CellId">;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly place: Schema.optionalKey<Schema.Struct<{
            readonly part: Schema.Int;
            readonly series: Schema.optionalKey<Schema.Int>;
            readonly point: Schema.optionalKey<Schema.Int>;
        }>>;
        readonly target: Schema.Finite;
        readonly within: Schema.optionalKey<Schema.Finite>;
        readonly time_ms: Schema.optionalKey<Schema.Int>;
        readonly input: Schema.optionalKey<Schema.String>;
    }>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
        readonly input: Schema.String;
        readonly value: Schema.Finite;
        readonly result: Schema.Finite;
        readonly text: Schema.String;
        readonly kind: Schema.Literal<"found">;
    }>, Schema.Struct<{
        readonly input: Schema.String;
        readonly value: Schema.Finite;
        readonly result: Schema.Finite;
        readonly text: Schema.String;
        readonly kind: Schema.Literals<readonly ["closest", "most", "least"]>;
        readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"unrelated">;
        readonly input: Schema.String;
        readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"refused">;
        readonly reason: Schema.Literals<readonly ["outdated", "no-number", "no-input", "several-inputs", "fails", "too-long", "varies"]>;
        readonly message: Schema.String;
        readonly inputs: Schema.$Array<Schema.String>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"stopped">;
    }>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.result";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"configure", "POST", "/extensions/mori.notebook/notebooks/:notebook_id/app-config", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly base_etag: Schema.brand<Schema.String, "Etag">;
        readonly set: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
        readonly remove: Schema.optionalKey<Schema.$Array<Schema.String>>;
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
    }>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.notebook";
}, {
    groups: readonly [];
    objects: readonly {
        readonly kind: "mori.guide";
        readonly put: Schema.Union<readonly [Schema.Struct<{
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
        readonly streams: readonly ["catalog"];
        readonly delete: true;
    }[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.guide";
}, {
    groups: readonly [];
    objects: readonly {
        readonly kind: "mori.syntax";
        readonly put: Schema.Struct<{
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
        readonly streams: readonly ["notebook"];
    }[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.syntax";
}, {
    groups: readonly [];
    objects: readonly ({
        readonly kind: "mori.composite";
        readonly put: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly engines: Schema.$Array<Schema.String>;
        }>;
        readonly streams: readonly ["catalog"];
        readonly delete: true;
    } | {
        readonly kind: "mori.links";
        readonly put: Schema.Struct<{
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
        readonly streams: readonly ["notebook"];
        readonly delete?: never;
    } | {
        readonly kind: "mori.segment";
        readonly put: Schema.Struct<{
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
        readonly streams: readonly ["notebook"];
        readonly delete: true;
    })[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.composite";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.sql", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"catalog", "GET", "/extensions/mori.sql/notebooks/:notebook_id/catalog", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
        readonly dialect: Schema.String;
        readonly version: Schema.String;
        readonly schemas: Schema.$Array<Schema.String>;
        readonly relations: Schema.$Array<Schema.Struct<{
            readonly schema: Schema.String;
            readonly name: Schema.String;
            readonly kind: Schema.Literals<readonly ["table", "view"]>;
            readonly reference: Schema.String;
            readonly revision: Schema.optionalKey<Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">>;
            readonly definition: Schema.String;
            readonly columns: Schema.$Array<Schema.Struct<{
                readonly name: Schema.String;
                readonly type: Schema.String;
                readonly primary: Schema.optionalKey<Schema.Boolean>;
                readonly required: Schema.optionalKey<Schema.Boolean>;
                readonly foreign: Schema.optionalKey<Schema.String>;
            }>>;
            readonly cell: Schema.NullOr<Schema.Struct<{
                readonly id: Schema.brand<Schema.String, "CellId">;
                readonly etag: Schema.brand<Schema.String, "Etag">;
            }>>;
        }>>;
    }>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"queryCatalog", "POST", "/extensions/mori.sql/notebooks/:notebook_id/catalog/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly reference: Schema.NonEmptyString;
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">;
        readonly query: Schema.Union<readonly [Schema.Struct<{
            readonly search: Schema.optionalKey<Schema.String>;
            readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
                readonly value: Schema.String;
            }>, Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
            }>]>>>;
            readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
            readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
                readonly column: Schema.Int;
                readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
            }>>>;
            readonly kind: Schema.Literal<"page">;
            readonly offset: Schema.Int;
            readonly limit: Schema.Int;
            readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
        }>, Schema.Struct<{
            readonly search: Schema.optionalKey<Schema.String>;
            readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
                readonly value: Schema.String;
            }>, Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
            }>]>>>;
            readonly kind: Schema.Literal<"profile">;
            readonly column: Schema.Int;
        }>]>;
    }>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly total: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
        readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
        readonly total: Schema.Int;
        readonly distinct: Schema.Int;
        readonly nulls: Schema.Int;
        readonly min: Schema.NullOr<Schema.String>;
        readonly max: Schema.NullOr<Schema.String>;
        readonly top: Schema.$Array<Schema.Struct<{
            readonly value: Schema.String;
            readonly count: Schema.Int;
        }>>;
        readonly bins: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly low: Schema.String;
            readonly high: Schema.String;
            readonly count: Schema.Int;
        }>>>;
    }>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/sql.js").StaleCatalogRelationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"preview", "POST", "/extensions/mori.sql/notebooks/:notebook_id/preview", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly code: Schema.String;
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly mimetype: Schema.String;
        readonly data: Schema.String;
    }>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false>, HttpApiGroup.HttpApiGroup<"mori.sql.projects", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"sources", "GET", "/extensions/mori.sql/projects/:project_id/sources", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly projectId: Schema.brand<Schema.String, "ProjectId">;
    }>, {
        readonly projectId: "project_id";
    }>>, never, never, never, Schema.toCodecJson<Schema.$Array<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "NotebookId">;
        readonly name: Schema.String;
        readonly path: Schema.NullOr<Schema.String>;
        readonly dialect: Schema.Literals<readonly ["duckdb", "sqlite"]>;
        readonly mode: Schema.Literals<readonly ["database", "snapshot"]>;
    }>>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"join", "POST", "/extensions/mori.sql/projects/:project_id/join", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly projectId: Schema.brand<Schema.String, "ProjectId">;
    }>, {
        readonly projectId: "project_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly left: Schema.brand<Schema.String, "NotebookId">;
        readonly right: Schema.brand<Schema.String, "NotebookId">;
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
    }>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.sql";
}, {
    groups: readonly [HttpApiGroup.HttpApiGroup<"mori.files.projects", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"formats", "GET", "/extensions/mori.files/projects/:project_id/formats", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly projectId: Schema.brand<Schema.String, "ProjectId">;
    }>, {
        readonly projectId: "project_id";
    }>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
        readonly formats: Schema.$Array<Schema.Struct<{
            readonly extension: Schema.String;
            readonly label: Schema.String;
        }>>;
        readonly max_bytes: Schema.Int;
    }>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"import", "POST", "/extensions/mori.files/projects/:project_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly projectId: Schema.brand<Schema.String, "ProjectId">;
    }>, {
        readonly projectId: "project_id";
    }>>, Schema.toCodecStringTree<Schema.Struct<{
        readonly filename: Schema.NonEmptyString;
    }>>, Schema.toCodecJson<Schema.Uint8Array>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
    }>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.files";
}];
/** The stream event schemas served by mori hosts, including mori's extensions. */
export declare const events: {
    CatalogStreamEvent: Schema.Union<readonly (Schema.Struct<{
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
    NotebookStreamEvent: Schema.Union<readonly (Schema.Struct<{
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
    Event: Schema.Union<readonly (Schema.Struct<{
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
        readonly event: Schema.Literal<"mori.composite.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: Schema.Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: Schema.brand<Schema.String, "NotebookId">;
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
    ObjectKind: import("effect/Schema").Literals<readonly [...string[], "custom"]>;
};
/** The stream event schemas a client recognizes, including stock marimo extensions. */
export declare const clientEvents: {
    CatalogStreamEvent: Schema.Union<readonly (Schema.Struct<{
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
    NotebookStreamEvent: Schema.Union<readonly (Schema.Struct<{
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
        readonly event: Schema.Literal<"marimo.configuration">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: Schema.Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly "marimo.configuration": Schema.Struct<{
                readonly effective_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                readonly source_values: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>>;
                readonly sources: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").String;
                    readonly label: import("effect/Schema").String;
                    readonly writable: import("effect/Schema").Boolean;
                }>>;
                readonly provenance: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                    readonly path: import("effect/Schema").$Array<import("effect/Schema").String>;
                    readonly source_id: import("effect/Schema").String;
                }>>;
            }>;
        }>;
    }> | Schema.Struct<{
        readonly event: Schema.Literal<"marimo.breakpoints">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: Schema.Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly "marimo.breakpoints": Schema.Struct<{
                readonly cells: import("effect/Schema").$Record<import("effect/Schema").brand<import("effect/Schema").String, "CellId">, import("effect/Schema").$Array<import("effect/Schema").Number>>;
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
    Event: Schema.Union<readonly (Schema.Struct<{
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
        readonly event: Schema.Literal<"marimo.configuration">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: Schema.Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly "marimo.configuration": Schema.Struct<{
                readonly effective_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
                readonly source_values: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>>;
                readonly sources: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                    readonly id: import("effect/Schema").String;
                    readonly label: import("effect/Schema").String;
                    readonly writable: import("effect/Schema").Boolean;
                }>>;
                readonly provenance: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                    readonly path: import("effect/Schema").$Array<import("effect/Schema").String>;
                    readonly source_id: import("effect/Schema").String;
                }>>;
            }>;
        }>;
    }> | Schema.Struct<{
        readonly event: Schema.Literal<"marimo.breakpoints">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: Schema.Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly "marimo.breakpoints": Schema.Struct<{
                readonly cells: import("effect/Schema").$Record<import("effect/Schema").brand<import("effect/Schema").String, "CellId">, import("effect/Schema").$Array<import("effect/Schema").Number>>;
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
        readonly event: Schema.Literal<"mori.composite.removed">;
        readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly data: Schema.Struct<{
            readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
            readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
        } & {
            readonly id: Schema.brand<Schema.String, "NotebookId">;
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
    ObjectKind: import("effect/Schema").Literals<readonly [...string[], "custom"]>;
};
/**
 * The kinds of object a mori host publishes beside those of marimo's stable protocol:
 * its extensions' own, and marimo's experimental `analysis`.
 */
export declare const addedKinds: ReadonlySet<string>;
/** Objects served by mori hosts and the streams that carry each one. */
export declare const objectDefinitions: ({
    readonly kind: "mori.binding";
    readonly put: Schema.Struct<{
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
    readonly streams: readonly ["notebook"];
    readonly delete: true;
} | {
    readonly kind: "mori.composite";
    readonly put: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "NotebookId">;
        readonly document_etag: Schema.brand<Schema.String, "Etag">;
        readonly engines: Schema.$Array<Schema.String>;
    }>;
    readonly streams: readonly ["catalog"];
    readonly delete: true;
} | {
    readonly kind: "mori.links";
    readonly put: Schema.Struct<{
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
    readonly streams: readonly ["notebook"];
    readonly delete?: never;
} | {
    readonly kind: "mori.segment";
    readonly put: Schema.Struct<{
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
    readonly streams: readonly ["notebook"];
    readonly delete: true;
} | {
    readonly kind: "mori.guide";
    readonly put: Schema.Union<readonly [Schema.Struct<{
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
    readonly streams: readonly ["catalog"];
    readonly delete: true;
} | {
    readonly kind: "mori.syntax";
    readonly put: Schema.Struct<{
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
    readonly streams: readonly ["notebook"];
} | {
    readonly kind: "analysis";
    readonly put: import("effect/Schema").Struct<{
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
    readonly streams: readonly ["notebook"];
} | {
    readonly kind: "host";
    readonly put: Schema.Struct<{
        readonly operations: Schema.$Array<Schema.String>;
    }>;
    readonly streams: readonly ["catalog"];
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
} | {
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
})[];
/** The names of the events a client recognizes on a stream, stock marimo extensions included. */
export declare const clientEventNames: (stream: StreamName) => ReadonlySet<string>;
/** An unrecognized stream event from a newer host or extension, kept intact for forward compatibility. */
export declare const UnknownStreamEvent: Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>;
export type UnknownStreamEvent = typeof UnknownStreamEvent.Type;
declare const UnknownProblem_base: Schema.Class<UnknownProblem, Schema.TaggedStruct<"UnknownProblem", {
    readonly type: Schema.String;
    readonly title: Schema.String;
    readonly status: Schema.Number;
    readonly detail: Schema.optionalKey<Schema.String>;
    readonly extensions: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, import("effect/Cause").YieldableError>;
/** An RFC 9457 problem whose type is newer than the union this client compiles against. */
export declare class UnknownProblem extends UnknownProblem_base {
}
/** Decodes an RFC 9457 problem JSON body into {@link UnknownProblem}, preserving extensions. */
export declare const decodeUnknownProblem: (input: unknown) => Effect.Effect<UnknownProblem, Schema.SchemaError, never>;
/** The versioned HTTP mount shared with marimo. */
export declare const basePath = "/api/marimo/v1";
/** The routes every host serves, mounted under {@link basePath}. */
export declare const Api: HttpApi.HttpApi<"Host", HttpApiGroup.HttpApiGroup<"Notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"delete", "DELETE", "/api/marimo/v1/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"edit", "POST", "/api/marimo/v1/notebooks/:notebook_id/edits", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"open", "POST", "/api/marimo/v1/notebooks/:notebook_id/open", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly url: import("effect/Schema").String;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"reply", "POST", "/api/marimo/v1/notebooks/:notebook_id/runtime/inputs/:input_id/reply", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    readonly inputId: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly inputId: "input_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly value: import("effect/Schema").String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "ItemId">;
    readonly execution_id: import("effect/Schema").brand<import("effect/Schema").String, "ExecutionId">;
    readonly seq: import("effect/Schema").Number;
    readonly prompt: import("effect/Schema").String;
    readonly password: import("effect/Schema").Boolean;
    readonly status: import("effect/Schema").Literals<readonly ["pending", "answered", "cancelled"]>;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"interrupt", "POST", "/api/marimo/v1/notebooks/:notebook_id/runtime/interrupt", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"cancel", "DELETE", "/api/marimo/v1/notebooks/:notebook_id/runtime/runs/:run_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    readonly runId: import("effect/Schema").brand<import("effect/Schema").String, "RunId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly runId: "run_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"restart", "POST", "/api/marimo/v1/notebooks/:notebook_id/runtime/restart", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"run", "POST", "/api/marimo/v1/notebooks/:notebook_id/runtime/runs", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly cells: import("effect/Schema").$Array<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").brand<import("effect/Schema").String, "CellId">;
        readonly etag: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Etag">>;
    }>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"execute", "POST", "/api/marimo/v1/notebooks/:notebook_id/runtime/execute", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly code: import("effect/Schema").String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"start", "PUT", "/api/marimo/v1/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly decisions: import("effect/Schema").optionalKey<import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").String>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.decodeTo<Schema.Struct<{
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
}, never, never>, never, never>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").DecisionRequiredProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"stop", "DELETE", "/api/marimo/v1/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"save", "POST", "/api/marimo/v1/notebooks/:notebook_id/save", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly decisions: import("effect/Schema").optionalKey<import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").String>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
    readonly expectedEtag: import("effect/Schema").optionalKey<import("effect/Schema").String>;
}>, {
    readonly idempotencyKey: "idempotency-key";
    readonly expectedEtag: "if-match";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem | typeof import("../marimo/Problems.js").DecisionRequiredProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"update", "PATCH", "/api/marimo/v1/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly path: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
    readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
    readonly name: import("effect/Schema").String;
    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
    readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/api/marimo/v1/notebooks/:notebook_id/events", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly kinds: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly runId: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "RunId">>;
}>, {
    readonly kinds: "kinds";
    readonly runId: "run_id";
}>>, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly cursor: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly attachmentIdentity: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly attachmentKind: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly attachmentName: import("effect/Schema").optionalKey<import("effect/Schema").String>;
}>, {
    readonly cursor: "last-event-id";
    readonly attachmentIdentity: "marimo-attachment-identity";
    readonly attachmentKind: "marimo-attachment-kind";
    readonly attachmentName: "marimo-attachment-name";
}>>, import("effect/http-api/HttpApiSchema").StreamSse<Schema.decodeTo<Schema.Union<readonly (Schema.Struct<{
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
}>)[]>, Schema.Struct<{
    readonly event: import("effect/Schema").String;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
}>, never, never>, Schema.Never, {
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
}>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"emit", "POST", "/api/marimo/v1/notebooks/:notebook_id/emit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly type: import("effect/Schema").String;
    readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.output", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"read", "GET", "/api/marimo/v1/extensions/mori.output/notebooks/:notebook_id/outputs/:output_id/text", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly outputId: Schema.brand<Schema.String, "ItemId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly outputId: "output_id";
}>>, Schema.toCodecStringTree<Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriOutputRevision">;
}>>, never, never, Schema.toCodecJson<Schema.String>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.relation", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"query", "POST", "/api/marimo/v1/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly executionId: "execution_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
    readonly query: Schema.Union<readonly [Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
        readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly column: Schema.Int;
            readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
        }>>>;
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly limit: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    }>, Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
    }>]>;
}>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"page">;
    readonly offset: Schema.Int;
    readonly total: Schema.Int;
    readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"profile">;
    readonly column: Schema.Int;
    readonly total: Schema.Int;
    readonly distinct: Schema.Int;
    readonly nulls: Schema.Int;
    readonly min: Schema.NullOr<Schema.String>;
    readonly max: Schema.NullOr<Schema.String>;
    readonly top: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly count: Schema.Int;
    }>>;
    readonly bins: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly low: Schema.String;
        readonly high: Schema.String;
        readonly count: Schema.Int;
    }>>>;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/relations.js").StaleRelationProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"export", "POST", "/api/marimo/v1/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/export", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly executionId: "execution_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
    readonly format: Schema.Literals<readonly ["parquet", "sql"]>;
    readonly selection: Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
        readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly column: Schema.Int;
            readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
        }>>>;
    }>;
}>>, never, import("effect/http-api/HttpApiSchema").StreamUint8Array, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/relations.js").StaleRelationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.binding", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"commit", "POST", "/api/marimo/v1/extensions/mori.binding/notebooks/:notebook_id/bindings/:id/commit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly id: Schema.String;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly revision: Schema.Int;
    readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("./extensions/bindings.js").StaleBindingProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.cell", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"try", "POST", "/api/marimo/v1/extensions/mori.cell/notebooks/:notebook_id/cells/:id/try", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly id: Schema.brand<Schema.String, "CellId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly base_etag: Schema.brand<Schema.String, "Etag">;
    readonly code: Schema.String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"accepted">;
    readonly edit: Schema.Struct<{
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
    }>;
    readonly run_id: Schema.NullOr<Schema.brand<Schema.String, "RunId">>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"refused">;
    readonly cell_id: Schema.brand<Schema.String, "CellId">;
    readonly error: Schema.Struct<{
        readonly source: Schema.String;
        readonly kind: Schema.String;
        readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
        readonly message: Schema.String;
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
    readonly kind: Schema.Literal<"stopped">;
    readonly by: Schema.Literals<readonly ["interrupt", "newer-try", "other-work"]>;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"configure", "POST", "/api/marimo/v1/extensions/mori.notebook/notebooks/:notebook_id/app-config", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly base_etag: Schema.brand<Schema.String, "Etag">;
    readonly set: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
    readonly remove: Schema.optionalKey<Schema.$Array<Schema.String>>;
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.result", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"solve", "POST", "/api/marimo/v1/extensions/mori.result/notebooks/:notebook_id/solve", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly cell_id: Schema.brand<Schema.String, "CellId">;
    readonly etag: Schema.brand<Schema.String, "Etag">;
    readonly place: Schema.optionalKey<Schema.Struct<{
        readonly part: Schema.Int;
        readonly series: Schema.optionalKey<Schema.Int>;
        readonly point: Schema.optionalKey<Schema.Int>;
    }>>;
    readonly target: Schema.Finite;
    readonly within: Schema.optionalKey<Schema.Finite>;
    readonly time_ms: Schema.optionalKey<Schema.Int>;
    readonly input: Schema.optionalKey<Schema.String>;
}>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly input: Schema.String;
    readonly value: Schema.Finite;
    readonly result: Schema.Finite;
    readonly text: Schema.String;
    readonly kind: Schema.Literal<"found">;
}>, Schema.Struct<{
    readonly input: Schema.String;
    readonly value: Schema.Finite;
    readonly result: Schema.Finite;
    readonly text: Schema.String;
    readonly kind: Schema.Literals<readonly ["closest", "most", "least"]>;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"unrelated">;
    readonly input: Schema.String;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"refused">;
    readonly reason: Schema.Literals<readonly ["outdated", "no-number", "no-input", "several-inputs", "fails", "too-long", "varies"]>;
    readonly message: Schema.String;
    readonly inputs: Schema.$Array<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"stopped">;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.value", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"read", "GET", "/api/marimo/v1/extensions/mori.value/notebooks/:notebook_id/value", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly name: Schema.String;
    readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
    readonly update: Schema.Int;
}>, {
    readonly name: "name";
    readonly executionId: "execution_id";
    readonly update: "update";
}>>, never, Schema.toCodecStringTree<Schema.Struct<{
    readonly accept: Schema.optionalKey<Schema.String>;
}>>, import("effect/http-api/HttpApiSchema").StreamUint8Array | import("effect/http-api/HttpApiSchema").WithHeaders<Schema.toCodecJson<Schema.Union<readonly [Schema.Null, Schema.Boolean, Schema.Finite, Schema.String, Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>, Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>]>>, Schema.toCodecStringTree<Schema.Struct<{
    "mori-capture": Schema.Literals<readonly ["sample", "snapshot"]>;
    "mori-digest": Schema.String;
    "mori-captured-at": Schema.brand<Schema.String, "Timestamp">;
}>>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("./extensions/values.js").StaleRevisionProblem | typeof import("./extensions/values.js").NotAcceptableProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"Host", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"create", "POST", "/api/marimo/v1/notebooks", never, never, Schema.toCodecJson<Schema.Struct<{
    readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
    readonly path: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly name: import("effect/Schema").optionalKey<import("effect/Schema").String>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly id: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
    readonly project_id: import("effect/Schema").brand<import("effect/Schema").String, "ProjectId">;
    readonly path: import("effect/Schema").NullOr<import("effect/Schema").String>;
    readonly name: import("effect/Schema").String;
    readonly operations: import("effect/Schema").$Array<import("effect/Schema").String>;
    readonly modified_at: import("effect/Schema").NullOr<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/api/marimo/v1/events", never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly kinds: import("effect/Schema").optionalKey<import("effect/Schema").String>;
}>, {
    readonly kinds: "kinds";
}>>, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly cursor: import("effect/Schema").optionalKey<import("effect/Schema").String>;
}>, {
    readonly cursor: "last-event-id";
}>>, import("effect/http-api/HttpApiSchema").StreamSse<Schema.decodeTo<Schema.Union<readonly (Schema.Struct<{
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
}>)[]>, Schema.Struct<{
    readonly event: import("effect/Schema").String;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: import("effect/Schema").fromJsonString<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
}>, never, never>, Schema.Never, {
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
}>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem>, Host.RequestValidation | Host.HostToken, never>, false>>;
/** The `mori.sql` extension's routes, which a SQL host serves beside {@link Api}. */
export declare const SqlApi: HttpApi.HttpApi<"Host", HttpApiGroup.HttpApiGroup<"mori.sql", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"catalog", "GET", "/api/marimo/v1/extensions/mori.sql/notebooks/:notebook_id/catalog", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
    readonly dialect: Schema.String;
    readonly version: Schema.String;
    readonly schemas: Schema.$Array<Schema.String>;
    readonly relations: Schema.$Array<Schema.Struct<{
        readonly schema: Schema.String;
        readonly name: Schema.String;
        readonly kind: Schema.Literals<readonly ["table", "view"]>;
        readonly reference: Schema.String;
        readonly revision: Schema.optionalKey<Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">>;
        readonly definition: Schema.String;
        readonly columns: Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            readonly type: Schema.String;
            readonly primary: Schema.optionalKey<Schema.Boolean>;
            readonly required: Schema.optionalKey<Schema.Boolean>;
            readonly foreign: Schema.optionalKey<Schema.String>;
        }>>;
        readonly cell: Schema.NullOr<Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly etag: Schema.brand<Schema.String, "Etag">;
        }>>;
    }>>;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"queryCatalog", "POST", "/api/marimo/v1/extensions/mori.sql/notebooks/:notebook_id/catalog/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly reference: Schema.NonEmptyString;
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">;
    readonly query: Schema.Union<readonly [Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
        readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly column: Schema.Int;
            readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
        }>>>;
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly limit: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    }>, Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
    }>]>;
}>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"page">;
    readonly offset: Schema.Int;
    readonly total: Schema.Int;
    readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"profile">;
    readonly column: Schema.Int;
    readonly total: Schema.Int;
    readonly distinct: Schema.Int;
    readonly nulls: Schema.Int;
    readonly min: Schema.NullOr<Schema.String>;
    readonly max: Schema.NullOr<Schema.String>;
    readonly top: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly count: Schema.Int;
    }>>;
    readonly bins: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly low: Schema.String;
        readonly high: Schema.String;
        readonly count: Schema.Int;
    }>>>;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/sql.js").StaleCatalogRelationProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"preview", "POST", "/api/marimo/v1/extensions/mori.sql/notebooks/:notebook_id/preview", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly code: Schema.String;
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly mimetype: Schema.String;
    readonly data: Schema.String;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never>, false> | HttpApiGroup.HttpApiGroup<"mori.sql.projects", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"sources", "GET", "/api/marimo/v1/extensions/mori.sql/projects/:project_id/sources", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, never, never, never, Schema.toCodecJson<Schema.$Array<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "NotebookId">;
    readonly name: Schema.String;
    readonly path: Schema.NullOr<Schema.String>;
    readonly dialect: Schema.Literals<readonly ["duckdb", "sqlite"]>;
    readonly mode: Schema.Literals<readonly ["database", "snapshot"]>;
}>>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"join", "POST", "/api/marimo/v1/extensions/mori.sql/projects/:project_id/join", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly left: Schema.brand<Schema.String, "NotebookId">;
    readonly right: Schema.brand<Schema.String, "NotebookId">;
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never>, false>>;
/** The `mori.files` extension's routes, which a host that imports files serves beside {@link Api}. */
export declare const FilesApi: HttpApi.HttpApi<"Host", HttpApiGroup.HttpApiGroup<"mori.files.projects", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"formats", "GET", "/api/marimo/v1/extensions/mori.files/projects/:project_id/formats", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
    readonly formats: Schema.$Array<Schema.Struct<{
        readonly extension: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly max_bytes: Schema.Int;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"import", "POST", "/api/marimo/v1/extensions/mori.files/projects/:project_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, Schema.toCodecStringTree<Schema.Struct<{
    readonly filename: Schema.NonEmptyString;
}>>, Schema.toCodecJson<Schema.Uint8Array>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, Host.RequestValidation | Host.HostToken, never>, false>>;
/**
 * Every operation a client may request: the core protocol, marimo's host extensions,
 * and mori's extensions. Its event schemas admit future event names
 * while validating every known payload.
 */
export declare const ClientApi: HttpApi.HttpApi<"Host", HttpApiGroup.HttpApiGroup<"mori.output", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"read", "GET", "/extensions/mori.output/notebooks/:notebook_id/outputs/:output_id/text", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly outputId: Schema.brand<Schema.String, "ItemId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly outputId: "output_id";
}>>, Schema.toCodecStringTree<Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriOutputRevision">;
}>>, never, never, Schema.toCodecJson<Schema.String>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.relation", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"query", "POST", "/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly executionId: "execution_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
    readonly query: Schema.Union<readonly [Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
        readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly column: Schema.Int;
            readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
        }>>>;
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly limit: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    }>, Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
    }>]>;
}>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"page">;
    readonly offset: Schema.Int;
    readonly total: Schema.Int;
    readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"profile">;
    readonly column: Schema.Int;
    readonly total: Schema.Int;
    readonly distinct: Schema.Int;
    readonly nulls: Schema.Int;
    readonly min: Schema.NullOr<Schema.String>;
    readonly max: Schema.NullOr<Schema.String>;
    readonly top: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly count: Schema.Int;
    }>>;
    readonly bins: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly low: Schema.String;
        readonly high: Schema.String;
        readonly count: Schema.Int;
    }>>>;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/relations.js").StaleRelationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"export", "POST", "/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/export", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly executionId: "execution_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
    readonly format: Schema.Literals<readonly ["parquet", "sql"]>;
    readonly selection: Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
        readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly column: Schema.Int;
            readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
        }>>>;
    }>;
}>>, never, import("effect/http-api/HttpApiSchema").StreamUint8Array, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/relations.js").StaleRelationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.binding", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"commit", "POST", "/extensions/mori.binding/notebooks/:notebook_id/bindings/:id/commit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly id: Schema.String;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly runtime_id: Schema.brand<Schema.String, "RuntimeId">;
    readonly revision: Schema.Int;
    readonly value: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("./extensions/bindings.js").StaleBindingProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.cell", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"try", "POST", "/extensions/mori.cell/notebooks/:notebook_id/cells/:id/try", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly id: Schema.brand<Schema.String, "CellId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly base_etag: Schema.brand<Schema.String, "Etag">;
    readonly code: Schema.String;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"accepted">;
    readonly edit: Schema.Struct<{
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
    }>;
    readonly run_id: Schema.NullOr<Schema.brand<Schema.String, "RunId">>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"refused">;
    readonly cell_id: Schema.brand<Schema.String, "CellId">;
    readonly error: Schema.Struct<{
        readonly source: Schema.String;
        readonly kind: Schema.String;
        readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
        readonly message: Schema.String;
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
    readonly kind: Schema.Literal<"stopped">;
    readonly by: Schema.Literals<readonly ["interrupt", "newer-try", "other-work"]>;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"configure", "POST", "/extensions/mori.notebook/notebooks/:notebook_id/app-config", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly base_etag: Schema.brand<Schema.String, "Etag">;
    readonly set: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
    readonly remove: Schema.optionalKey<Schema.$Array<Schema.String>>;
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.files.projects", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"formats", "GET", "/extensions/mori.files/projects/:project_id/formats", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
    readonly formats: Schema.$Array<Schema.Struct<{
        readonly extension: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly max_bytes: Schema.Int;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"import", "POST", "/extensions/mori.files/projects/:project_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, Schema.toCodecStringTree<Schema.Struct<{
    readonly filename: Schema.NonEmptyString;
}>>, Schema.toCodecJson<Schema.Uint8Array>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.result", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"solve", "POST", "/extensions/mori.result/notebooks/:notebook_id/solve", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly cell_id: Schema.brand<Schema.String, "CellId">;
    readonly etag: Schema.brand<Schema.String, "Etag">;
    readonly place: Schema.optionalKey<Schema.Struct<{
        readonly part: Schema.Int;
        readonly series: Schema.optionalKey<Schema.Int>;
        readonly point: Schema.optionalKey<Schema.Int>;
    }>>;
    readonly target: Schema.Finite;
    readonly within: Schema.optionalKey<Schema.Finite>;
    readonly time_ms: Schema.optionalKey<Schema.Int>;
    readonly input: Schema.optionalKey<Schema.String>;
}>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly input: Schema.String;
    readonly value: Schema.Finite;
    readonly result: Schema.Finite;
    readonly text: Schema.String;
    readonly kind: Schema.Literal<"found">;
}>, Schema.Struct<{
    readonly input: Schema.String;
    readonly value: Schema.Finite;
    readonly result: Schema.Finite;
    readonly text: Schema.String;
    readonly kind: Schema.Literals<readonly ["closest", "most", "least"]>;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"unrelated">;
    readonly input: Schema.String;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"refused">;
    readonly reason: Schema.Literals<readonly ["outdated", "no-number", "no-input", "several-inputs", "fails", "too-long", "varies"]>;
    readonly message: Schema.String;
    readonly inputs: Schema.$Array<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"stopped">;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.sql", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"catalog", "GET", "/extensions/mori.sql/notebooks/:notebook_id/catalog", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
    readonly dialect: Schema.String;
    readonly version: Schema.String;
    readonly schemas: Schema.$Array<Schema.String>;
    readonly relations: Schema.$Array<Schema.Struct<{
        readonly schema: Schema.String;
        readonly name: Schema.String;
        readonly kind: Schema.Literals<readonly ["table", "view"]>;
        readonly reference: Schema.String;
        readonly revision: Schema.optionalKey<Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">>;
        readonly definition: Schema.String;
        readonly columns: Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            readonly type: Schema.String;
            readonly primary: Schema.optionalKey<Schema.Boolean>;
            readonly required: Schema.optionalKey<Schema.Boolean>;
            readonly foreign: Schema.optionalKey<Schema.String>;
        }>>;
        readonly cell: Schema.NullOr<Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly etag: Schema.brand<Schema.String, "Etag">;
        }>>;
    }>>;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"queryCatalog", "POST", "/extensions/mori.sql/notebooks/:notebook_id/catalog/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly reference: Schema.NonEmptyString;
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">;
    readonly query: Schema.Union<readonly [Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
        readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly column: Schema.Int;
            readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
        }>>>;
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly limit: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    }>, Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
    }>]>;
}>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"page">;
    readonly offset: Schema.Int;
    readonly total: Schema.Int;
    readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"profile">;
    readonly column: Schema.Int;
    readonly total: Schema.Int;
    readonly distinct: Schema.Int;
    readonly nulls: Schema.Int;
    readonly min: Schema.NullOr<Schema.String>;
    readonly max: Schema.NullOr<Schema.String>;
    readonly top: Schema.$Array<Schema.Struct<{
        readonly value: Schema.String;
        readonly count: Schema.Int;
    }>>;
    readonly bins: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly low: Schema.String;
        readonly high: Schema.String;
        readonly count: Schema.Int;
    }>>>;
}>]>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("./extensions/sql.js").StaleCatalogRelationProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"preview", "POST", "/extensions/mori.sql/notebooks/:notebook_id/preview", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly code: Schema.String;
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly mimetype: Schema.String;
    readonly data: Schema.String;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.sql.projects", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"sources", "GET", "/extensions/mori.sql/projects/:project_id/sources", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, never, never, never, Schema.toCodecJson<Schema.$Array<Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "NotebookId">;
    readonly name: Schema.String;
    readonly path: Schema.NullOr<Schema.String>;
    readonly dialect: Schema.Literals<readonly ["duckdb", "sqlite"]>;
    readonly mode: Schema.Literals<readonly ["database", "snapshot"]>;
}>>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"join", "POST", "/extensions/mori.sql/projects/:project_id/join", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly left: Schema.brand<Schema.String, "NotebookId">;
    readonly right: Schema.brand<Schema.String, "NotebookId">;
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"mori.value", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"read", "GET", "/extensions/mori.value/notebooks/:notebook_id/value", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly name: Schema.String;
    readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
    readonly update: Schema.Int;
}>, {
    readonly name: "name";
    readonly executionId: "execution_id";
    readonly update: "update";
}>>, never, Schema.toCodecStringTree<Schema.Struct<{
    readonly accept: Schema.optionalKey<Schema.String>;
}>>, import("effect/http-api/HttpApiSchema").StreamUint8Array | import("effect/http-api/HttpApiSchema").WithHeaders<Schema.toCodecJson<Schema.Union<readonly [Schema.Null, Schema.Boolean, Schema.Finite, Schema.String, Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>, Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>]>>, Schema.toCodecStringTree<Schema.Struct<{
    "mori-capture": Schema.Literals<readonly ["sample", "snapshot"]>;
    "mori-digest": Schema.String;
    "mori-captured-at": Schema.brand<Schema.String, "Timestamp">;
}>>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("./extensions/values.js").StaleRevisionProblem | typeof import("./extensions/values.js").NotAcceptableProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"marimo.configuration", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"setConfiguration", "PATCH", "/extensions/marimo.configuration/notebooks/:notebook_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly source_id: import("effect/Schema").String;
    readonly changes: import("effect/Schema").$Array<import("effect/Schema").Struct<{
        readonly path: import("effect/Schema").$Array<import("effect/Schema").String>;
        readonly value: import("effect/Schema").optionalKey<import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
        readonly unset: import("effect/Schema").optionalKey<import("effect/Schema").Boolean>;
    }>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly effective_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
    readonly source_values: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>>;
    readonly sources: import("effect/Schema").$Array<import("effect/Schema").Struct<{
        readonly id: import("effect/Schema").String;
        readonly label: import("effect/Schema").String;
        readonly writable: import("effect/Schema").Boolean;
    }>>;
    readonly provenance: import("effect/Schema").$Array<import("effect/Schema").Struct<{
        readonly path: import("effect/Schema").$Array<import("effect/Schema").String>;
        readonly source_id: import("effect/Schema").String;
    }>>;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"marimo.breakpoints", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"replaceBreakpoints", "PUT", "/extensions/marimo.breakpoints/notebooks/:notebook_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly cells: import("effect/Schema").$Record<import("effect/Schema").brand<import("effect/Schema").String, "CellId">, import("effect/Schema").$Array<import("effect/Schema").Number>>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly cells: import("effect/Schema").$Record<import("effect/Schema").brand<import("effect/Schema").String, "CellId">, import("effect/Schema").$Array<import("effect/Schema").Number>>;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"Host", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"create", "POST", "/notebooks", never, never, Schema.toCodecJson<Schema.Struct<{
    readonly project_id: Schema.brand<Schema.String, "ProjectId">;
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/events", never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly kinds: Schema.optionalKey<Schema.String>;
}>, {
    readonly kinds: "kinds";
}>>, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly cursor: Schema.optionalKey<Schema.String>;
}>, {
    readonly cursor: "last-event-id";
}>>, import("effect/http-api/HttpApiSchema").StreamSse<Schema.decodeTo<Schema.Union<readonly [Schema.Union<readonly (Schema.Struct<{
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
}>)[]>, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>]>, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, {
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
} | {
    readonly data: Schema.Json;
    readonly event: string;
    readonly id?: string;
}>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem>, never, never>, false> | HttpApiGroup.HttpApiGroup<"Notebook", import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"emit", "POST", "/notebooks/:notebook_id/emit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: import("effect/Schema").brand<import("effect/Schema").String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly type: import("effect/Schema").String;
    readonly data: import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: import("effect/Schema").NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"delete", "DELETE", "/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"edit", "POST", "/notebooks/:notebook_id/edits", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"open", "POST", "/notebooks/:notebook_id/open", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Struct<{
    readonly url: Schema.String;
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"reply", "POST", "/notebooks/:notebook_id/runtime/inputs/:input_id/reply", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"interrupt", "POST", "/notebooks/:notebook_id/runtime/interrupt", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"cancel", "DELETE", "/notebooks/:notebook_id/runtime/runs/:run_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"restart", "POST", "/notebooks/:notebook_id/runtime/restart", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"run", "POST", "/notebooks/:notebook_id/runtime/runs", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"execute", "POST", "/notebooks/:notebook_id/runtime/execute", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"start", "PUT", "/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}, never, never>, never, never>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").DecisionRequiredProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"stop", "DELETE", "/notebooks/:notebook_id/runtime", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").NoRuntimeProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"save", "POST", "/notebooks/:notebook_id/save", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem | typeof import("../marimo/Problems.js").PreconditionFailedProblem | typeof import("../marimo/Problems.js").DecisionRequiredProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"update", "PATCH", "/notebooks/:notebook_id", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem | typeof import("../marimo/Problems.js").UnsupportedOperationProblem | typeof import("../marimo/Problems.js").ConflictProblem>, never, never> | import("effect/http-api/HttpApiEndpoint").HttpApiEndpoint<"events", "GET", "/notebooks/:notebook_id/events", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
}>>, import("effect/http-api/HttpApiSchema").StreamSse<Schema.decodeTo<Schema.Union<readonly [Schema.Union<readonly (Schema.Struct<{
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
    readonly event: Schema.Literal<"marimo.configuration">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "marimo.configuration": Schema.Struct<{
            readonly effective_config: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>;
            readonly source_values: import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").$Record<import("effect/Schema").String, import("effect/Schema").Codec<import("effect/Schema").Json, import("effect/Schema").Json, never, never>>>;
            readonly sources: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                readonly id: import("effect/Schema").String;
                readonly label: import("effect/Schema").String;
                readonly writable: import("effect/Schema").Boolean;
            }>>;
            readonly provenance: import("effect/Schema").$Array<import("effect/Schema").Struct<{
                readonly path: import("effect/Schema").$Array<import("effect/Schema").String>;
                readonly source_id: import("effect/Schema").String;
            }>>;
        }>;
    }>;
}> | Schema.Struct<{
    readonly event: Schema.Literal<"marimo.breakpoints">;
    readonly id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
    readonly data: Schema.Struct<{
        readonly request_id: import("effect/Schema").optionalKey<import("effect/Schema").String>;
        readonly time: import("effect/Schema").optionalKey<import("effect/Schema").brand<import("effect/Schema").String, "Timestamp">>;
    } & {
        readonly "marimo.breakpoints": Schema.Struct<{
            readonly cells: import("effect/Schema").$Record<import("effect/Schema").brand<import("effect/Schema").String, "CellId">, import("effect/Schema").$Array<import("effect/Schema").Number>>;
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
}>)[]>, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>]>, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, {
    readonly data: Schema.Json;
    readonly event: string;
    readonly id?: string;
} | {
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
}>, Schema.toCodecJson<typeof import("../marimo/Problems.js").InvalidRequestProblem | typeof import("../marimo/Problems.js").ForbiddenProblem | typeof import("../marimo/Problems.js").NotFoundProblem | typeof import("../marimo/Problems.js").InternalProblem>, never, never>, false>>;
/**
 * The response header of a retried mutation whose change no longer stands.
 *
 * A retry answers what the first request answered. When the host has since undone or
 * replaced what that request changed, it adds `Mori-Replay: superseded`, so a client that
 * asks for the change anew under a key it kept knows to ask again with a fresh one.
 */
export declare const replay: {
    readonly header: "mori-replay";
    readonly superseded: "superseded";
};
