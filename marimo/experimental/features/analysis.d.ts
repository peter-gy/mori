import { Schema } from "effect";
export declare const CellDiagnostic: Schema.Struct<{
    readonly source: Schema.String;
    readonly kind: Schema.String;
    readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
    readonly message: Schema.String;
    readonly range: Schema.NullOr<Schema.Struct<{
        readonly start: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
        readonly end: Schema.Struct<{
            readonly line: Schema.Number;
            readonly character: Schema.Number;
        }>;
    }>>;
    readonly related: Schema.$Array<Schema.Struct<{
        readonly cell_id: Schema.brand<Schema.String, "CellId">;
        readonly range: Schema.NullOr<Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>>;
        readonly message: Schema.String;
    }>>;
}>;
export declare const CellAnalysis: Schema.Struct<{
    readonly defs: Schema.$Array<Schema.String>;
    readonly refs: Schema.$Array<Schema.String>;
    readonly parents: Schema.optionalKey<Schema.$Array<Schema.brand<Schema.String, "CellId">>>;
    readonly diagnostics: Schema.$Array<Schema.Struct<{
        readonly source: Schema.String;
        readonly kind: Schema.String;
        readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
        readonly message: Schema.String;
        readonly range: Schema.NullOr<Schema.Struct<{
            readonly start: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
            readonly end: Schema.Struct<{
                readonly line: Schema.Number;
                readonly character: Schema.Number;
            }>;
        }>>;
        readonly related: Schema.$Array<Schema.Struct<{
            readonly cell_id: Schema.brand<Schema.String, "CellId">;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly message: Schema.String;
        }>>;
    }>>;
}>;
export declare const Analysis: Schema.Struct<{
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly document_etag: Schema.brand<Schema.String, "Etag">;
    readonly cells: Schema.$Record<Schema.String, Schema.Struct<{
        readonly defs: Schema.$Array<Schema.String>;
        readonly refs: Schema.$Array<Schema.String>;
        readonly parents: Schema.optionalKey<Schema.$Array<Schema.brand<Schema.String, "CellId">>>;
        readonly diagnostics: Schema.$Array<Schema.Struct<{
            readonly source: Schema.String;
            readonly kind: Schema.String;
            readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
            readonly message: Schema.String;
            readonly range: Schema.NullOr<Schema.Struct<{
                readonly start: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
                readonly end: Schema.Struct<{
                    readonly line: Schema.Number;
                    readonly character: Schema.Number;
                }>;
            }>>;
            readonly related: Schema.$Array<Schema.Struct<{
                readonly cell_id: Schema.brand<Schema.String, "CellId">;
                readonly range: Schema.NullOr<Schema.Struct<{
                    readonly start: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                    readonly end: Schema.Struct<{
                        readonly line: Schema.Number;
                        readonly character: Schema.Number;
                    }>;
                }>>;
                readonly message: Schema.String;
            }>>;
        }>>;
    }>>;
}>;
declare const _default: {
    objects: readonly {
        readonly kind: "analysis";
        readonly put: Schema.Struct<{
            readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly cells: Schema.$Record<Schema.String, Schema.Struct<{
                readonly defs: Schema.$Array<Schema.String>;
                readonly refs: Schema.$Array<Schema.String>;
                readonly parents: Schema.optionalKey<Schema.$Array<Schema.brand<Schema.String, "CellId">>>;
                readonly diagnostics: Schema.$Array<Schema.Struct<{
                    readonly source: Schema.String;
                    readonly kind: Schema.String;
                    readonly severity: Schema.Literals<readonly ["error", "warning", "information", "hint"]>;
                    readonly message: Schema.String;
                    readonly range: Schema.NullOr<Schema.Struct<{
                        readonly start: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                        readonly end: Schema.Struct<{
                            readonly line: Schema.Number;
                            readonly character: Schema.Number;
                        }>;
                    }>>;
                    readonly related: Schema.$Array<Schema.Struct<{
                        readonly cell_id: Schema.brand<Schema.String, "CellId">;
                        readonly range: Schema.NullOr<Schema.Struct<{
                            readonly start: Schema.Struct<{
                                readonly line: Schema.Number;
                                readonly character: Schema.Number;
                            }>;
                            readonly end: Schema.Struct<{
                                readonly line: Schema.Number;
                                readonly character: Schema.Number;
                            }>;
                        }>>;
                        readonly message: Schema.String;
                    }>>;
                }>>;
            }>>;
        }>;
        readonly streams: readonly ["notebook"];
    }[];
    groups: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
};
export default _default;
