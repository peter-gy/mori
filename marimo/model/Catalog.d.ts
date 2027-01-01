/** The host and the projects and notebooks it presents. */
import { Schema } from "effect";
export declare const Host: Schema.Struct<{
    readonly operations: Schema.$Array<Schema.String>;
}>;
export declare const ProjectStatus: Schema.Literals<readonly ["indexing", "indexed", "partial"]>;
export declare const Project: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "ProjectId">;
    readonly name: Schema.String;
    readonly root: Schema.NullOr<Schema.String>;
    readonly status: Schema.Literals<readonly ["indexing", "indexed", "partial"]>;
    readonly message: Schema.NullOr<Schema.String>;
    readonly operations: Schema.$Array<Schema.String>;
}>;
export declare const Notebook: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "NotebookId">;
    readonly project_id: Schema.brand<Schema.String, "ProjectId">;
    readonly path: Schema.NullOr<Schema.String>;
    readonly name: Schema.String;
    readonly operations: Schema.$Array<Schema.String>;
    readonly modified_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
}>;
