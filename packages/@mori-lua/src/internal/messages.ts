/**
 * The messages between a Lua runtime and its worker thread.
 *
 * Both sides decode what they receive, since structured clone carries no types.
 *
 * @module
 */
import * as Rows from "@mori/relations";
import { Schema } from "effect";

/** Protocol media, as the worker renders it. */
export const Media = Schema.Struct({ mimetype: Schema.String, data: Schema.String });

/** Evaluates one compiled cell or scratch execution. */
export const Run = Schema.Struct({
  kind: Schema.Literal("run"),
  executionId: Schema.String,
  /** The run the execution belongs to, which a cancellation names. */
  run: Schema.Number,
  /** The interrupt count when the execution was sent, which later interrupts exceed. */
  epoch: Schema.Number,
  /** Lua source that returns the table of the names it binds, then its output values. */
  source: Schema.String,
  /** The cell's label, which error frames name. */
  label: Schema.String,
  /** Namespace names the execution reads. */
  inputs: Schema.Array(Schema.String),
  /** Names to bind from the returned table when the execution succeeds. */
  outputs: Schema.Array(Schema.String),
  /** Namespace names whose values to compare before and after, to report changes. */
  track: Schema.Array(Schema.String),
});

/**
 * Binds `name` to a fresh value decoded from JSON text, as an import cell or a live
 * value does.
 */
export const Load = Schema.Struct({
  kind: Schema.Literal("load"),
  executionId: Schema.String,
  run: Schema.Number,
  epoch: Schema.Number,
  name: Schema.String,
  text: Schema.String,
  /** Whether a whole number binds as a Lua float, as a fractional live value does. */
  float: Schema.optional(Schema.Boolean),
});

/**
 * Serializes the value bound to `name` under the JSON contract, as an export cell does.
 *
 * The text arrives as the result's `json`, a list of records as Arrow IPC in `arrow`,
 * or the execution fails with the refusal.
 */
export const Export = Schema.Struct({
  kind: Schema.Literal("export"),
  executionId: Schema.String,
  run: Schema.Number,
  epoch: Schema.Number,
  name: Schema.String,
  limit: Schema.Number,
});

/** Replaces the value of a live binding and advances its update. */
const Assign = Schema.Struct({
  kind: Schema.Literal("assign"),
  name: Schema.String,
  text: Schema.String,
  float: Schema.optional(Schema.Boolean),
});

/** Removes names from the namespace. */
const Forget = Schema.Struct({
  kind: Schema.Literal("forget"),
  names: Schema.Array(Schema.String),
});

/** Stops the executions of one run, including ones the worker has not started. */
const Cancel = Schema.Struct({ kind: Schema.Literal("cancel"), run: Schema.Number });

/** Samples the value of `name` while it holds the requested revision. */
const Read = Schema.Struct({
  kind: Schema.Literal("read"),
  accept: Schema.optional(Schema.String),
  id: Schema.Number,
  name: Schema.String,
  executionId: Schema.String,
  update: Schema.Int,
});

/** A message the worker receives. */
export const Request = Schema.Union([Run, Load, Export, Assign, Forget, Cancel, Read]);

export type Request = typeof Request.Type;

/** A namespace value as the runtime publishes it. */
export const Variable = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  preview: Schema.String,
});

/** An execution's result. */
export const Result = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("succeeded"),
    output: Schema.NullOr(Media),
    rows: Schema.optionalKey(Rows.Snapshot),
    variables: Schema.Array(Variable),
    /** The JSON an export serialized. */
    json: Schema.optionalKey(Schema.String),
    arrow: Schema.optionalKey(Schema.Array(Schema.Uint8Array)),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    name: Schema.NullOr(Schema.String),
    message: Schema.String,
    traceback: Schema.String,
    /** The cell's one-based line the error came from, when a frame names it. */
    line: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({ status: Schema.Literal("cancelled") }),
]);

export type Result = typeof Result.Type;

/** A value sample the worker sends for a read. */
export const Sample = Schema.Struct({
  kind: Schema.Literal("sample"),
  id: Schema.Number,
  result: Schema.Union([
    Schema.Struct({
      encoding: Schema.Literals(["arrow", "json"]),
      chunks: Schema.Array(Schema.Uint8Array),
      capturedAt: Schema.String,
    }),
    Schema.Struct({ encoding: Schema.Literals(["arrow", "json"]) }),
    Schema.Struct({ error: Schema.String }),
    Schema.Null,
  ]),
});

/** A message the worker sends. */
export const Reply = Schema.Union([
  Sample,
  Schema.Struct({ kind: Schema.Literal("ready"), version: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("console"),
    executionId: Schema.String,
    stream: Schema.Literals(["stdout", "stderr"]),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    executionId: Schema.String,
    result: Result,
    /** Tracked values whose contents the execution changed. */
    updated: Schema.Array(Variable),
  }),
]);

export type Reply = typeof Reply.Type;
