import { Schema } from "effect";
export declare const Cursor: Schema.String;
export declare function timedMessage<const Fields extends Schema.Struct.Fields>(fields: Fields): Schema.Struct<Fields & {
    readonly request_id: Schema.optionalKey<Schema.String>;
    readonly time: Schema.brand<Schema.String, "Timestamp">;
}>;
export declare function message<const Fields extends Schema.Struct.Fields>(fields: Fields): Schema.Struct<{
    readonly request_id: Schema.optionalKey<Schema.String>;
    readonly time: Schema.optionalKey<Schema.brand<Schema.String, "Timestamp">>;
} & Fields>;
export declare function event<const Name extends string, Data extends Schema.Constraint, Id extends Schema.Constraint>(name: Name, data: Data, options: {
    readonly id: Id;
}): Schema.Struct<{
    readonly event: Schema.Literal<Name>;
    readonly id: Id;
    readonly data: Data;
}>;
