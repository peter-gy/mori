import { Schema } from "effect";
/** The notebook a route names in its path. */
export declare const notebook: Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
}>, {
    readonly notebookId: "notebook_id";
}>;
/** The notebook and the retained execution a route names in its path. */
export declare const execution: Schema.encodeKeys<Schema.Struct<{
    readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
}>, {
    readonly notebookId: "notebook_id";
    readonly executionId: "execution_id";
}>;
/** The project a route names in its path. */
export declare const project: Schema.encodeKeys<Schema.Struct<{
    readonly projectId: Schema.brand<Schema.String, "ProjectId">;
}>, {
    readonly projectId: "project_id";
}>;
/** The key every mutation carries. */
export declare const idempotent: Schema.encodeKeys<Schema.Struct<{
    readonly idempotencyKey: Schema.NonEmptyString;
}>, {
    readonly idempotencyKey: "idempotency-key";
}>;
