/** What an execution produces as it runs and the names it binds. */
import { Schema } from "effect";
export declare const ConsoleText: Schema.Struct<{
    readonly kind: Schema.Literal<"text">;
    readonly stream: Schema.Literals<readonly ["stdout", "stderr"]>;
    readonly text: Schema.String;
}>;
export declare const ConsoleMedia: Schema.Struct<{
    readonly kind: Schema.Literal<"media">;
    readonly media: Schema.Struct<{
        readonly mimetype: Schema.String;
        readonly data: Schema.String;
    }>;
}>;
export declare const ConsoleContent: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"text">;
    readonly stream: Schema.Literals<readonly ["stdout", "stderr"]>;
    readonly text: Schema.String;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"media">;
    readonly media: Schema.Struct<{
        readonly mimetype: Schema.String;
        readonly data: Schema.String;
    }>;
}>]>;
export declare const Console: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ItemId">;
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
    readonly seq: Schema.Number;
    readonly content: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"text">;
        readonly stream: Schema.Literals<readonly ["stdout", "stderr"]>;
        readonly text: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"media">;
        readonly media: Schema.Struct<{
            readonly mimetype: Schema.String;
            readonly data: Schema.String;
        }>;
    }>]>;
}>;
export declare const Output: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ItemId">;
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
    readonly media: Schema.NullOr<Schema.Struct<{
        readonly mimetype: Schema.String;
        readonly data: Schema.String;
    }>>;
}>;
export declare const InputStatus: Schema.Literals<readonly ["pending", "answered", "cancelled"]>;
export declare const Input: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ItemId">;
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
    readonly seq: Schema.Number;
    readonly prompt: Schema.String;
    readonly password: Schema.Boolean;
    readonly status: Schema.Literals<readonly ["pending", "answered", "cancelled"]>;
}>;
export declare const Variable: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ItemId">;
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
    readonly name: Schema.String;
    readonly revision: Schema.Struct<{
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly update: Schema.Number;
    }>;
    readonly type: Schema.NullOr<Schema.String>;
    readonly preview: Schema.NullOr<Schema.String>;
}>;
