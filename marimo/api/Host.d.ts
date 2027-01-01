import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, type HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity } from "effect/http-api";
import * as Problems from "../Problems.js";
declare const RequestValidation_base: HttpApiMiddleware.ServiceClass<RequestValidation, "@marimo-team/host-protocol/Host/RequestValidation", {
    requires: never;
    provides: never;
    error: typeof Problems.InvalidRequestProblem;
    clientError: never;
    requiredForClient: false;
    security: never;
}, HttpApiMiddleware.HttpApiMiddleware<never, typeof Problems.InvalidRequestProblem, never>>;
/** Maps request decoding failures to the host protocol's invalid-request problem. */
export declare class RequestValidation extends RequestValidation_base {
    static readonly layer: import("effect/Layer").Layer<RequestValidation, never, never>;
}
declare const HostToken_base: HttpApiMiddleware.ServiceClass<HostToken, "@marimo-team/host-protocol/Host/HostToken", {
    requires: never;
    provides: never;
    error: readonly [typeof Problems.UnauthorizedProblem, typeof Problems.ForbiddenProblem];
    clientError: never;
    requiredForClient: false;
    security: {
        readonly hostToken: HttpApiSecurity.Http;
    };
}, HttpApiMiddleware.HttpApiMiddlewareSecurity<{
    readonly hostToken: HttpApiSecurity.Http;
}, never, readonly [typeof Problems.UnauthorizedProblem, typeof Problems.ForbiddenProblem], never>>;
/** Admits requests that carry the host record's token from this machine. */
export declare class HostToken extends HostToken_base {
}
export declare const Create: HttpApiEndpoint.HttpApiEndpoint<"create", "POST", "/notebooks", never, never, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>;
export declare const group: <E extends Schema.Constraint, const Endpoints extends readonly HttpApiEndpoint.Constraint[] = readonly []>(events: E, ...endpoints: Endpoints) => HttpApiGroup.HttpApiGroup<"Host", [HttpApiEndpoint.HttpApiEndpoint<"create", "POST", "/notebooks", never, never, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"events", "GET", "/events", never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly kinds: Schema.optionalKey<Schema.String>;
}>, {
    readonly kinds: "kinds";
}>>, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly cursor: Schema.optionalKey<Schema.String>;
}>, {
    readonly cursor: "last-event-id";
}>>, [Exclude<HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]>, HttpApiSchema.WithHeaders<Schema.Top, Schema.Top> | HttpApiSchema.StreamSchema | HttpApiSchema.Upgrade<Schema.Top>>] extends [never] ? HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> extends infer T ? T extends HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> ? T extends HttpApiSchema.StreamSchema ? T : never : never : never : (HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> extends infer T_1 ? T_1 extends HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]> ? T_1 extends HttpApiSchema.StreamSchema ? T_1 : never : never : never) | Schema.toCodecJson<Exclude<HttpApiSchema.StreamSse<Schema.decodeTo<E, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, E["Type"]>, HttpApiSchema.WithHeaders<Schema.Top, Schema.Top> | HttpApiSchema.StreamSchema | HttpApiSchema.Upgrade<Schema.Top>>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem>, never, never>, ...Endpoints][number], false>;
export declare const makeApi: <CatalogEvent extends Schema.Constraint, NotebookEvent extends Schema.Constraint, const CatalogEndpoints extends readonly HttpApiEndpoint.Constraint[], NotebookEndpoint extends HttpApiEndpoint.Constraint, const Groups extends readonly HttpApiGroup.Constraint[]>(events: {
    CatalogStreamEvent: CatalogEvent;
    NotebookStreamEvent: NotebookEvent;
    Event: Schema.Constraint;
    ObjectKind: Schema.Constraint;
}, catalogEndpoints: CatalogEndpoints, notebook: HttpApiGroup.HttpApiGroup<"Notebook", NotebookEndpoint>, ...groups: Groups) => HttpApi.HttpApi<"Host", HttpApiGroup.AddMiddleware<HttpApiGroup.AddMiddleware<(readonly [HttpApiGroup.HttpApiGroup<"Host", [HttpApiEndpoint.HttpApiEndpoint<"create", "POST", "/notebooks", never, never, Schema.toCodecJson<Schema.Struct<{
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
}>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.ConflictProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, HttpApiEndpoint.HttpApiEndpoint<"events", "GET", "/events", never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly kinds: Schema.optionalKey<Schema.String>;
}>, {
    readonly kinds: "kinds";
}>>, never, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
    readonly cursor: Schema.optionalKey<Schema.String>;
}>, {
    readonly cursor: "last-event-id";
}>>, [Exclude<HttpApiSchema.StreamSse<Schema.decodeTo<CatalogEvent, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, CatalogEvent["Type"]>, HttpApiSchema.WithHeaders<Schema.Top, Schema.Top> | HttpApiSchema.StreamSchema | HttpApiSchema.Upgrade<Schema.Top>>] extends [never] ? HttpApiSchema.StreamSse<Schema.decodeTo<CatalogEvent, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, CatalogEvent["Type"]> extends infer T ? T extends HttpApiSchema.StreamSse<Schema.decodeTo<CatalogEvent, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, CatalogEvent["Type"]> ? T extends HttpApiSchema.StreamSchema ? T : never : never : never : (HttpApiSchema.StreamSse<Schema.decodeTo<CatalogEvent, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, CatalogEvent["Type"]> extends infer T_1 ? T_1 extends HttpApiSchema.StreamSse<Schema.decodeTo<CatalogEvent, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, CatalogEvent["Type"]> ? T_1 extends HttpApiSchema.StreamSchema ? T_1 : never : never : never) | Schema.toCodecJson<Exclude<HttpApiSchema.StreamSse<Schema.decodeTo<CatalogEvent, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>, Schema.Never, CatalogEvent["Type"]>, HttpApiSchema.WithHeaders<Schema.Top, Schema.Top> | HttpApiSchema.StreamSchema | HttpApiSchema.Upgrade<Schema.Top>>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem>, never, never>, ...CatalogEndpoints][number], false>, HttpApiGroup.HttpApiGroup<"Notebook", NotebookEndpoint, false>, ...Groups])[number], RequestValidation>, HostToken>>;
export {};
