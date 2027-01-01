/** The path, query, and header parameters that endpoints share. */
import { Schema } from "effect";
export declare const AttachmentIdentity: Schema.String;
export declare const AttachmentKind: Schema.String;
export declare const AttachmentName: Schema.String;
export declare const IdempotencyKey: Schema.NonEmptyString;
export declare const NotebookId: Schema.brand<Schema.String, "NotebookId">;
export declare const RunId: Schema.brand<Schema.String, "RunId">;
export declare const InputId: Schema.brand<Schema.String, "ItemId">;
export declare const RunFilter: Schema.brand<Schema.String, "RunId">;
export declare const Kinds: Schema.String;
export declare const LastEventId: Schema.String;
export declare const IfMatch: Schema.String;
/** The notebook a route names in its path. */
export declare const notebook: Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>;
/** The key every mutation carries. */
export declare const idempotent: Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>;
