/** A notebook's cells, their order, and its app configuration. */
import { Schema } from "effect";
export declare const CellConfig: Schema.Struct<{
    readonly column: Schema.NullOr<Schema.Number>;
    readonly disabled: Schema.Boolean;
    readonly hide_code: Schema.Boolean;
    readonly expand_output: Schema.Boolean;
}>;
export declare const Cell: Schema.Struct<{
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
export declare const Document: Schema.Struct<{
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
    readonly etag: Schema.brand<Schema.String, "Etag">;
    readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
    readonly order_etag: Schema.brand<Schema.String, "Etag">;
    readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
    readonly version: Schema.Number;
}>;
