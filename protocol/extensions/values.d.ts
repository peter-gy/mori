/** Revision-addressed reads of a notebook variable.
 * @module
 */
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema } from "effect/http-api";
import * as Problems from "../../marimo/Problems.js";
/** A form a host writes a value in. */
export declare const Encoding: Schema.Literals<readonly ["arrow", "json"]>;
/** The media type of each {@link Encoding}. */
export declare const mediaTypes: {
    readonly arrow: "application/vnd.apache.arrow.stream";
    readonly json: "application/json";
};
declare const StaleRevisionProblem_base: HttpApiError.ProblemClass<StaleRevisionProblem, "StaleRevisionProblem", "urn:mori:problem:stale-revision", 412, {
    readonly variable: Schema.NullOr<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "ItemId">;
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly name: Schema.String;
        readonly revision: Schema.Struct<{
            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
            readonly update: Schema.Number;
        }>;
        readonly type: Schema.NullOr<Schema.String>;
        readonly preview: Schema.NullOr<Schema.String>;
    }>>;
}, {}>;
/** The name holds another revision than the request names. */
export declare class StaleRevisionProblem extends StaleRevisionProblem_base {
}
declare const NotAcceptableProblem_base: HttpApiError.ProblemClass<NotAcceptableProblem, "NotAcceptableProblem", "urn:mori:problem:not-acceptable", 406, {
    readonly encodings: Schema.$Array<Schema.Literals<readonly ["arrow", "json"]>>;
}, {}>;
/** The request accepts none of the encodings the value has. */
export declare class NotAcceptableProblem extends NotAcceptableProblem_base {
}
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.value", HttpApiEndpoint.HttpApiEndpoint<"read", "GET", "/extensions/mori.value/notebooks/:notebook_id/value", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
    }>>, HttpApiSchema.StreamUint8Array | HttpApiSchema.WithHeaders<Schema.toCodecJson<Schema.Union<readonly [Schema.Null, Schema.Boolean, Schema.Finite, Schema.String, Schema.$Array<Schema.Codec<Schema.Json, Schema.Json, never, never>>, Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>]>>, Schema.toCodecStringTree<Schema.Struct<{
        "mori-capture": Schema.Literals<readonly ["sample", "snapshot"]>;
        "mori-digest": Schema.String;
        "mori-captured-at": Schema.brand<Schema.String, "Timestamp">;
    }>>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.NoRuntimeProblem | typeof StaleRevisionProblem | typeof NotAcceptableProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.value";
};
export default _default;
