/** Catalog inspection and result selection for SQL notebooks. @module */
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import {
  ExecutionId,
  Media,
  Notebook,
  NotebookId,
  ProjectId,
} from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import * as Relations from "./relations.ts";
import { ExportSelection, StaleRelationProblem } from "./relations.ts";

/** A database column and the constraints available to the author. */
export const Column = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  primary: Schema.optionalKey(Schema.Boolean),
  required: Schema.optionalKey(Schema.Boolean),
  foreign: Schema.optionalKey(Schema.String),
});

/** A relation in the database schema and its generated cell, when present. */
export const Relation = Schema.Struct({
  schema: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["table", "view"]),
  reference: Schema.String,
  // The live read address changes when the catalog relation's schema changes.
  revision: Schema.optionalKey(Schema.NonEmptyString),
  definition: Schema.String,
  columns: Schema.Array(Column),
  cell: Schema.NullOr(Schema.Struct({ id: Schema.String, etag: Schema.String })),
});
export type Relation = typeof Relation.Type;

/** The current database catalog. Relation references are quoted by the serving dialect. */
export const Catalog = Schema.Struct({
  dialect: Schema.String,
  version: Schema.String,
  schemas: Schema.Array(Schema.String),
  relations: Schema.Array(Relation),
}).annotate({ identifier: "MoriSqlCatalog" });
export type Catalog = typeof Catalog.Type;

const catalog = HttpApiEndpoint.get(
  "sqlCatalog",
  "/notebooks/:notebook_id/sql/catalog",
  {
    params: Schema.Struct({ notebookId: NotebookId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id" }),
    ),
    success: Catalog,
    error: [...Problems.Common.members, Problems.UnsupportedOperationProblem],
  },
)
  .annotate(OpenApi.Identifier, "mori.sql.catalog")
  .annotate(OpenApi.Summary, "Read the database schema and relation definitions");

/** A page or profile read against a catalog relation's current schema. */
export const CatalogQuery = Schema.Struct({
  reference: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  query: Relations.Query,
});
export type CatalogQuery = typeof CatalogQuery.Type;

const catalogQuery = HttpApiEndpoint.post(
  "querySqlCatalog",
  "/notebooks/:notebook_id/sql/catalog/query",
  {
    params: Schema.Struct({ notebookId: NotebookId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id" }),
    ),
    payload: CatalogQuery,
    success: Relations.Result,
    error: [
      ...Problems.Common.members,
      Problems.UnsupportedOperationProblem,
      StaleRelationProblem,
    ],
  },
)
  .annotate(OpenApi.Identifier, "mori.sql.catalog.query")
  .annotate(OpenApi.Summary, "Read a page or profile from a live catalog relation")
  .annotate(
    OpenApi.Description,
    "Send the reference and schema revision returned by the catalog. Pages return a full count for the active filters and at most the requested rows. Profiles aggregate the same selection. A different schema revision returns 412.",
  );

/** The editor source evaluated in a protected preview connection. */
export const Draft = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(16_384)),
});

const preview = HttpApiEndpoint.post(
  "previewSqlDraft",
  "/notebooks/:notebook_id/sql/preview",
  {
    params: Schema.Struct({ notebookId: NotebookId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id" }),
    ),
    payload: Draft,
    success: Media,
    error: Problems.Mutation.members,
  },
)
  .annotate(OpenApi.Identifier, "mori.sql.preview")
  .annotate(
    OpenApi.Summary,
    "Preview a single read-only SQL query from an editor draft",
  );

/** Runnable SQL in the source notebook, or the option to export the retained rows. */
export const SelectionQuery = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sql"),
    sql: Schema.String,
    /** The code of a new cell that runs the query in this notebook. */
    code: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("snapshot"), reason: Schema.String }),
]);
export type SelectionQuery = typeof SelectionQuery.Type;

/** The body of `mori.sql.selection`: a selection of one relation revision. */
export const SelectionRequest = Schema.Struct({
  revision: Schema.NonEmptyString,
  selection: ExportSelection,
});

const selectionQuery = HttpApiEndpoint.post(
  "sqlSelectionQuery",
  "/notebooks/:notebook_id/executions/:execution_id/relation/sql",
  {
    params: Schema.Struct({ notebookId: NotebookId, executionId: ExecutionId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id", executionId: "execution_id" }),
    ),
    payload: SelectionRequest,
    success: SelectionQuery,
    error: [
      ...Problems.Common.members,
      Problems.UnsupportedOperationProblem,
      StaleRelationProblem,
    ],
  },
)
  .annotate(OpenApi.Identifier, "mori.sql.selection")
  .annotate(OpenApi.Summary, "Generate notebook SQL for a retained result selection");

/** A project data notebook whose backing database can be attached read-only. */
export const Source = Schema.Struct({
  id: NotebookId,
  name: Schema.String,
  path: Schema.NullOr(Schema.String),
  dialect: Schema.Literals(["duckdb", "sqlite"]),
  mode: Schema.Literals(["database", "snapshot"]),
});
export type Source = typeof Source.Type;

const projectParams = Schema.Struct({ projectId: ProjectId }).pipe(
  Schema.encodeKeys({ projectId: "project_id" }),
);

const sources = HttpApiEndpoint.get("sqlSources", "/projects/:project_id/sql/sources", {
  params: projectParams,
  success: Schema.Array(Source),
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.sql.sources")
  .annotate(OpenApi.Summary, "List the project's attachable data notebooks");

/** The two data notebooks to attach to a new SQL notebook. */
export const Join = Schema.Struct({ left: NotebookId, right: NotebookId });
export type Join = typeof Join.Type;

const join = HttpApiEndpoint.post("sqlJoin", "/projects/:project_id/sql/join", {
  params: projectParams,
  headers: Schema.Struct({ idempotencyKey: Schema.NonEmptyString }).pipe(
    Schema.encodeKeys({ idempotencyKey: "idempotency-key" }),
  ),
  payload: Join,
  success: Notebook.pipe(HttpApiSchema.status(201)),
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.sql.join")
  .annotate(OpenApi.Summary, "Create a SQL notebook with two read-only attachments");

/** The feature's routes, which a SQL host serves in a group of their own. */
export const group = HttpApiGroup.make("Sql").add(
  sources,
  join,
  catalog,
  preview,
  catalogQuery,
  selectionQuery,
);

export default defineFeature({
  catalog: { endpoints: [sources, join] },
  notebook: { endpoints: [catalog, preview, catalogQuery, selectionQuery] },
});
