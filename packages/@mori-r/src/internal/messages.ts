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

/** Wire reply sent by `prelude.R` over its control channel. */
export const WireEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ready"),
    version: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("started"),
    id: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("console"),
    executionId: Schema.String,
    stream: Schema.Literals(["stdout", "stderr"]),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    id: Schema.Number,
    status: Schema.Literals(["succeeded", "failed", "cancelled"]),
    output: Schema.optionalKey(Schema.NullOr(Media)),
    svg: Schema.optionalKey(Schema.NullOr(Schema.String)),
    alt: Schema.optionalKey(Schema.NullOr(Schema.String)),
    table: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          columns: Schema.Array(Schema.String),
          rows: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
        }),
      ),
    ),
    variables: Schema.optionalKey(Schema.Array(Variable)),
    updated: Schema.optionalKey(Schema.Array(Variable)),
    json: Schema.optionalKey(Schema.NullOr(Schema.String)),
    isDataFrame: Schema.optionalKey(Schema.Boolean),
    name: Schema.optionalKey(Schema.NullOr(Schema.String)),
    message: Schema.optionalKey(Schema.String),
    traceback: Schema.optionalKey(Schema.String),
    line: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  }),
]);

export type WireEvent = typeof WireEvent.Type;
