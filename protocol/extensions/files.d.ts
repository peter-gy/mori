import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
/** The largest supported browser upload, in bytes. */
export declare const maxUploadBytes: number;
/** A file type a project imports. */
export declare const Format: Schema.Struct<{
    readonly extension: Schema.String;
    readonly label: Schema.String;
}>;
export type Format = typeof Format.Type;
/** The file types a project imports and the largest file it accepts. */
export declare const Formats: Schema.Struct<{
    readonly formats: Schema.$Array<Schema.Struct<{
        readonly extension: Schema.String;
        readonly label: Schema.String;
    }>>;
    readonly max_bytes: Schema.Int;
}>;
export type Formats = typeof Formats.Type;
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.files.projects", HttpApiEndpoint.HttpApiEndpoint<"formats", "GET", "/extensions/mori.files/projects/:project_id/formats", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly projectId: Schema.brand<Schema.String, "ProjectId">;
    }>, {
        readonly projectId: "project_id";
    }>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
        readonly formats: Schema.$Array<Schema.Struct<{
            readonly extension: Schema.String;
            readonly label: Schema.String;
        }>>;
        readonly max_bytes: Schema.Int;
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem>, never, never> | HttpApiEndpoint.HttpApiEndpoint<"import", "POST", "/extensions/mori.files/projects/:project_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.files";
};
export default _default;
