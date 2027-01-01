import { Schema } from "effect";
export declare const CreateNotebookRequest: Schema.Struct<{
    readonly project_id: Schema.brand<Schema.String, "ProjectId">;
    readonly path: Schema.optionalKey<Schema.String>;
    readonly name: Schema.optionalKey<Schema.String>;
}>;
export declare const UpdateNotebookRequest: Schema.Struct<{
    readonly path: Schema.optionalKey<Schema.String>;
    readonly name: Schema.optionalKey<Schema.String>;
}>;
export declare const OpenNotebookResponse: Schema.Struct<{
    readonly url: Schema.String;
}>;
export declare const InputReplyRequest: Schema.Struct<{
    readonly value: Schema.String;
}>;
export declare const StartRuntimeRequest: Schema.Struct<{
    readonly decisions: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
}>;
export declare const CellConfigInput: Schema.Struct<{
    readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
    readonly disabled: Schema.optionalKey<Schema.Boolean>;
    readonly hide_code: Schema.optionalKey<Schema.Boolean>;
    readonly expand_output: Schema.optionalKey<Schema.Boolean>;
}>;
export declare const CellInput: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "CellId">;
    readonly code: Schema.String;
    readonly name: Schema.optionalKey<Schema.String>;
    readonly config: Schema.optionalKey<Schema.Struct<{
        readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
        readonly disabled: Schema.optionalKey<Schema.Boolean>;
        readonly hide_code: Schema.optionalKey<Schema.Boolean>;
        readonly expand_output: Schema.optionalKey<Schema.Boolean>;
    }>>;
}>;
export declare const CreateCell: Schema.Struct<{
    readonly kind: Schema.Literal<"create_cell">;
    readonly cell: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly code: Schema.String;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly config: Schema.optionalKey<Schema.Struct<{
            readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
            readonly disabled: Schema.optionalKey<Schema.Boolean>;
            readonly hide_code: Schema.optionalKey<Schema.Boolean>;
            readonly expand_output: Schema.optionalKey<Schema.Boolean>;
        }>>;
    }>;
}>;
export declare const ReplaceCell: Schema.Struct<{
    readonly kind: Schema.Literal<"replace_cell">;
    readonly base_etag: Schema.String;
    readonly cell: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly code: Schema.String;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly config: Schema.optionalKey<Schema.Struct<{
            readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
            readonly disabled: Schema.optionalKey<Schema.Boolean>;
            readonly hide_code: Schema.optionalKey<Schema.Boolean>;
            readonly expand_output: Schema.optionalKey<Schema.Boolean>;
        }>>;
    }>;
}>;
export declare const DeleteCell: Schema.Struct<{
    readonly kind: Schema.Literal<"delete_cell">;
    readonly id: Schema.brand<Schema.String, "CellId">;
    readonly base_etag: Schema.String;
}>;
export declare const SetOrder: Schema.Struct<{
    readonly kind: Schema.Literal<"set_order">;
    readonly base_etag: Schema.String;
    readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
}>;
export declare const Change: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"create_cell">;
    readonly cell: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly code: Schema.String;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly config: Schema.optionalKey<Schema.Struct<{
            readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
            readonly disabled: Schema.optionalKey<Schema.Boolean>;
            readonly hide_code: Schema.optionalKey<Schema.Boolean>;
            readonly expand_output: Schema.optionalKey<Schema.Boolean>;
        }>>;
    }>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"replace_cell">;
    readonly base_etag: Schema.String;
    readonly cell: Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly code: Schema.String;
        readonly name: Schema.optionalKey<Schema.String>;
        readonly config: Schema.optionalKey<Schema.Struct<{
            readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
            readonly disabled: Schema.optionalKey<Schema.Boolean>;
            readonly hide_code: Schema.optionalKey<Schema.Boolean>;
            readonly expand_output: Schema.optionalKey<Schema.Boolean>;
        }>>;
    }>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"delete_cell">;
    readonly id: Schema.brand<Schema.String, "CellId">;
    readonly base_etag: Schema.String;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"set_order">;
    readonly base_etag: Schema.String;
    readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
}>]>;
export declare const EditRequest: Schema.Struct<{
    readonly changes: Schema.$Array<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"create_cell">;
        readonly cell: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly code: Schema.String;
            readonly name: Schema.optionalKey<Schema.String>;
            readonly config: Schema.optionalKey<Schema.Struct<{
                readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
                readonly disabled: Schema.optionalKey<Schema.Boolean>;
                readonly hide_code: Schema.optionalKey<Schema.Boolean>;
                readonly expand_output: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"replace_cell">;
        readonly base_etag: Schema.String;
        readonly cell: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly code: Schema.String;
            readonly name: Schema.optionalKey<Schema.String>;
            readonly config: Schema.optionalKey<Schema.Struct<{
                readonly column: Schema.optionalKey<Schema.NullOr<Schema.Number>>;
                readonly disabled: Schema.optionalKey<Schema.Boolean>;
                readonly hide_code: Schema.optionalKey<Schema.Boolean>;
                readonly expand_output: Schema.optionalKey<Schema.Boolean>;
            }>>;
        }>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"delete_cell">;
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly base_etag: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"set_order">;
        readonly base_etag: Schema.String;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
    }>]>>;
}>;
export declare const CellVersion: Schema.Struct<{
    readonly etag: Schema.brand<Schema.String, "Etag">;
    readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
    readonly version: Schema.Number;
}>;
export declare const EditResponse: Schema.Struct<{
    readonly document: Schema.Struct<{
        readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
        readonly order: Schema.$Array<Schema.brand<Schema.String, "CellId">>;
        readonly app_config: Schema.$Record<Schema.String, Schema.Codec<Schema.Json, Schema.Json, never, never>>;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly saved_etag: Schema.NullOr<Schema.brand<Schema.String, "Etag">>;
        readonly order_etag: Schema.brand<Schema.String, "Etag">;
        readonly app_config_etag: Schema.brand<Schema.String, "Etag">;
        readonly version: Schema.Number;
    }>;
    readonly cells: Schema.$Record<Schema.String, Schema.NullOr<Schema.Struct<{
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly code_fingerprint: Schema.brand<Schema.String, "CodeFingerprint">;
        readonly version: Schema.Number;
    }>>>;
}>;
export declare const SaveRequest: Schema.Struct<{
    readonly decisions: Schema.optionalKey<Schema.$Record<Schema.String, Schema.String>>;
}>;
export declare const RequestedCell: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "CellId">;
    readonly etag: Schema.optionalKey<Schema.brand<Schema.String, "Etag">>;
}>;
export declare const RunRequest: Schema.Struct<{
    readonly cells: Schema.$Array<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly etag: Schema.optionalKey<Schema.brand<Schema.String, "Etag">>;
    }>>;
}>;
export declare const ExecuteRequest: Schema.Struct<{
    readonly code: Schema.String;
}>;
