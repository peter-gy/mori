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
import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiError, HttpApiSchema } from "effect/http-api";
import * as Bundle from "../Bundle.js";
/** Names one immutable table an execution's output shows. */
export declare const Revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
export type Revision = typeof Revision.Type;
/** The engine's display name and native type for one column, addressed by its ordinal. */
export declare const Column: Schema.Struct<{
    readonly name: Schema.String;
    readonly type: Schema.String;
}>;
export type Column = typeof Column.Type;
/** What `mori.relation.export` writes a selection as. */
export declare const ExportFormat: Schema.Literals<readonly ["parquet", "sql"]>;
export type ExportFormat = typeof ExportFormat.Type;
/** What became of the relation whose rows a table holds, once its run ended. */
export declare const SinceRun: Schema.Literals<readonly ["changed", "may-have-changed"]>;
export type SinceRun = typeof SinceRun.Type;
/** The sentence a client shows beside the rows of a table with `since_run`. */
export declare const sinceRunText: (since: SinceRun) => string;
/**
 * The table retained by a backend at one immutable revision. `truncated` marks a
 * retained prefix of a larger result, and `rows` then counts the retained rows.
 *
 * `export` lists the formats `mori.relation.export` writes for this table. A table
 * without it can be read and queried but not exported, as when a composite notebook's
 * table lives in an engine that cannot write files.
 */
export declare const Descriptor: Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
    readonly columns: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly type: Schema.String;
    }>>;
    readonly rows: Schema.Int;
    readonly truncated: Schema.optionalKey<Schema.Literal<true>>;
    readonly since_run: Schema.optionalKey<Schema.Literals<readonly ["changed", "may-have-changed"]>>;
    readonly export: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["parquet", "sql"]>>>;
}>;
export type Descriptor = typeof Descriptor.Type;
/** The metadata key of a table's descriptor in an output's mimebundle. */
export declare const metadataKey = "mori.relation";
/**
 * A table as a client addresses it: the descriptor of the output `id` shows, which
 * execution `execution_id` produced.
 */
export declare const Relation: Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
    readonly columns: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly type: Schema.String;
    }>>;
    readonly rows: Schema.Int;
    readonly truncated: Schema.optionalKey<Schema.Literal<true>>;
    readonly since_run: Schema.optionalKey<Schema.Literals<readonly ["changed", "may-have-changed"]>>;
    readonly export: Schema.optionalKey<Schema.$Array<Schema.Literals<readonly ["parquet", "sql"]>>>;
    readonly id: Schema.brand<Schema.String, "ItemId">;
    readonly execution_id: Schema.brand<Schema.String, "ExecutionId">;
}>;
export type Relation = typeof Relation.Type;
/**
 * Output media that also describes the table it shows. A table that came without
 * media shows its shape as text, so every client draws something.
 */
export declare const attach: (media: {
    readonly mimetype: string;
    readonly data: string;
} | null, descriptor: Descriptor) => Bundle.Media;
/**
 * Splits output media into what it shows and the table it describes, which is
 * undefined for media that describes no table or a descriptor that doesn't decode.
 */
export declare function detach(media: {
    readonly mimetype: string;
    readonly data: string;
} | null): {
    media: Bundle.Media | null;
    descriptor: {
        readonly revision: string & import("effect/Brand").Brand<"MoriRelationRevision">;
        readonly columns: readonly {
            readonly name: string;
            readonly type: string;
        }[];
        readonly rows: number;
        readonly truncated?: true;
        readonly since_run?: "changed" | "may-have-changed";
        readonly export?: readonly ("parquet" | "sql")[];
    } | undefined;
};
/** Compare a column to a literal, or test whether its value is null. */
export declare const Filter: Schema.Union<readonly [Schema.Struct<{
    readonly column: Schema.Int;
    readonly op: Schema.Literals<readonly ["eq", "ne", "lt", "lte", "gt", "gte", "contains"]>;
    readonly value: Schema.String;
}>, Schema.Struct<{
    readonly column: Schema.Int;
    readonly op: Schema.Literals<readonly ["is_null", "not_null"]>;
}>]>;
export type Filter = typeof Filter.Type;
/** One key of an ordered, lexicographic sort. */
export declare const Sort: Schema.Struct<{
    readonly column: Schema.Int;
    readonly direction: Schema.Literals<readonly ["asc", "desc"]>;
}>;
export type Sort = typeof Sort.Type;
/** The columns, order and filters of an export of the complete selected result. */
export declare const ExportSelection: Schema.Struct<{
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
}>;
export type ExportSelection = typeof ExportSelection.Type;
/** The media type of each export. */
export declare const exportMediaTypes: {
    readonly parquet: "application/vnd.apache.parquet";
    readonly sql: "application/sql";
};
/** Read up to 1000 rows within the page byte budget, or summarize one column over the same filtered rows. */
export declare const Query: Schema.Union<readonly [Schema.Struct<{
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
export type Query = typeof Query.Type;
/** The most row data one page carries, counted by {@link pageBudget}. */
export declare const pageBytes: number;
/**
 * Admits a page's rows in order while they fit {@link pageBytes}, counting each row as
 * the UTF-8 length of its JSON array plus one separator. The first row always fits, so
 * a page that starts before the total makes progress.
 */
export declare function pageBudget(): (row: ReadonlyArray<string | null>) => boolean;
/**
 * Cells are display text by default. With JSON encoding, each non-null cell is a complete JSON value.
 *
 * A page holds at most `limit` rows and stops before the row that would pass
 * {@link pageBytes}. It holds at least one row when `offset` is below `total`. Read the
 * next rows at `offset + rows.length`.
 */
export declare const Page: Schema.Struct<{
    readonly kind: Schema.Literal<"page">;
    readonly offset: Schema.Int;
    readonly total: Schema.Int;
    readonly encoding: Schema.optionalKey<Schema.Literal<"json">>;
    readonly rows: Schema.$Array<Schema.$Array<Schema.NullOr<Schema.String>>>;
}>;
export type Page = typeof Page.Type;
/** Column statistics for the filtered relation, including optional ordered numeric bins. */
export declare const Profile: Schema.Struct<{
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
}>;
export type Profile = typeof Profile.Type;
/** The answer to a {@link Query}, tagged on the same `kind`. */
export declare const Result: Schema.Union<readonly [Schema.Struct<{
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
}>]>;
export type Result = typeof Result.Type;
/**
 * Whether a query or an export selection addresses only columns of a relation with
 * `columns` columns, and names each projected column and sort key once.
 */
export declare function admits(columns: number, query: Query | ExportSelection): boolean;
declare const StaleRelationProblem_base: HttpApiError.ProblemClass<StaleRelationProblem, "StaleRelationProblem", "urn:mori:problem:stale-relation", 412, {
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
}, {}>;
/** The execution's displayed table changed during the interaction. */
export declare class StaleRelationProblem extends StaleRelationProblem_base {
}
/** The body of `mori.relation.query`: a query at one relation revision. */
export declare const QueryRequest: Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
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
/** The body of `mori.relation.export`: a selection of one relation revision, and its format. */
export declare const ExportRequest: Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
    readonly format: Schema.Literals<readonly ["parquet", "sql"]>;
    readonly selection: Schema.Struct<{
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
    }>;
}>;
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.relation", HttpApiEndpoint.HttpApiEndpoint<"query", "POST", "/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/query", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly executionId: "execution_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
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
    }>]>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof StaleRelationProblem>, never, never> | HttpApiEndpoint.HttpApiEndpoint<"export", "POST", "/extensions/mori.relation/notebooks/:notebook_id/executions/:execution_id/export", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly executionId: Schema.brand<Schema.String, "ExecutionId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly executionId: "execution_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriRelationRevision">;
        readonly format: Schema.Literals<readonly ["parquet", "sql"]>;
        readonly selection: Schema.Struct<{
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
        }>;
    }>>, never, HttpApiSchema.StreamUint8Array, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof StaleRelationProblem | typeof Problems.ConflictProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.relation";
};
export default _default;
