/**
 * Writes a notebook's app config, where clients keep the state they share beside the
 * cells, such as the canvas and the notebook's guide for agents.
 *
 * The [spec](../../extensions/config/spec.md) defines the request, the keys a host
 * validates, and how the change reaches every client.
 *
 * @module
 */
import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
/**
 * The body of `mori.notebook.configure`. A request names at least one of `set` and
 * `remove`, and no key in both.
 */
export declare const Configure: Schema.Struct<{
    readonly base_etag: Schema.brand<Schema.String, "Etag">;
    readonly set: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>>;
    readonly remove: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>;
export type Configure = typeof Configure.Type;
/** The keys a {@link Configure} sets and removes. */
export type Change = Pick<Configure, "set" | "remove">;
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.notebook", HttpApiEndpoint.HttpApiEndpoint<"configure", "POST", "/extensions/mori.notebook/notebooks/:notebook_id/app-config", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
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
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem | typeof Problems.PreconditionFailedProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.notebook";
};
export default _default;
