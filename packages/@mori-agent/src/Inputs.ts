/**
 * The contract's larger shapes as a tool lists them.
 *
 * An agent reads every tool's input before its first call, so these say in a line what
 * the contract spells out for each nested part. Each one decodes to the contract's own
 * schema, which decides what is valid and names what is not.
 *
 * @module
 */
import * as Edit from "@mori/clients/Edit";
import * as Canvas from "@mori/protocol/Canvas";
import * as Relations from "@mori/protocol/Relations";
import { Schema, SchemaTransformation } from "effect";

const optional = Schema.optionalKey;
const text = (description: string) => Schema.String.annotate({ description });

const Filter = Schema.Struct({
  column: Schema.Finite,
  op: Schema.Literals([
    "eq",
    "ne",
    "lt",
    "lte",
    "gt",
    "gte",
    "contains",
    "is_null",
    "not_null",
  ]),
  value: optional(Schema.String),
}).annotate({ identifier: "filter" });

const rows = {
  search: optional(Schema.String),
  filters: optional(Schema.Array(Filter)),
};
const columns = {
  columns: optional(Schema.Array(Schema.Finite)),
  sort: optional(
    Schema.Array(
      Schema.Struct({
        column: Schema.Finite,
        direction: Schema.Literals(["asc", "desc"]),
      }).annotate({ identifier: "sort" }),
    ),
  ),
};

/** Which columns and rows of a table to take. */
export const Selection = Schema.Struct({ ...columns, ...rows })
  .annotate({
    identifier: "selection",
    description: "Columns are zero-based ordinals. Empty takes everything.",
  })
  .pipe(
    Schema.decodeTo(
      Relations.ExportSelection,
      SchemaTransformation.passthroughSupertype(),
    ),
  );

/** A page of a table's rows, or a summary of one column. */
export const Query = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    offset: Schema.Finite,
    limit: Schema.Finite,
    ...columns,
    ...rows,
  }).annotate({ identifier: "page", description: "At most 1000 rows." }),
  Schema.Struct({
    kind: Schema.Literal("profile"),
    column: Schema.Finite,
    ...rows,
  }).annotate({ identifier: "profile", description: "Summarizes one column." }),
])
  .annotate({
    description: "Defaults to the first 50 rows. Columns are zero-based ordinals.",
  })
  .pipe(Schema.decodeTo(Relations.Query, SchemaTransformation.passthroughSupertype()));

/** A change to the canvas. */
export const Patch = Schema.Struct({
  arrangement: optional(
    Schema.Literals(["down", "across", "engines", "document", "free"]),
  ),
  positions: optional(
    Schema.Record(Schema.String, Schema.Json).annotate({
      description:
        "By cell name or `frame:<id>`: {x, y}, {right_of: node}, {below: node}, or null to forget. `cells` is the node around every cell.",
    }),
  ),
  frames: optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        layout: Schema.Json.annotate({
          description:
            "A cell name, {cell, width?}, or {row: layouts}, {column: layouts}, or {grid: layouts, columns?}.",
        }),
      }).annotate({ identifier: "frame" }),
    ).annotate({ description: "Adds a frame, or replaces the one with its id." }),
  ),
  remove_frames: optional(Schema.Array(Schema.String)),
})
  .annotate({ identifier: "patch", description: "Applies to whatever is there now." })
  .pipe(
    Schema.decodeTo(Canvas.Patch, SchemaTransformation.passthrough({ strict: false })),
  );

const config = optional(
  Schema.Record(Schema.String, Schema.Json).annotate({
    description: "column, disabled, hide_code, expand_output",
  }),
);
const cell = {
  code: optional(Schema.String),
  name: optional(Schema.String),
  config,
};

/**
 * One change to the cells. The etags it depends on come from what the agent read, so
 * there is no way to skip the check.
 */
export const Change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create_cell"),
    cell: Schema.Struct({ id: optional(Schema.String), ...cell, code: Schema.String }),
    after: optional(text("A cell's id. Defaults to the last cell.")),
    before: optional(Schema.String),
  }).annotate({ identifier: "create_cell" }),
  Schema.Struct({
    kind: Schema.Literal("replace_cell"),
    cell: Schema.Struct({ id: Schema.String, ...cell }),
  }).annotate({
    identifier: "replace_cell",
    description: "Keeps what it leaves out.",
  }),
  Schema.Struct({
    kind: Schema.Literal("set_parameter"),
    cell: text("The id of the cell that declares it."),
    name: text("From the cell's `parameters`."),
    value: Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]),
  }).annotate({ identifier: "set_parameter" }),
  Schema.Struct({
    kind: Schema.Literal("delete_cell"),
    id: Schema.String,
  }).annotate({ identifier: "delete_cell" }),
  Schema.Struct({
    kind: Schema.Literal("set_order"),
    order: Schema.Array(Schema.String).annotate({
      description: "Every cell's id once.",
    }),
  }).annotate({ identifier: "set_order" }),
]).pipe(Schema.decodeTo(Edit.Change, SchemaTransformation.passthroughSupertype()));
