/** Catalog inspection and result selection for SQL notebooks. @module */
import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError } from "effect/http-api";
/** A database column and the constraints available to the author. */
export declare const Column: Schema.Struct<{
    readonly name: Schema.String;
    readonly type: Schema.String;
    readonly primary: Schema.optionalKey<Schema.Boolean>;
    readonly required: Schema.optionalKey<Schema.Boolean>;
    readonly foreign: Schema.optionalKey<Schema.String>;
}>;
/** Names the shape a catalog relation had when the host read the catalog. */
export declare const Revision: Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">;
export type Revision = typeof Revision.Type;
/** A relation in the database schema and its generated cell, when present. */
export declare const Relation: Schema.Struct<{
    readonly schema: Schema.String;
    readonly name: Schema.String;
    readonly kind: Schema.Literals<readonly ["table", "view"]>;
    readonly reference: Schema.String;
    readonly revision: Schema.optionalKey<Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">>;
    readonly definition: Schema.String;
    readonly columns: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly type: Schema.String;
        readonly primary: Schema.optionalKey<Schema.Boolean>;
        readonly required: Schema.optionalKey<Schema.Boolean>;
        readonly foreign: Schema.optionalKey<Schema.String>;
    }>>;
    readonly cell: Schema.NullOr<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "CellId">;
        readonly etag: Schema.brand<Schema.String, "Etag">;
    }>>;
}>;
export type Relation = typeof Relation.Type;
/** The current database catalog. Relation references are quoted by the serving dialect. */
export declare const Catalog: Schema.Struct<{
    readonly dialect: Schema.String;
    readonly version: Schema.String;
    readonly schemas: Schema.$Array<Schema.String>;
    readonly relations: Schema.$Array<Schema.Struct<{
        readonly schema: Schema.String;
        readonly name: Schema.String;
        readonly kind: Schema.Literals<readonly ["table", "view"]>;
        readonly reference: Schema.String;
        readonly revision: Schema.optionalKey<Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">>;
        readonly definition: Schema.String;
        readonly columns: Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            readonly type: Schema.String;
            readonly primary: Schema.optionalKey<Schema.Boolean>;
            readonly required: Schema.optionalKey<Schema.Boolean>;
            readonly foreign: Schema.optionalKey<Schema.String>;
        }>>;
        readonly cell: Schema.NullOr<Schema.Struct<{
            readonly id: Schema.brand<Schema.String, "CellId">;
            readonly etag: Schema.brand<Schema.String, "Etag">;
        }>>;
    }>>;
}>;
export type Catalog = typeof Catalog.Type;
declare const StaleCatalogRelationProblem_base: HttpApiError.ProblemClass<StaleCatalogRelationProblem, "StaleCatalogRelationProblem", "urn:mori:problem:stale-catalog-relation", 412, {
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">;
}, {}>;
/** The catalog relation's definition or columns changed after the catalog was read. */
export declare class StaleCatalogRelationProblem extends StaleCatalogRelationProblem_base {
}
/** A page or profile read against a catalog relation's current schema. */
export declare const CatalogQuery: Schema.Struct<{
    readonly reference: Schema.NonEmptyString;
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">;
    readonly query: Schema.Union<readonly [Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
        readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly column: Schema.Int;
            readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
        }>>>;
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly limit: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    }>, Schema.Struct<{
        readonly search: Schema.optionalKey<Schema.String>;
        readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
            readonly value: Schema.String;
        }>, Schema.Struct<{
            readonly column: Schema.Int;
            readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
        }>]>>>;
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
    }>]>;
}>;
export type CatalogQuery = typeof CatalogQuery.Type;
/** The editor source evaluated in a protected preview connection. */
export declare const Draft: Schema.Struct<{
    readonly code: Schema.String;
}>;
/** A project data notebook whose backing database can be attached read-only. */
export declare const Source: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "NotebookId">;
    readonly name: Schema.String;
    readonly path: Schema.NullOr<Schema.String>;
    readonly dialect: Schema.Literals<readonly ["duckdb", "sqlite"]>;
    readonly mode: Schema.Literals<readonly ["database", "snapshot"]>;
}>;
export type Source = typeof Source.Type;
/** The two data notebooks to attach to a new SQL notebook. */
export declare const Join: Schema.Struct<{
    readonly left: Schema.brand<Schema.String, "NotebookId">;
    readonly right: Schema.brand<Schema.String, "NotebookId">;
}>;
export type Join = typeof Join.Type;
/**
 * The SQL extension's routes: catalog reads and draft previews on a notebook, and attachable sources and joins on a project.
 */
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.sql", HttpApiEndpoint.HttpApiEndpoint<"catalog", "GET", "/extensions/mori.sql/notebooks/:notebook_id/catalog", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, never, never, Schema.toCodecJson<Schema.Struct<{
        readonly dialect: Schema.String;
        readonly version: Schema.String;
        readonly schemas: Schema.$Array<Schema.String>;
        readonly relations: Schema.$Array<Schema.Struct<{
            readonly schema: Schema.String;
            readonly name: Schema.String;
            readonly kind: Schema.Literals<readonly ["table", "view"]>;
            readonly reference: Schema.String;
            readonly revision: Schema.optionalKey<Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">>;
            readonly definition: Schema.String;
            readonly columns: Schema.$Array<Schema.Struct<{
                readonly name: Schema.String;
                readonly type: Schema.String;
                readonly primary: Schema.optionalKey<Schema.Boolean>;
                readonly required: Schema.optionalKey<Schema.Boolean>;
                readonly foreign: Schema.optionalKey<Schema.String>;
            }>>;
            readonly cell: Schema.NullOr<Schema.Struct<{
                readonly id: Schema.brand<Schema.String, "CellId">;
                readonly etag: Schema.brand<Schema.String, "Etag">;
            }>>;
        }>>;
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never> | HttpApiEndpoint.HttpApiEndpoint<"queryCatalog", "POST", "/extensions/mori.sql/notebooks/:notebook_id/catalog/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly reference: Schema.NonEmptyString;
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriSqlCatalogRevision">;
        readonly query: Schema.Union<readonly [Schema.Struct<{
            readonly search: Schema.optionalKey<Schema.String>;
            readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
                readonly value: Schema.String;
            }>, Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
            }>]>>>;
            readonly columns: Schema.optionalKey<Schema.$Array<Schema.Int>>;
            readonly sort: Schema.optionalKey<Schema.$Array<Schema.Struct<{
                readonly column: Schema.Int;
                readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
            }>>>;
            readonly kind: Schema.Literal<"page">;
            readonly offset: Schema.Int;
            readonly limit: Schema.Int;
            readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
        }>, Schema.Struct<{
            readonly search: Schema.optionalKey<Schema.String>;
            readonly filters: Schema.optionalKey<Schema.$Array<Schema.Union<readonly [Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
                readonly value: Schema.String;
            }>, Schema.Struct<{
                readonly column: Schema.Int;
                readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
            }>]>>>;
            readonly kind: Schema.Literal<"profile">;
            readonly column: Schema.Int;
        }>]>;
    }>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"page">;
        readonly offset: Schema.Int;
        readonly total: Schema.Int;
        readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
        readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"profile">;
        readonly column: Schema.Int;
        readonly total: Schema.Int;
        readonly distinct: Schema.Int;
        readonly nulls: Schema.Int;
        readonly min: Schema.NullOr<Schema.String>;
        readonly max: Schema.NullOr<Schema.String>;
        readonly top: Schema.$Array<Schema.Struct<{
            readonly value: Schema.String;
            readonly count: Schema.Int;
        }>>;
        readonly bins: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly low: Schema.String;
            readonly high: Schema.String;
            readonly count: Schema.Int;
        }>>>;
    }>]>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof StaleCatalogRelationProblem>, never, never> | HttpApiEndpoint.HttpApiEndpoint<"preview", "POST", "/extensions/mori.sql/notebooks/:notebook_id/preview", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly code: Schema.String;
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly mimetype: Schema.String;
        readonly data: Schema.String;
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem>, never, never>, false>, import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.sql.projects", HttpApiEndpoint.HttpApiEndpoint<"sources", "GET", "/extensions/mori.sql/projects/:project_id/sources", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly projectId: Schema.brand<Schema.String, "ProjectId">;
    }>, {
        readonly projectId: "project_id";
    }>>, never, never, never, Schema.toCodecJson<Schema.$Array<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "NotebookId">;
        readonly name: Schema.String;
        readonly path: Schema.NullOr<Schema.String>;
        readonly dialect: Schema.Literals<readonly ["duckdb", "sqlite"]>;
        readonly mode: Schema.Literals<readonly ["database", "snapshot"]>;
    }>>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem>, never, never> | HttpApiEndpoint.HttpApiEndpoint<"join", "POST", "/extensions/mori.sql/projects/:project_id/join", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly projectId: Schema.brand<Schema.String, "ProjectId">;
    }>, {
        readonly projectId: "project_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly left: Schema.brand<Schema.String, "NotebookId">;
        readonly right: Schema.brand<Schema.String, "NotebookId">;
    }>>, Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly idempotencyKey: Schema.NonEmptyString;
    }>, {
        readonly idempotencyKey: "idempotency-key";
    }>>, Schema.toCodecJson<Schema.Struct<{
        readonly id: Schema.brand<Schema.String, "NotebookId">;
        readonly project_id: Schema.brand<Schema.String, "ProjectId">;
        readonly path: Schema.NullOr<Schema.String>;
        readonly name: Schema.String;
        readonly operations: Schema.$Array<Schema.String>;
        readonly modified_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    }>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.sql";
};
export default _default;
