import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
import * as Problems from "../Problems.js";
export declare const Configuration: Schema.Struct<{
    readonly effective_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly source_values: Schema.$Record<Schema.String, Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
    readonly sources: Schema.$Array<Schema.Struct<{
        readonly id: Schema.String;
        readonly label: Schema.String;
        readonly writable: Schema.Boolean;
    }>>;
    readonly provenance: Schema.$Array<Schema.Struct<{
        readonly path: Schema.$Array<Schema.String>;
        readonly source_id: Schema.String;
    }>>;
}>;
declare const _default: {
    objects: readonly {
        readonly kind: "marimo.configuration";
        readonly put: Schema.Struct<{
            readonly effective_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
            readonly source_values: Schema.$Record<Schema.String, Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
            readonly sources: Schema.$Array<Schema.Struct<{
                readonly id: Schema.String;
                readonly label: Schema.String;
                readonly writable: Schema.Boolean;
            }>>;
            readonly provenance: Schema.$Array<Schema.Struct<{
                readonly path: Schema.$Array<Schema.String>;
                readonly source_id: Schema.String;
            }>>;
        }>;
        readonly streams: readonly ["notebook"];
    }[];
    groups: readonly import("effect/http-api/HttpApiGroup").HttpApiGroup<"marimo.configuration", HttpApiEndpoint.HttpApiEndpoint<"setConfiguration", "PATCH", "/extensions/marimo.configuration/notebooks/:notebook_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly source_id: Schema.String;
        readonly changes: Schema.$Array<Schema.Struct<{
            readonly path: Schema.$Array<Schema.String>;
            readonly value: Schema.optionalKey<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
            readonly unset: Schema.optionalKey<Schema.Boolean>;
        }>>;
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly idempotencyKey: Schema.NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, Schema.toCodecJson<Schema.Struct<{
        readonly effective_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly source_values: Schema.$Record<Schema.String, Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
        readonly sources: Schema.$Array<Schema.Struct<{
            readonly id: Schema.String;
            readonly label: Schema.String;
            readonly writable: Schema.Boolean;
        }>>;
        readonly provenance: Schema.$Array<Schema.Struct<{
            readonly path: Schema.$Array<Schema.String>;
            readonly source_id: Schema.String;
        }>>;
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, false>[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "marimo.configuration";
};
export default _default;
