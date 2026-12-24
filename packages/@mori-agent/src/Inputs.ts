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
import { Option, Schema, SchemaTransformation } from "effect";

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
  }).annotate({ description: "At most 1000 rows." }),
  Schema.Struct({
    kind: Schema.Literal("profile"),
    column: Schema.Finite,
    ...rows,
  }).annotate({ description: "Summarizes one column." }),
])
  .annotate({
    identifier: "query",
    description: "Defaults to the first 50 rows. Columns are zero-based ordinals.",
  })
  .pipe(Schema.decodeTo(Relations.Query, SchemaTransformation.passthroughSupertype()));

const closed = { onExcessProperty: "error" } as const;
const decodeLayout = Schema.decodeUnknownOption(Canvas.Layout, closed);
const decodePlace = Schema.decodeUnknownOption(Canvas.Place, closed);
const Nested = Schema.Union([
  Schema.Struct({ row: Schema.Array(Schema.Json) }),
  Schema.Struct({ column: Schema.Array(Schema.Json) }),
  Schema.Struct({ grid: Schema.Array(Schema.Json) }),
]);
const isNested = Schema.is(Nested);

/** The innermost part of `layout` that is no layout, or undefined when all of it is. */
const wrongPart = (layout: Schema.Json): Schema.Json | undefined => {
  if (Option.isSome(decodeLayout(layout))) {
    return undefined;
  }
  const inner = isNested(layout)
    ? Object.values(layout)
        .flat()
        .map(wrongPart)
        .find((part) => part !== undefined)
    : undefined;
  return inner ?? layout;
};

const shown = (value: Schema.Json) => JSON.stringify(value).slice(0, 80);

const layouts =
  "a cell name, {cell, width?}, {row: layouts}, {column: layouts}, or {grid: layouts, columns?}";
const places = "{x, y}, {right_of: node}, {below: node}, or null to forget";

/**
 * A frame's layout. The contract's union would answer one wrong key with a line for each
 * of its members, so this names the part that is wrong.
 */
const Layout = Schema.Json.annotate({
  description: `A${layouts.slice(1)}.`,
}).check(
  Schema.makeFilter((value) => {
    const wrong = wrongPart(value);
    return wrong === undefined || `${shown(wrong)} is no layout. One is ${layouts}`;
  }),
);

/** A node's place, checked like {@link Layout}. */
const Place = Schema.Json.check(
  Schema.makeFilter(
    (value) =>
      value === null ||
      Option.isSome(decodePlace(value)) ||
      `${shown(value)} is no place. One is ${places}`,
  ),
);

/** A change to the canvas. */
export const Patch = Schema.Struct({
  arrangement: optional(
    Schema.Literals(["down", "across", "engines", "document", "free"]),
  ),
  positions: optional(
    Schema.Record(Schema.String, Place).annotate({
      description: `By cell name or \`frame:<id>\`: ${places}. \`cells\` is the node around every cell.`,
    }),
  ),
  frames: optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.String,
        layout: Layout,
      }),
    ).annotate({ description: "Adds a frame, or replaces the one with its id." }),
  ),
  remove_frames: optional(Schema.Array(Schema.String)),
})
  .annotate({
    identifier: "patch",
    description: "Refused where it would change what you have not seen.",
  })
  .pipe(
    Schema.decodeTo(Canvas.Patch, SchemaTransformation.passthrough({ strict: false })),
  );

const config = Schema.Record(Schema.String, Schema.Json);

/**
 * The revision a change replaces, as an `undo` names it. Without one it is the revision
 * the agent read. `*`, which would skip the check, is no revision.
 */
const base = optional(
  Schema.String.check(Schema.makeFilter((etag) => etag !== "*" || "`*` is no etag")),
);

/**
 * One change to the cells. The etags it depends on come from what the agent read or from
 * an `undo`, so there is no way to skip the check.
 */
export const Change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create_cell"),
    cell: Schema.Struct({
      id: optional(Schema.String),
      code: Schema.String,
      name: optional(Schema.String),
      config: optional(
        config.annotate({ description: "column, disabled, hide_code, expand_output" }),
      ),
    }),
    after: optional(text("A cell's id. Defaults to the last cell.")),
    before: optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("replace_cell"),
    cell: Schema.Struct({
      id: Schema.String,
      code: optional(Schema.String),
      name: optional(Schema.String),
      config: optional(config),
    }),
    base_etag: base,
  }).annotate({
    description: "Keeps what it leaves out.",
  }),
  Schema.Struct({
    kind: Schema.Literal("set_parameter"),
    cell: text("The id of the cell that declares it."),
    name: text("From the cell's `parameters`."),
    value: Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]),
    base_etag: base,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_cell"),
    id: Schema.String,
    base_etag: base,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_order"),
    order: Schema.Array(Schema.String).annotate({
      description: "Every cell's id once.",
    }),
    base_etag: base,
  }),
]).pipe(Schema.decodeTo(Edit.Change, SchemaTransformation.passthroughSupertype()));
