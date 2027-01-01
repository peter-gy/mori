/**
 * Tries code for a cell while someone types it, and edits the document only when it fits.
 *
 * The [spec](../../extensions/cells/spec.md) defines which cells a client may try and
 * what each answer means.
 *
 * @module
 */
import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
/** The body of `mori.cell.try`. */
export declare const Try: Schema.Struct<{
    readonly base_etag: Schema.brand<Schema.String, "Etag">;
    readonly code: Schema.String;
}>;
export type Try = typeof Try.Type;
/** What stopped a try before its end. */
export declare const StoppedBy: Schema.Literals<readonly ["interrupt", "newer-try", "other-work"]>;
export type StoppedBy = typeof StoppedBy.Type;
/** What came of a {@link Try}, tagged on `kind`. */
export declare const Tried: Schema.Union<readonly [Schema.Struct<{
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
}>]>;
export type Tried = typeof Tried.Type;
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.cell", HttpApiEndpoint.HttpApiEndpoint<"try", "POST", "/extensions/mori.cell/notebooks/:notebook_id/cells/:id/try", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
    }>]>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.PreconditionFailedProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.cell";
};
export default _default;
