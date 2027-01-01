import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
import * as Problems from "../Problems.js";
declare const _default: {
    objects: readonly {
        readonly kind: "marimo.breakpoints";
        readonly put: Schema.Struct<{
            readonly cells: Schema.$Record<Schema.brand<Schema.String, "CellId">, Schema.$Array<Schema.Number>>;
        }>;
        readonly streams: readonly ["notebook"];
    }[];
    groups: readonly import("effect/http-api/HttpApiGroup").HttpApiGroup<"marimo.breakpoints", HttpApiEndpoint.HttpApiEndpoint<"replaceBreakpoints", "PUT", "/extensions/marimo.breakpoints/notebooks/:notebook_id/", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly cells: Schema.$Record<Schema.brand<Schema.String, "CellId">, Schema.$Array<Schema.Number>>;
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly idempotencyKey: Schema.NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, Schema.toCodecJson<Schema.Struct<{
        readonly cells: Schema.$Record<Schema.brand<Schema.String, "CellId">, Schema.$Array<Schema.Number>>;
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, false>[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "marimo.breakpoints";
};
export default _default;
