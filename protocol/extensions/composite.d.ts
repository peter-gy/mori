import { Schema } from "effect";
/** The engines one revision of a composite document uses. */
export declare const Composite: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "NotebookId">;
    readonly document_etag: Schema.brand<Schema.String, "Etag">;
    readonly engines: Schema.$Array<Schema.String>;
}>;
/** A source binding a linked value derives from: a variable and the cell that bound it. */
export declare const Ancestor: Schema.Struct<{
    readonly host_id: Schema.NullOr<Schema.String>;
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly cell_id: Schema.brand<Schema.String, "CellId">;
    readonly name: Schema.String;
    readonly locator: Schema.String;
}>;
/** The link cells of one revision of a composite document, and the samples they hold. */
export declare const Links: Schema.Struct<{
    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
    readonly document_etag: Schema.brand<Schema.String, "Etag">;
    readonly host_id: Schema.String;
    readonly links: Schema.$Record<Schema.String, Schema.Struct<{
        readonly locator: Schema.String;
        readonly grant: Schema.NullOr<Schema.String>;
        readonly notebook: Schema.NullOr<Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "NotebookId">;
            readonly name: Schema.String;
            readonly path: Schema.String;
        }>>;
        readonly status: Schema.Literals<readonly ["resolving", "resolved", "unresolved", "ambiguous", "disconnected", "cyclic"]>;
        readonly message: Schema.NullOr<Schema.String>;
        readonly names: Schema.$Record<Schema.String, Schema.Struct<{
            readonly source: Schema.String;
            readonly state: Schema.Literals<readonly ["held", "pending", "unbound", "disconnected", "ended"]>;
            readonly freshness: Schema.Literals<readonly ["current", "outdated", "unbound", "unknown"]>;
            readonly samples: Schema.$Array<Schema.Struct<{
                readonly local_revision: Schema.Struct<{
                    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                    readonly update: Schema.Number;
                }>;
                readonly source_revision: Schema.Struct<{
                    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                    readonly update: Schema.Number;
                }>;
                readonly digest: Schema.String;
                readonly capture: Schema.Literals<readonly ["sample", "snapshot"]>;
                readonly captured_at: Schema.brand<Schema.String, "Timestamp">;
                readonly ancestry: Schema.$Array<Schema.Struct<{
                    readonly host_id: Schema.NullOr<Schema.String>;
                    readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
                    readonly cell_id: Schema.brand<Schema.String, "CellId">;
                    readonly name: Schema.String;
                    readonly locator: Schema.String;
                }>>;
                readonly depth: Schema.Int;
            }>>;
        }>>;
    }>>;
}>;
/** A value a segment's engine read from another engine or a link. */
export declare const Transfer: Schema.Struct<{
    readonly name: Schema.String;
    readonly revision: Schema.Struct<{
        readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
        readonly update: Schema.Number;
    }>;
    readonly digest: Schema.String;
    readonly encoding: Schema.Literals<readonly ["json", "arrow"]>;
    readonly bytes: Schema.Int;
    readonly capture_ms: Schema.NullOr<Schema.Number>;
    readonly materialize_ms: Schema.NullOr<Schema.Number>;
}>;
/**
 * One stretch of a composite run's plan that a single engine evaluated.
 *
 * Engine segments run as one child run on a private engine notebook. Link cells and
 * Markdown cells form segments the composite evaluates itself, with no child run. How far
 * a segment is and how it ended follow from its executions.
 */
export declare const Segment: Schema.Struct<{
    readonly id: Schema.String;
    readonly run_id: Schema.brand<Schema.String, "RunId">;
    readonly engine: Schema.NullOr<Schema.String>;
    readonly execution_ids: Schema.$Array<Schema.brand<Schema.String, "ExecutionId">>;
    readonly inputs: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly revision: Schema.Struct<{
            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
            readonly update: Schema.Number;
        }>;
        readonly digest: Schema.String;
        readonly encoding: Schema.Literals<readonly ["json", "arrow"]>;
        readonly bytes: Schema.Int;
        readonly capture_ms: Schema.NullOr<Schema.Number>;
        readonly materialize_ms: Schema.NullOr<Schema.Number>;
    }>>;
}>;
declare const _default: {
    groups: readonly [];
    objects: readonly ({
        readonly kind: "mori.composite";
        readonly put: Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly engines: Schema.$Array<Schema.String>;
        }>;
        readonly streams: readonly ["catalog"];
        readonly delete: true;
    } | {
        readonly kind: "mori.links";
        readonly put: Schema.Struct<{
            readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
            readonly document_etag: Schema.brand<Schema.String, "Etag">;
            readonly host_id: Schema.String;
            readonly links: Schema.$Record<Schema.String, Schema.Struct<{
                readonly locator: Schema.String;
                readonly grant: Schema.NullOr<Schema.String>;
                readonly notebook: Schema.NullOr<Schema.Struct<{
                    readonly id: Schema.brand<Schema.String, "NotebookId">;
                    readonly name: Schema.String;
                    readonly path: Schema.String;
                }>>;
                readonly status: Schema.Literals<readonly ["resolving", "resolved", "unresolved", "ambiguous", "disconnected", "cyclic"]>;
                readonly message: Schema.NullOr<Schema.String>;
                readonly names: Schema.$Record<Schema.String, Schema.Struct<{
                    readonly source: Schema.String;
                    readonly state: Schema.Literals<readonly ["held", "pending", "unbound", "disconnected", "ended"]>;
                    readonly freshness: Schema.Literals<readonly ["current", "outdated", "unbound", "unknown"]>;
                    readonly samples: Schema.$Array<Schema.Struct<{
                        readonly local_revision: Schema.Struct<{
                            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                            readonly update: Schema.Number;
                        }>;
                        readonly source_revision: Schema.Struct<{
                            readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                            readonly update: Schema.Number;
                        }>;
                        readonly digest: Schema.String;
                        readonly capture: Schema.Literals<readonly ["sample", "snapshot"]>;
                        readonly captured_at: Schema.brand<Schema.String, "Timestamp">;
                        readonly ancestry: Schema.$Array<Schema.Struct<{
                            readonly host_id: Schema.NullOr<Schema.String>;
                            readonly notebook_id: Schema.brand<Schema.String, "NotebookId">;
                            readonly cell_id: Schema.brand<Schema.String, "CellId">;
                            readonly name: Schema.String;
                            readonly locator: Schema.String;
                        }>>;
                        readonly depth: Schema.Int;
                    }>>;
                }>>;
            }>>;
        }>;
        readonly streams: readonly ["notebook"];
        readonly delete?: never;
    } | {
        readonly kind: "mori.segment";
        readonly put: Schema.Struct<{
            readonly id: Schema.String;
            readonly run_id: Schema.brand<Schema.String, "RunId">;
            readonly engine: Schema.NullOr<Schema.String>;
            readonly execution_ids: Schema.$Array<Schema.brand<Schema.String, "ExecutionId">>;
            readonly inputs: Schema.$Array<Schema.Struct<{
                readonly name: Schema.String;
                readonly revision: Schema.Struct<{
                    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
                    readonly update: Schema.Number;
                }>;
                readonly digest: Schema.String;
                readonly encoding: Schema.Literals<readonly ["json", "arrow"]>;
                readonly bytes: Schema.Int;
                readonly capture_ms: Schema.NullOr<Schema.Number>;
                readonly materialize_ms: Schema.NullOr<Schema.Number>;
            }>>;
        }>;
        readonly streams: readonly ["notebook"];
        readonly delete: true;
    })[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.composite";
};
export default _default;
