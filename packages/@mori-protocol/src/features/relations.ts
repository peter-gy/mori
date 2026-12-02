/** Query the immutable rows retained for an execution's displayed table. @module */
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { ExecutionId, ItemId, NotebookId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema, OpenApi } from "effect/http-api";

const Count = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
const Revision = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const Text = Schema.String.check(Schema.isMaxLength(4096));
const Cell = Schema.NullOr(Schema.String);

/** The engine's display name and native type for one column, addressed by its ordinal. */
export const Column = Schema.Struct({ name: Schema.String, type: Schema.String });
export type Column = typeof Column.Type;

/**
 * The table retained by a backend at one immutable revision. `truncated` marks a
 * retained prefix of a larger result, and `rows` then counts the retained rows.
 */
export const Descriptor = Schema.Struct({
  revision: Revision,
  columns: Schema.Array(Column),
  rows: Count,
  truncated: Schema.optionalKey(Schema.Literal(true)),
});
export type Descriptor = typeof Descriptor.Type;

/** A companion to the base output with the same stable item id. */
export const Relation = Schema.Struct({
  id: ItemId,
  execution_id: ExecutionId,
  ...Descriptor.fields,
}).annotate({ identifier: "MoriRelation" });
export type Relation = typeof Relation.Type;

/** Compare a column to a literal, or test whether its value is null. */
export const Filter = Schema.Union([
  Schema.Struct({
    column: Count,
    op: Schema.Literals(["eq", "ne", "lt", "lte", "gt", "gte", "contains"]),
    value: Text,
  }),
  Schema.Struct({ column: Count, op: Schema.Literals(["is_null", "not_null"]) }),
]);
export type Filter = typeof Filter.Type;

/** One key of an ordered, lexicographic sort. */
export const Sort = Schema.Struct({
  column: Count,
  direction: Schema.Literals(["asc", "desc"]),
});
export type Sort = typeof Sort.Type;

const selection = {
  search: Schema.optionalKey(Text),
  filters: Schema.optionalKey(Schema.Array(Filter).check(Schema.isMaxLength(32))),
};

const ordering = {
  columns: Schema.optionalKey(Schema.Array(Count).check(Schema.isMinLength(1))),
  sort: Schema.optionalKey(Schema.Array(Sort).check(Schema.isMaxLength(16))),
};

/** The columns, order and filters of an export of the complete selected result. */
export const ExportSelection = Schema.Struct({ ...ordering, ...selection });
export type ExportSelection = typeof ExportSelection.Type;

/** The media type for a completed Parquet file. */
export const parquetMediaType = "application/vnd.apache.parquet";

/** Read up to 1000 rows within the page byte budget, or summarize one column over the same filtered rows. */
export const Query = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    offset: Count,
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
    encoding: Schema.optionalKey(Schema.Literal("json")),
    ...ordering,
    ...selection,
  }),
  Schema.Struct({ kind: Schema.Literal("profile"), column: Count, ...selection }),
]).annotate({ identifier: "MoriRelationQuery" });
export type Query = typeof Query.Type;

/** The most row data one page carries, counted by {@link pageBudget}. */
export const pageBytes = 4 * 1024 * 1024;

/**
 * Admits a page's rows in order while they fit {@link pageBytes}, counting each row as
 * the UTF-8 length of its JSON array plus one separator. The first row always fits, so
 * a page that starts before the total makes progress.
 */
export function pageBudget() {
  const encoder = new TextEncoder();
  let bytes = 0;
  let rows = 0;
  return (row: ReadonlyArray<string | null>) => {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    if (rows > 0 && bytes + size > pageBytes) {
      return false;
    }
    bytes += size;
    rows += 1;
    return true;
  };
}

/**
 * Cells are display text by default. With JSON encoding, each non-null cell is a complete JSON value.
 *
 * A page holds at most `limit` rows and stops before the row that would pass
 * {@link pageBytes}. It holds at least one row when `offset` is below `total`. Read the
 * next rows at `offset + rows.length`.
 */
export const Page = Schema.Struct({
  kind: Schema.Literal("page"),
  offset: Count,
  total: Count,
  encoding: Schema.optionalKey(Schema.Literal("json")),
  rows: Schema.Array(Schema.Array(Cell)).check(Schema.isMaxLength(1000)),
});
export type Page = typeof Page.Type;

/** Column statistics for the filtered relation, including optional ordered numeric bins. */
export const Profile = Schema.Struct({
  kind: Schema.Literal("profile"),
  column: Count,
  total: Count,
  distinct: Count,
  nulls: Count,
  min: Cell,
  max: Cell,
  top: Schema.Array(Schema.Struct({ value: Schema.String, count: Count })).check(
    Schema.isMaxLength(100),
  ),
  bins: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ low: Schema.String, high: Schema.String, count: Count }),
    ).check(Schema.isMaxLength(100)),
  ),
});
export type Profile = typeof Profile.Type;
export const Result = Schema.Union([Page, Profile]).annotate({
  identifier: "MoriRelationResult",
});
export type Result = typeof Result.Type;

/**
 * Whether a query or an export selection addresses only columns of a relation with
 * `columns` columns, and names each projected column and sort key once.
 */
export function admits(columns: number, query: Query | ExportSelection) {
  const valid = (index: number) =>
    Number.isInteger(index) && index >= 0 && index < columns;
  if (query.filters?.some((filter) => !valid(filter.column))) {
    return false;
  }
  if ("kind" in query && query.kind === "profile") {
    return valid(query.column);
  }
  const projection = query.columns ?? [];
  const order = query.sort?.map((key) => key.column) ?? [];
  return (
    projection.every(valid) &&
    order.every(valid) &&
    new Set(projection).size === projection.length &&
    new Set(order).size === order.length
  );
}

/** The execution's displayed table changed during the interaction. */
export class StaleRelationProblem extends HttpApiError.Problem<StaleRelationProblem>()(
  "StaleRelationProblem",
  { type: "urn:mori:problem:stale-relation", status: 412, title: "Stale relation" },
  { revision: Revision },
) {}

/** The body of `mori.relation.query`: a query at one relation revision. */
export const QueryRequest = Schema.Struct({ revision: Revision, query: Query });

/** The body of `mori.relation.export`: a selection of one relation revision as Parquet. */
export const ExportRequest = Schema.Struct({
  revision: Revision,
  format: Schema.Literal("parquet"),
  selection: ExportSelection,
});

const query = HttpApiEndpoint.post(
  "queryRelation",
  "/notebooks/:notebook_id/executions/:execution_id/relation/query",
  {
    params: Schema.Struct({ notebookId: NotebookId, executionId: ExecutionId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id", executionId: "execution_id" }),
    ),
    payload: QueryRequest,
    success: Result,
    error: [
      ...Problems.Common.members,
      Problems.UnsupportedOperationProblem,
      StaleRelationProblem,
    ],
  },
)
  .annotate(OpenApi.Identifier, "mori.relation.query")
  .annotate(OpenApi.Summary, "Read or profile an execution's retained table")
  .annotate(
    OpenApi.Description,
    "Pass the revision from the execution's mori.relation record. A different current revision returns 412 with that revision. An execution with no retained table returns 404. Column references outside the descriptor return 400.",
  );

const exportRelation = HttpApiEndpoint.post(
  "exportRelation",
  "/notebooks/:notebook_id/executions/:execution_id/relation/export",
  {
    params: Schema.Struct({ notebookId: NotebookId, executionId: ExecutionId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id", executionId: "execution_id" }),
    ),
    payload: ExportRequest,
    success: HttpApiSchema.StreamUint8Array({ contentType: parquetMediaType }),
    error: [
      ...Problems.Common.members,
      Problems.UnsupportedOperationProblem,
      StaleRelationProblem,
    ],
  },
)
  .annotate(OpenApi.Identifier, "mori.relation.export")
  .annotate(
    OpenApi.Summary,
    "Export the selected rows of an execution's retained table",
  )
  .annotate(
    OpenApi.Description,
    "Send the relation revision and the desired selection. A successful response streams a completed Parquet file with its Content-Length.",
  );

export default defineFeature({
  notebook: { endpoints: [query, exportRelation] },
  objects: [
    { kind: "mori.relation", schema: Relation, streams: ["notebook"], removable: true },
  ],
});
