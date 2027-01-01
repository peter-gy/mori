import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
import * as Problems from "../../Problems.js";
export declare const EmitRequest: Schema.Struct<{
    readonly type: Schema.String;
    readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>;
export declare const Emit: HttpApiEndpoint.HttpApiEndpoint<"emit", "POST", "/notebooks/:notebook_id/emit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>>, never, Schema.toCodecJson<Schema.Struct<{
    readonly type: Schema.String;
    readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
declare const _default: {
    objects: readonly never[];
    groups: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly HttpApiEndpoint.HttpApiEndpoint<"emit", "POST", "/notebooks/:notebook_id/emit", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly type: Schema.String;
        readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly idempotencyKey: Schema.NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, Schema.toCodecJson<Schema.Void>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>[];
};
export default _default;
