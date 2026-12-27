/**
 * Query and export the immutable rows retained for an execution's displayed table.
 *
 * A host that shows a table describes it inside the output record that shows it: the
 * output's media is a marimo mimebundle whose metadata holds the table's
 * {@link Descriptor} under {@link metadataKey}, beside the HTML or text every client
 * draws. The table lives as long as that output shows it, so a client never pairs two
 * records. The [spec](../../extensions/relations/spec.md) defines the queries.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import { ExecutionId, ItemId } from "@marimo-team/host-protocol/Schemas";
import { Option, Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema, OpenApi } from "effect/http-api";
import * as Bundle from "../Bundle.ts";
import { defineHostExtension, notebookGroup } from "../defineHostExtension.ts";
import * as P from "../Parameters.ts";

const Count = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
/** Names one immutable table an execution's output shows. */
export const Revision = Schema.NonEmptyString.check(Schema.isMaxLength(256))
  .pipe(Schema.brand("MoriRelationRevision"))
  .annotate({
    identifier: "MoriRelationRevision",
    description:
      "Names one immutable table. It is opaque and compared for equality within one execution, where the same revision always holds the same columns and rows.",
  });
export type Revision = typeof Revision.Type;
const Text = Schema.String.check(Schema.isMaxLength(4096));
const Cell = Schema.NullOr(Schema.String);
const Ordinal = (description: string) => Count.annotateKey({ description });

/** The engine's display name and native type for one column, addressed by its ordinal. */
export const Column = Schema.Struct({
  name: Schema.String.annotateKey({
    description: "The display name, which may repeat or be empty.",
  }),
  type: Schema.String.annotateKey({
    description: "The engine's own name for the type, such as `DECIMAL(18,2)`.",
  }),
}).annotate({
  identifier: "MoriRelationColumn",
  description: "One column of a table, which requests address by its ordinal.",
});
export type Column = typeof Column.Type;

/** What `mori.relation.export` writes a selection as. */
export const ExportFormat = Schema.Literals(["parquet", "sql"]).annotate({
  identifier: "MoriRelationExportFormat",
  description:
    "What `mori.relation.export` writes: `parquet` for a file with the rows, and `sql` for the query that selects them from the table's source again.",
});
export type ExportFormat = typeof ExportFormat.Type;

/** What became of the relation whose rows a table holds, once its run ended. */
export const SinceRun = Schema.Literals(["changed", "may-have-changed"]).annotate({
  identifier: "MoriRelationSinceRun",
  description:
    "`changed` when the relation has other rows now, and `may-have-changed` when the host cannot tell.",
});
export type SinceRun = typeof SinceRun.Type;

/** The sentence a client shows beside the rows of a table with `since_run`. */
export const sinceRunText = (since: SinceRun) =>
  `The table ${since === "changed" ? "has" : "may have"} changed since this run. These are the rows of the run.`;

/**
 * The table retained by a backend at one immutable revision. `truncated` marks a
 * retained prefix of a larger result, and `rows` then counts the retained rows.
 *
 * `export` lists the formats `mori.relation.export` writes for this table. A table
 * without it can be read and queried but not exported, as when a composite notebook's
 * table lives in an engine that cannot write files.
 */
export const Descriptor = Schema.Struct({
  revision: Revision.annotateKey({
    description: "The table the output shows, which every request names.",
  }),
  columns: Schema.Array(Column).annotateKey({
    description: "The columns in order. Requests address them by zero-based ordinal.",
  }),
  rows: Count.annotateKey({ description: "How many rows the host retained." }),
  truncated: Schema.optionalKey(
    Schema.Literal(true).annotateKey({
      description:
        "Present when the host retained only the leading rows of a larger result.",
    }),
  ),
  since_run: Schema.optionalKey(
    SinceRun.annotateKey({
      description:
        "Present when the rows were read from a relation that changed, or may have, after the run. The rows stay those of the run.",
    }),
  ),
  export: Schema.optionalKey(
    Schema.Array(ExportFormat).check(Schema.isMinLength(1)).annotateKey({
      description:
        "The formats `mori.relation.export` writes for this table. Omitted when it writes none.",
    }),
  ),
}).annotate({
  identifier: "MoriRelationDescriptor",
  description:
    "The `mori.relation` metadata of an output's mimebundle: the table the output shows.",
});
export type Descriptor = typeof Descriptor.Type;

/** The metadata key of a table's descriptor in an output's mimebundle. */
export const metadataKey = "mori.relation";

/**
 * A table as a client addresses it: the descriptor of the output `id` shows, which
 * execution `execution_id` produced.
 */
export const Relation = Schema.Struct({
  id: ItemId,
  execution_id: ExecutionId,
  ...Descriptor.fields,
});
export type Relation = typeof Relation.Type;

/**
 * Output media that also describes the table it shows. A table that came without
 * media shows its shape as text, so every client draws something.
 */
export const attach = (
  media: { readonly mimetype: string; readonly data: string } | null,
  descriptor: Descriptor,
) =>
  Bundle.annotate(
    media ?? {
      mimetype: "text/plain",
      data: `${descriptor.columns.map((column) => column.name).join(", ")} (${descriptor.rows} ${descriptor.rows === 1 ? "row" : "rows"})`,
    },
    metadataKey,
    Schema.encodeSync(Descriptor)(descriptor),
  );

const decodeDescriptor = Schema.decodeUnknownOption(Descriptor);

/**
 * Splits output media into what it shows and the table it describes, which is
 * undefined for media that describes no table or a descriptor that doesn't decode.
 */
export function detach(
  media: { readonly mimetype: string; readonly data: string } | null,
) {
  const taken = Bundle.take(media, metadataKey);
  return {
    media: taken.media,
    descriptor:
      taken.value === undefined
        ? undefined
        : Option.getOrUndefined(decodeDescriptor(taken.value)),
  };
}

const Comparison = Schema.Struct({
  column: Ordinal("The column to compare."),
  op: Schema.Literals(["eq", "ne", "lt", "lte", "gt", "gte", "contains"]).annotateKey({
    description:
      "How to compare. `contains` tests the display text and ignores case, and the others use the column's order.",
  }),
  value: Text.annotateKey({ description: "The literal to compare with, as text." }),
}).annotate({
  identifier: "MoriRelationComparison",
  description: "Keeps rows whose cell compares to a literal. A null cell never does.",
});

const NullTest = Schema.Struct({
  column: Ordinal("The column to test."),
  op: Schema.Literals(["is_null", "not_null"]).annotateKey({
    description: "Whether to keep the null cells or the others.",
  }),
}).annotate({
  identifier: "MoriRelationNullTest",
  description: "Keeps rows by whether their cell is null.",
});

/** Compare a column to a literal, or test whether its value is null. */
export const Filter = Schema.Union([Comparison, NullTest]).annotate({
  identifier: "MoriRelationFilter",
  description: "A condition a row meets to be selected.",
});
export type Filter = typeof Filter.Type;

/** One key of an ordered, lexicographic sort. */
export const Sort = Schema.Struct({
  column: Ordinal("The column to order by."),
  direction: Schema.Literals(["asc", "desc"]).annotateKey({
    description: "Which end comes first. Nulls come last either way.",
  }),
}).annotate({
  identifier: "MoriRelationSort",
  description: "One key of an ordered, lexicographic sort.",
});
export type Sort = typeof Sort.Type;

const selection = {
  search: Schema.optionalKey(
    Text.annotateKey({
      description:
        "Keeps rows where some cell's display text contains the term, ignoring case.",
    }),
  ),
  filters: Schema.optionalKey(
    Schema.Array(Filter).check(Schema.isMaxLength(32)).annotateKey({
      description: "Conditions a row meets all of.",
    }),
  ),
};

const ordering = {
  columns: Schema.optionalKey(
    Schema.Array(Count).check(Schema.isMinLength(1)).annotateKey({
      description:
        "The ordinals of the columns to return, in order and without repeats. Omitted, every column.",
    }),
  ),
  sort: Schema.optionalKey(
    Schema.Array(Sort).check(Schema.isMaxLength(16)).annotateKey({
      description:
        "The sort keys, the first one first, each naming another column. Omitted, the table's own order.",
    }),
  ),
};

/** The columns, order and filters of an export of the complete selected result. */
export const ExportSelection = Schema.Struct({ ...ordering, ...selection }).annotate({
  identifier: "MoriRelationSelection",
  description: "The columns, order and rows to take from a table. Empty, all of it.",
});
export type ExportSelection = typeof ExportSelection.Type;

/** The media type of each export. */
export const exportMediaTypes = {
  parquet: "application/vnd.apache.parquet",
  sql: "application/sql",
} as const satisfies Record<ExportFormat, string>;

const encoding = Schema.optionalKey(
  Schema.Literal("json").annotateKey({
    description:
      "`json` when each non-null cell is one JSON value. Omitted, cells are display text.",
  }),
);

const PageQuery = Schema.Struct({
  kind: Schema.Literal("page").annotateKey({ description: "Reads rows." }),
  offset: Count.annotateKey({ description: "How many selected rows to skip." }),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotateKey({
    description: "The most rows to return.",
  }),
  encoding,
  ...ordering,
  ...selection,
}).annotate({
  identifier: "MoriRelationPageQuery",
  description: "Reads the selected rows from `offset`.",
});

const ProfileQuery = Schema.Struct({
  kind: Schema.Literal("profile").annotateKey({ description: "Summarizes a column." }),
  column: Ordinal("The column to summarize."),
  ...selection,
}).annotate({
  identifier: "MoriRelationProfileQuery",
  description: "Summarizes one column over the selected rows.",
});

/** Read up to 1000 rows within the page byte budget, or summarize one column over the same filtered rows. */
export const Query = Schema.Union([PageQuery, ProfileQuery]).annotate({
  identifier: "MoriRelationQuery",
  description: "What to read from a table, tagged on `kind`.",
});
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
  kind: Schema.Literal("page").annotateKey({ description: "Answers a page query." }),
  offset: Count.annotateKey({ description: "The query's `offset`." }),
  total: Count.annotateKey({
    description: "How many rows the selection has on all pages.",
  }),
  encoding,
  rows: Schema.Array(Schema.Array(Cell)).check(Schema.isMaxLength(1000)).annotateKey({
    description:
      "The rows, each with one cell for each returned column. A page may end before `limit` when its rows reach 4 MiB, and the next starts at `offset` plus the rows it holds.",
  }),
}).annotate({
  identifier: "MoriRelationPage",
  description: "Rows of a table.",
});
export type Page = typeof Page.Type;

const TopValue = Schema.Struct({
  value: Schema.String.annotateKey({ description: "The value as display text." }),
  count: Count.annotateKey({ description: "How many rows hold it." }),
}).annotate({
  identifier: "MoriRelationTopValue",
  description: "A value and how often it occurs.",
});

const Bin = Schema.Struct({
  low: Schema.String.annotateKey({ description: "The bin's lower bound." }),
  high: Schema.String.annotateKey({ description: "The bin's upper bound." }),
  count: Count.annotateKey({ description: "How many rows fall in the bin." }),
}).annotate({
  identifier: "MoriRelationBin",
  description: "A range of a numeric column and how many rows fall in it.",
});

/** Column statistics for the filtered relation, including optional ordered numeric bins. */
export const Profile = Schema.Struct({
  kind: Schema.Literal("profile").annotateKey({
    description: "Answers a profile query.",
  }),
  column: Ordinal("The column the profile summarizes."),
  total: Count.annotateKey({ description: "How many rows the selection has." }),
  distinct: Count.annotateKey({
    description: "How many different values the column has, nulls aside.",
  }),
  nulls: Count.annotateKey({ description: "How many of the rows are null here." }),
  min: Cell.annotateKey({
    description: "The least value as display text, or null without one.",
  }),
  max: Cell.annotateKey({
    description: "The greatest value as display text, or null without one.",
  }),
  top: Schema.Array(TopValue).check(Schema.isMaxLength(100)).annotateKey({
    description: "The most frequent values, the most frequent first.",
  }),
  bins: Schema.optionalKey(
    Schema.Array(Bin).check(Schema.isMaxLength(100)).annotateKey({
      description: "Ordered bins of a numeric column. Omitted for other columns.",
    }),
  ),
}).annotate({
  identifier: "MoriRelationProfile",
  description: "Statistics of one column over the selected rows.",
});
export type Profile = typeof Profile.Type;
/** The answer to a {@link Query}, tagged on the same `kind`. */
export const Result = Schema.Union([Page, Profile]).annotate({
  identifier: "MoriRelationResult",
  description: "The answer to a query, tagged on the same `kind`.",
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
  {
    revision: Revision.annotateKey({
      description: "The table the execution's output shows now.",
    }),
  },
  { description: "The table has another revision than the request names." },
) {}

/** The body of `mori.relation.query`: a query at one relation revision. */
export const QueryRequest = Schema.Struct({
  revision: Revision.annotateKey({
    description: "The `revision` of the table's descriptor.",
  }),
  query: Query.annotateKey({ description: "What to read, tagged on `kind`." }),
}).annotate({
  identifier: "MoriRelationQueryRequest",
  description: "A query of one immutable table.",
});

/** The body of `mori.relation.export`: a selection of one relation revision, and its format. */
export const ExportRequest = Schema.Struct({
  revision: Revision.annotateKey({
    description: "The `revision` of the table's descriptor.",
  }),
  format: ExportFormat.annotateKey({
    description: "A format the table's descriptor lists in `export`.",
  }),
  selection: ExportSelection.annotateKey({
    description: "The columns, order and rows to write.",
  }),
}).annotate({
  identifier: "MoriRelationExportRequest",
  description: "An export of one immutable table.",
});

const query = HttpApiEndpoint.post("query", "/executions/:execution_id/query", {
  params: P.execution,
  payload: QueryRequest,
  success: Result,
  error: [
    ...Problems.Common.members,
    Problems.UnsupportedOperationProblem,
    StaleRelationProblem,
  ],
})
  .annotate(OpenApi.Identifier, "mori.relation.query")
  .annotate(OpenApi.Summary, "Read or profile an execution's retained table")
  .annotate(
    OpenApi.Description,
    "Pass the revision from the table descriptor in the execution's output. A different current revision returns 412 with that revision. An execution with no retained table returns 404. Column references outside the descriptor return 400.",
  );

const exportRelation = HttpApiEndpoint.post(
  "export",
  "/executions/:execution_id/export",
  {
    params: P.execution,
    payload: ExportRequest,
    success: HttpApiSchema.StreamUint8Array({
      contentType: [exportMediaTypes.parquet, exportMediaTypes.sql],
    }),
    error: [
      ...Problems.Common.members,
      Problems.ConflictProblem,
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
    "Send the relation revision and the desired selection, for a table whose descriptor lists the format in `export`. A successful response streams the whole Parquet file or the text of the query, with its Content-Length. A query covers every row of the source, also past the end of a truncated table. A format the descriptor does not list returns 501, and a query that would not select these rows any more returns 409 with the reason.",
  );

export default defineHostExtension({
  name: "mori.relation",
  objects: [],
  groups: [notebookGroup("mori.relation", [query, exportRelation])],
});
