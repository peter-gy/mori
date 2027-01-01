/** The events each stream carries, derived from the object table. */
import { Schema } from "effect";
import type { ObjectDefinition, RemovableObjectDefinition, StreamName } from "../Objects.js";
declare function changed<const Kind extends string, S extends Schema.Constraint>(kind: Kind, record: S, streams: ReadonlyArray<StreamName>): Schema.Struct<{
    readonly event: Schema.Literal<Kind>;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.Struct<{
        readonly request_id: Schema.optionalKey<Schema.String>;
        readonly time: Schema.optionalKey<Schema.brand<Schema.String, "Timestamp">>;
    } & { readonly [K in Kind]: S; }>;
}>;
declare function removed<const Kind extends string, Id extends Schema.Constraint>(kind: Kind, id: Id, streams: ReadonlyArray<StreamName>): Schema.Struct<{
    readonly event: Schema.Literal<`${Kind}.removed`>;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.Struct<{
        readonly request_id: Schema.optionalKey<Schema.String>;
        readonly time: Schema.optionalKey<Schema.brand<Schema.String, "Timestamp">>;
    } & {
        readonly id: Id;
    }>;
}>;
declare function patched<const Kind extends string, S extends Schema.Constraint>(kind: Kind, patch: S, streams: ReadonlyArray<StreamName>): Schema.Struct<{
    readonly event: Schema.Literal<`${Kind}.patched`>;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.Struct<{
        readonly patch: S;
    } & {
        readonly request_id: Schema.optionalKey<Schema.String>;
        readonly time: Schema.brand<Schema.String, "Timestamp">;
    }>;
}>;
declare function posted<const Kind extends string, S extends Schema.Constraint>(kind: Kind, message: S, streams: ReadonlyArray<StreamName>): Schema.Struct<{
    readonly event: Schema.Literal<`${Kind}.posted`>;
    readonly id: Schema.optionalKey<Schema.String>;
    readonly data: Schema.Struct<{
        readonly message: S;
    } & {
        readonly request_id: Schema.optionalKey<Schema.String>;
        readonly time: Schema.brand<Schema.String, "Timestamp">;
    }>;
}>;
export declare const JsonValue: Schema.Codec<Schema.Json, Schema.Json, never, never>;
export declare const Custom: Schema.Struct<{
    readonly type: Schema.String;
    readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
}>;
type Changed<O> = O extends ObjectDefinition ? ReturnType<typeof changed<O["kind"], O["put"]>> : never;
type Removed<O> = O extends ObjectDefinition & {
    readonly put: RemovableObjectDefinition["put"];
} ? true extends O["delete" & keyof O] ? ReturnType<typeof removed<O["kind"], O["put"]["fields"]["id"]>> : never : never;
type Patched<O> = O extends ObjectDefinition & {
    readonly patch?: infer S;
} ? S extends Schema.Constraint ? ReturnType<typeof patched<O["kind"], S>> : never : never;
type Posted<O> = O extends ObjectDefinition & {
    readonly post?: infer S;
} ? S extends Schema.Constraint ? ReturnType<typeof posted<O["kind"], S>> : never : never;
type CarriedBy<O, Stream extends StreamName> = O extends ObjectDefinition ? Stream extends O["streams"][number] ? O : never : never;
/** Derive the stream schemas from the published objects. */
export declare function derive<const Objects extends ReadonlyArray<ObjectDefinition>>(objects: Objects): {
    CatalogStreamEvent: Schema.Union<readonly (Schema.Struct<{
        readonly event: Schema.Literal<"reset">;
        readonly id: Schema.optionalKey<Schema.String>;
        readonly data: Schema.$Record<Schema.String, Schema.Never>;
    }> | Schema.Struct<{
        readonly event: Schema.Literal<"ready">;
        readonly id: Schema.String;
        readonly data: Schema.$Record<Schema.String, Schema.Never>;
    }> | Changed<CarriedBy<Objects[number], "catalog">> | Patched<CarriedBy<Objects[number], "catalog">> | Posted<CarriedBy<Objects[number], "catalog">> | Removed<CarriedBy<Objects[number], "catalog">>)[]>;
    NotebookStreamEvent: Schema.Union<readonly (Schema.Struct<{
        readonly event: Schema.Literal<"custom">;
        readonly id: Schema.optionalKey<Schema.String>;
        readonly data: Schema.Struct<{
            readonly custom: Schema.Struct<{
                readonly type: Schema.String;
                readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
            }>;
        } & {
            readonly request_id: Schema.optionalKey<Schema.String>;
            readonly time: Schema.brand<Schema.String, "Timestamp">;
        }>;
    }> | Schema.Struct<{
        readonly event: Schema.Literal<"reset">;
        readonly id: Schema.optionalKey<Schema.String>;
        readonly data: Schema.$Record<Schema.String, Schema.Never>;
    }> | Schema.Struct<{
        readonly event: Schema.Literal<"ready">;
        readonly id: Schema.String;
        readonly data: Schema.$Record<Schema.String, Schema.Never>;
    }> | Changed<CarriedBy<Objects[number], "notebook">> | Patched<CarriedBy<Objects[number], "notebook">> | Posted<CarriedBy<Objects[number], "notebook">> | Removed<CarriedBy<Objects[number], "notebook">>)[]>;
    Event: Schema.Union<readonly (Schema.Struct<{
        readonly event: Schema.Literal<"custom">;
        readonly id: Schema.optionalKey<Schema.String>;
        readonly data: Schema.Struct<{
            readonly custom: Schema.Struct<{
                readonly type: Schema.String;
                readonly data: Schema.Codec<Schema.Json, Schema.Json, never, never>;
            }>;
        } & {
            readonly request_id: Schema.optionalKey<Schema.String>;
            readonly time: Schema.brand<Schema.String, "Timestamp">;
        }>;
    }> | Schema.Struct<{
        readonly event: Schema.Literal<"reset">;
        readonly id: Schema.optionalKey<Schema.String>;
        readonly data: Schema.$Record<Schema.String, Schema.Never>;
    }> | Schema.Struct<{
        readonly event: Schema.Literal<"ready">;
        readonly id: Schema.String;
        readonly data: Schema.$Record<Schema.String, Schema.Never>;
    }> | Changed<Objects[number]> | Patched<Objects[number]> | Posted<Objects[number]> | Removed<Objects[number]>)[]>;
    ObjectKind: Schema.Literals<readonly [...string[], "custom"]>;
};
export {};
