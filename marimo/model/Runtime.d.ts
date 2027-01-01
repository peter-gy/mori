/** A notebook's kernel and the consumers attached to the notebook. */
import { Schema } from "effect";
export declare const RuntimeStarting: Schema.Struct<{
    readonly status: Schema.Literal<"starting">;
    readonly message: Schema.NullOr<Schema.String>;
}>;
export declare const RuntimeReady: Schema.Struct<{
    readonly status: Schema.Literal<"ready">;
}>;
export declare const RuntimeStopping: Schema.Struct<{
    readonly status: Schema.Literal<"stopping">;
}>;
export declare const RuntimeStoppedOutcome: Schema.Struct<{
    readonly kind: Schema.Literal<"stopped">;
}>;
export declare const RuntimeFailedOutcome: Schema.Struct<{
    readonly kind: Schema.Literal<"failed">;
    readonly message: Schema.NullOr<Schema.String>;
}>;
export declare const RuntimeOutcome: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"stopped">;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"failed">;
    readonly message: Schema.NullOr<Schema.String>;
}>]>;
export declare const RuntimeEnded: Schema.Struct<{
    readonly status: Schema.Literal<"ended">;
    readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
    readonly outcome: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"stopped">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"failed">;
        readonly message: Schema.NullOr<Schema.String>;
    }>]>;
}>;
export declare const RuntimeState: Schema.Union<readonly [Schema.Struct<{
    readonly status: Schema.Literal<"starting">;
    readonly message: Schema.NullOr<Schema.String>;
}>, Schema.Struct<{
    readonly status: Schema.Literal<"ready">;
}>, Schema.Struct<{
    readonly status: Schema.Literal<"stopping">;
}>, Schema.Struct<{
    readonly status: Schema.Literal<"ended">;
    readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
    readonly outcome: Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"stopped">;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"failed">;
        readonly message: Schema.NullOr<Schema.String>;
    }>]>;
}>]>;
export declare const Runtime: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "RuntimeId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly marimo_version: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
    readonly state: Schema.Union<readonly [Schema.Struct<{
        readonly status: Schema.Literal<"starting">;
        readonly message: Schema.NullOr<Schema.String>;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ready">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"stopping">;
    }>, Schema.Struct<{
        readonly status: Schema.Literal<"ended">;
        readonly ended_at: Schema.brand<Schema.String, "Timestamp">;
        readonly outcome: Schema.Union<readonly [Schema.Struct<{
            readonly kind: Schema.Literal<"stopped">;
        }>, Schema.Struct<{
            readonly kind: Schema.Literal<"failed">;
            readonly message: Schema.NullOr<Schema.String>;
        }>]>;
    }>]>;
}>;
export declare const AttachmentIdentity: Schema.String;
export declare const AttachmentKind: Schema.String;
export declare const AttachmentName: Schema.String;
export declare const Attachment: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "AttachmentId">;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly identity: Schema.NullOr<Schema.String>;
    readonly kind: Schema.String;
    readonly name: Schema.NullOr<Schema.String>;
    readonly created_at: Schema.brand<Schema.String, "Timestamp">;
}>;
