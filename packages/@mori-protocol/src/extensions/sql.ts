/** Catalog inspection and result selection for SQL notebooks. @module */
import * as Problems from "@marimo-team/host-protocol/Problems";
import {
  CellId,
  Etag,
  Media,
  Notebook,
  NotebookId,
} from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema, OpenApi } from "effect/http-api";
import {
  defineHostExtension,
  notebookGroup,
  projectGroup,
} from "../defineHostExtension.ts";
import * as P from "../Parameters.ts";
import * as Relations from "./relations.ts";

/** A database column and the constraints available to the author. */
export const Column = Schema.Struct({
  name: Schema.String.annotateKey({ description: "The column's name." }),
  type: Schema.String.annotateKey({
    description: "The type as the database declares it.",
  }),
  primary: Schema.optionalKey(
    Schema.Boolean.annotateKey({
      description: "Whether the column is part of the primary key. Omitted for no.",
    }),
  ),
  required: Schema.optionalKey(
    Schema.Boolean.annotateKey({
      description: "Whether the column refuses null. Omitted for no.",
    }),
  ),
  foreign: Schema.optionalKey(
    Schema.String.annotateKey({
      description: "The column a foreign key points to. Omitted without one.",
    }),
  ),
}).annotate({
  identifier: "MoriSqlColumn",
  description: "A database column and the constraints on it.",
});

/** Names the shape a catalog relation had when the host read the catalog. */
export const Revision = Schema.NonEmptyString.pipe(
  Schema.brand("MoriSqlCatalogRevision"),
).annotate({
  identifier: "MoriSqlCatalogRevision",
  description:
    "Names a catalog relation's definition and columns, and for a temporary relation the session that holds it. It is opaque, and says nothing about the rows.",
});
export type Revision = typeof Revision.Type;

const GeneratedCell = Schema.Struct({
  id: CellId.annotateKey({ description: "The cell's id." }),
  etag: Etag.annotateKey({ description: "The cell's etag when the catalog was read." }),
}).annotate({
  identifier: "MoriSqlGeneratedCell",
  description: "The cell the host generated for a relation.",
});

/** A relation in the database schema and its generated cell, when present. */
export const Relation = Schema.Struct({
  schema: Schema.String.annotateKey({
    description: "The schema that holds the relation, `temp` for the session's own.",
  }),
  name: Schema.String.annotateKey({ description: "The relation's name, unquoted." }),
  kind: Schema.Literals(["table", "view"]).annotateKey({
    description: "What the relation is in the database.",
  }),
  reference: Schema.String.annotateKey({
    description: "The name quoted for the dialect, ready to paste into a query.",
  }),
  revision: Schema.optionalKey(
    Revision.annotateKey({
      description:
        "What `mori.sql.catalog.query` takes. Omitted when the notebook does not serve it.",
    }),
  ),
  definition: Schema.String.annotateKey({ description: "The relation's SQL." }),
  columns: Schema.Array(Column).annotateKey({ description: "The columns in order." }),
  cell: Schema.NullOr(GeneratedCell).annotateKey({
    description: "The cell the host generated for the relation, or null.",
  }),
}).annotate({
  identifier: "MoriSqlRelation",
  description: "A table or view of the database.",
});
export type Relation = typeof Relation.Type;

/** The current database catalog. Relation references are quoted by the serving dialect. */
export const Catalog = Schema.Struct({
  dialect: Schema.String.annotateKey({
    description: "The engine, such as `duckdb` or `sqlite`.",
  }),
  version: Schema.String.annotateKey({ description: "The engine's version." }),
  schemas: Schema.Array(Schema.String).annotateKey({
    description: "The names of the database's schemas.",
  }),
  relations: Schema.Array(Relation).annotateKey({
    description: "The tables and views of every schema.",
  }),
}).annotate({
  identifier: "MoriSqlCatalog",
  description: "What a SQL notebook's database holds.",
});
export type Catalog = typeof Catalog.Type;

const catalog = HttpApiEndpoint.get("catalog", "/catalog", {
  params: P.notebook,
  success: Catalog,
  error: [...Problems.Common.members, Problems.UnsupportedOperationProblem],
})
  .annotate(OpenApi.Identifier, "mori.sql.catalog")
  .annotate(OpenApi.Summary, "Read the database schema and relation definitions")
  .annotate(
    OpenApi.Description,
    "Answers the schemas, tables and views from the database's metadata, also while no runtime runs. The stream carries no catalog, so a client reads it again after a run.",
  );

/** The catalog relation's definition or columns changed after the catalog was read. */
export class StaleCatalogRelationProblem extends HttpApiError.Problem<StaleCatalogRelationProblem>()(
  "StaleCatalogRelationProblem",
  {
    type: "urn:mori:problem:stale-catalog-relation",
    status: 412,
    title: "Stale catalog relation",
  },
  {
    revision: Revision.annotateKey({ description: "The relation's revision now." }),
  },
  { description: "The catalog relation has another revision than the request names." },
) {}

/** A page or profile read against a catalog relation's current schema. */
export const CatalogQuery = Schema.Struct({
  reference: Schema.NonEmptyString.annotateKey({
    description: "The relation's `reference` in the catalog.",
  }),
  revision: Revision.annotateKey({
    description: "The relation's `revision` in the catalog.",
  }),
  query: Relations.Query.annotateKey({
    description: "What to read, tagged on `kind`.",
  }),
}).annotate({
  identifier: "MoriSqlCatalogQuery",
  description: "A query of a live catalog relation.",
});
export type CatalogQuery = typeof CatalogQuery.Type;

const catalogQuery = HttpApiEndpoint.post("queryCatalog", "/catalog/query", {
  params: P.notebook,
  payload: CatalogQuery,
  success: Relations.Result,
  error: [
    ...Problems.Common.members,
    Problems.UnsupportedOperationProblem,
    StaleCatalogRelationProblem,
  ],
})
  .annotate(OpenApi.Identifier, "mori.sql.catalog.query")
  .annotate(OpenApi.Summary, "Read a page or profile from a live catalog relation")
  .annotate(
    OpenApi.Description,
    "Send the reference and schema revision returned by the catalog. Pages return a full count for the active filters and at most the requested rows. Profiles aggregate the same selection. Another revision answers `stale-catalog-relation` with the current one.",
  );

/** The editor source evaluated in a protected preview connection. */
export const Draft = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(16_384)).annotateKey({
    description: "One `SELECT` statement, as the editor holds it.",
  }),
}).annotate({
  identifier: "MoriSqlDraft",
  description: "A query to try without running a cell.",
});

const preview = HttpApiEndpoint.post("preview", "/preview", {
  params: P.notebook,
  payload: Draft,
  success: Media,
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.sql.preview")
  .annotate(
    OpenApi.Summary,
    "Preview a single read-only SQL query from an editor draft",
  )
  .annotate(
    OpenApi.Description,
    "Runs the draft read-only on a connection of its own and answers what it would show. The notebook and its runtime stay as they are. A notebook runs one preview at a time, and another answers `conflict`.",
  );

const ReplayedSelection = Schema.Struct({
  kind: Schema.Literal("sql").annotateKey({
    description: "The selection can run again as SQL.",
  }),
  sql: Schema.String.annotateKey({ description: "The query." }),
  code: Schema.String.annotateKey({
    description: "The code of a new cell that runs the query in this notebook.",
  }),
}).annotate({
  identifier: "MoriSqlReplayedSelection",
  description: "SQL that selects the same rows from the result's source.",
});

const RetainedSelection = Schema.Struct({
  kind: Schema.Literal("snapshot").annotateKey({
    description: "Only the retained rows hold the selection.",
  }),
  reason: Schema.String.annotateKey({
    description: "Why the host cannot run the result's source again.",
  }),
}).annotate({
  identifier: "MoriSqlRetainedSelection",
  description: "A selection to export from the retained rows.",
});

/** Runnable SQL in the source notebook, or the option to export the retained rows. */
export const SelectionQuery = Schema.Union([
  ReplayedSelection,
  RetainedSelection,
]).annotate({
  identifier: "MoriSqlSelection",
  description: "A selection as SQL, or why it has none, tagged on `kind`.",
});
export type SelectionQuery = typeof SelectionQuery.Type;

/** The body of `mori.sql.selection`: a selection of one relation revision. */
export const SelectionRequest = Schema.Struct({
  revision: Relations.Revision.annotateKey({
    description: "The `revision` of the table's descriptor.",
  }),
  selection: Relations.ExportSelection.annotateKey({
    description: "The columns, order and rows to turn into SQL.",
  }),
}).annotate({
  identifier: "MoriSqlSelectionRequest",
  description: "A selection of one immutable table.",
});

const selectionQuery = HttpApiEndpoint.post(
  "selection",
  "/executions/:execution_id/selection",
  {
    params: P.execution,
    payload: SelectionRequest,
    success: SelectionQuery,
    error: [
      ...Problems.Common.members,
      Problems.UnsupportedOperationProblem,
      Relations.StaleRelationProblem,
    ],
  },
)
  .annotate(OpenApi.Identifier, "mori.sql.selection")
  .annotate(OpenApi.Summary, "Generate notebook SQL for a retained result selection")
  .annotate(
    OpenApi.Description,
    "Answers SQL that selects the same rows from the result's source, or the reason to export the retained rows instead. The notebook stays as it is. Another revision answers `stale-relation`.",
  );

/** A project data notebook whose backing database can be attached read-only. */
export const Source = Schema.Struct({
  id: NotebookId.annotateKey({ description: "The notebook to name in a join." }),
  name: Schema.String.annotateKey({ description: "The notebook's name." }),
  path: Schema.NullOr(Schema.String).annotateKey({
    description: "The notebook's path in the project, or null without a file.",
  }),
  dialect: Schema.Literals(["duckdb", "sqlite"]).annotateKey({
    description: "The engine that opens it. A join takes two of the same.",
  }),
  mode: Schema.Literals(["database", "snapshot"]).annotateKey({
    description:
      "`database` when a join attaches the file as it is, `snapshot` when it attaches the rows the host read from a tabular file.",
  }),
}).annotate({
  identifier: "MoriSqlSource",
  description: "A data notebook a join can attach read-only.",
});
export type Source = typeof Source.Type;

const sources = HttpApiEndpoint.get("sources", "/sources", {
  params: P.project,
  success: Schema.Array(Source),
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.sql.sources")
  .annotate(OpenApi.Summary, "List the project's attachable data notebooks")
  .annotate(OpenApi.Description, "Answers the data notebooks `mori.sql.join` takes.");

/** The two data notebooks to attach to a new SQL notebook. */
export const Join = Schema.Struct({
  left: NotebookId.annotateKey({ description: "One source's notebook id." }),
  right: NotebookId.annotateKey({ description: "The other source's notebook id." }),
}).annotate({
  identifier: "MoriSqlJoin",
  description: "Two data notebooks to attach to a new SQL notebook.",
});
export type Join = typeof Join.Type;

const join = HttpApiEndpoint.post("join", "/join", {
  params: P.project,
  headers: P.idempotent,
  payload: Join,
  success: Notebook.pipe(HttpApiSchema.status(201)),
  error: Problems.Mutation.members,
})
  .annotate(OpenApi.Identifier, "mori.sql.join")
  .annotate(OpenApi.Summary, "Create a SQL notebook with two read-only attachments")
  .annotate(
    OpenApi.Description,
    "Creates a notebook that attaches both sources and answers its record, which the catalog stream publishes with this request's key.",
  );

/**
 * The SQL extension's routes: catalog reads, draft previews and Selection SQL on a
 * notebook, and attachable sources and joins on a project.
 */
export default defineHostExtension({
  name: "mori.sql",
  objects: [],
  groups: [
    notebookGroup("mori.sql", [catalog, preview, catalogQuery, selectionQuery]),
    projectGroup("mori.sql", [sources, join]),
  ],
});
