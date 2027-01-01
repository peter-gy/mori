import { type Array as Arr, Schema } from "effect";
import { type HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
export declare function makeGroup<const Id extends string, const Endpoints extends Arr.NonEmptyReadonlyArray<HttpApiEndpoint.Constraint>>(id: Id, ...endpoints: Endpoints): HttpApiGroup.HttpApiGroup<Id, [...Endpoints][number], false>;
export declare function sseEvents<S extends Schema.Constraint>(events: S): Schema.decodeTo<S, Schema.Struct<{
    readonly event: Schema.String;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.fromJsonString<Schema.Codec<Schema.Json, Schema.Json, never, never>>;
}>, never, never>;
export declare function response<A, I, const Status extends number>(body: Schema.Codec<A, I>, status: Status): Schema.decodeTo<Schema.Struct<{
    readonly status: Schema.Literal<Status>;
    readonly body: Schema.toType<Schema.Codec<A, I, never, never>>;
}>, Schema.Codec<A, I, never, never>, never, never>;
