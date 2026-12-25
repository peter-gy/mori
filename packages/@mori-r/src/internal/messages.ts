/**
 * The messages exchanged between the TypeScript R engine and its R worker process.
 *
 * @module
 */
import type * as Rows from "@mori/relations";
import { Schema } from "effect";

/** Protocol media, as the worker renders it. */
const Media = Schema.Struct({ mimetype: Schema.String, data: Schema.String });

/** A namespace value as the runtime publishes it. */
export const Variable = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  preview: Schema.String,
});

export type Variable = typeof Variable.Type;

/**
 * A data frame the worker wrote to the file at `path`, column after column, which the
 * engine reads and deletes. It holds only the first rows of a table too large to keep.
 */
const Frame = Schema.Struct({
  rows: Schema.Number,
  path: Schema.String,
  columns: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      /** Little-endian doubles or 32-bit integers, or one JSON array. */
      kind: Schema.Literals(["double", "integer", "json"]),
      bytes: Schema.Number,
      /** Whether text in the column spells a number that is not finite. */
      numeric: Schema.Boolean,
    }),
  ),
});

export type Frame = typeof Frame.Type;

/** A cell or scratch execution result returned to the runtime. */
export type Result =
  | {
      readonly status: "succeeded";
      readonly output: { readonly mimetype: string; readonly data: string } | null;
      readonly rows?: Rows.Snapshot | undefined;
      readonly variables: ReadonlyArray<Variable>;
      readonly json?: string | undefined;
      readonly arrow?: ReadonlyArray<Uint8Array> | undefined;
    }
  | {
      readonly status: "failed";
      readonly name: string | null;
      readonly message: string;
      readonly traceback: string;
      readonly line: number | null;
    }
  | {
      readonly status: "cancelled";
    };

/** A request `prelude.R` reads, one JSON line each. Only those with an `id` are answered. */
export const Command = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("run"),
    id: Schema.Number,
    source: Schema.String,
    inputs: Schema.Array(Schema.String),
    outputs: Schema.Array(Schema.String),
    track: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("load"),
    id: Schema.Number,
    name: Schema.String,
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literals(["export", "read"]),
    id: Schema.Number,
    name: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("assign"),
    name: Schema.String,
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("forget"),
    names: Schema.Array(Schema.String),
  }),
  /** Uses up an interrupt that came after an answer, which `synced` reports. */
  Schema.Struct({ kind: Schema.Literal("sync") }),
]);

export type Command = typeof Command.Type;

/** What every answer to a request carries. */
const answer = { kind: Schema.Literal("done"), id: Schema.Number };

/**
 * An event `prelude.R` sends over its control channel, one JSON line each. What cells
 * print arrives over the process's stdout and stderr instead.
 */
export const WireEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ready"),
    version: Schema.String,
  }),
  /** The running execution was interrupted and unwinds. */
  Schema.Struct({ kind: Schema.Literal("interrupted") }),
  Schema.Struct({ kind: Schema.Literal("synced") }),
  Schema.Struct({
    ...answer,
    status: Schema.Literal("succeeded"),
    output: Schema.optionalKey(Schema.NullOr(Media)),
    svg: Schema.optionalKey(Schema.NullOr(Schema.String)),
    alt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    table: Schema.optionalKey(Schema.NullOr(Frame)),
    variables: Schema.optionalKey(Schema.Array(Variable)),
    updated: Schema.optionalKey(Schema.Array(Variable)),
    json: Schema.optionalKey(Schema.NullOr(Schema.String)),
    isDataFrame: Schema.optionalKey(Schema.Boolean),
    /** The columns of a data frame's `json` that spell numbers which are not finite. */
    numeric: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  }),
  Schema.Struct({
    ...answer,
    status: Schema.Literal("failed"),
    name: Schema.NullOr(Schema.String),
    message: Schema.String,
    traceback: Schema.String,
    /** The line of the cell's running statement, or null outside one. */
    line: Schema.NullOr(Schema.Number),
    updated: Schema.optionalKey(Schema.Array(Variable)),
  }),
  Schema.Struct({
    ...answer,
    status: Schema.Literal("cancelled"),
    updated: Schema.optionalKey(Schema.Array(Variable)),
  }),
]);

export type WireEvent = typeof WireEvent.Type;
