/**
 * The requests and replies exchanged with a cell worker. Both ends decode their
 * incoming messages because structured cloning carries no type information.
 *
 * @module
 */
import type { MessagePort } from "node:worker_threads";
import * as Results from "@mori/protocol/Results";
import * as Rows from "@mori/relations";
import { Schema } from "effect";

/** The memory a worker starts with and shares with its supervisor. */
export const WorkerData = Schema.Struct({
  /** The interrupt counter, then the last cancelled run. */
  signals: Schema.instanceOf(SharedArrayBuffer),
  /** The console text on its way to the host, as `@mori/core/Console` lays it out. */
  console: Schema.instanceOf(SharedArrayBuffer),
  /** What the worker before this one saved, or null for the first of a runtime. */
  saved: Schema.NullOr(Schema.Struct({ state: Schema.Unknown })),
});

export type WorkerData = typeof WorkerData.Type;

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
  source: Schema.String,
  /** The cell's name, or its id for an anonymous cell, or `scratch`, which errors name. */
  label: Schema.String,
  /** Names the worker supplies itself, which the source receives before its inputs. */
  provide: Schema.Array(Schema.String),
  /** Namespace names the execution reads, whose values the source receives in order. */
  inputs: Schema.Array(Schema.String),
  /** Names to bind to the values the execution leaves when it succeeds. */
  outputs: Schema.Array(Schema.String),
  /** Namespace names whose values to compare before and after, to report changes. */
  track: Schema.Array(Schema.String),
  /** What the source needs beside its text, such as a compiled program. */
  payload: Schema.optionalKey(Schema.Unknown),
  /**
   * Whether the execution is a trial, which the worker takes back unless a `keep`
   * follows its success. Only a worker that saves its namespace gets one.
   */
  trial: Schema.optionalKey(Schema.Literal(true)),
});

/**
 * Binds `name` to a fresh value decoded from JSON text, as an import cell or a live
 * value does.
 *
 * The runtime resolved the text from its spool or its live bindings, so the worker
 * never reads a value it was not handed.
 */
export const Load = Schema.Struct({
  kind: Schema.Literal("load"),
  executionId: Schema.String,
  run: Schema.Number,
  epoch: Schema.Number,
  name: Schema.String,
  text: Schema.String,
  /** Whether a whole number binds as a floating-point number. */
  float: Schema.Boolean,
});

/**
 * Serializes the value bound to `name` under the transfer contract, as an export cell
 * does.
 *
 * The text arrives as the result's `json`, a table as Arrow IPC in `arrow`, or the
 * execution fails with the refusal. The writer stops once the text passes `limit`
 * bytes.
 */
export const Export = Schema.Struct({
  kind: Schema.Literal("export"),
  executionId: Schema.String,
  run: Schema.Number,
  epoch: Schema.Number,
  name: Schema.String,
  limit: Schema.Number,
});

/**
 * Runs cells with other inputs until one gives a wanted result, and leaves nothing of
 * them.
 *
 * What the engine needs to know stands in `source`. The answer arrives as the result's
 * `json`.
 */
export const Solve = Schema.Struct({
  kind: Schema.Literal("solve"),
  executionId: Schema.String,
  run: Schema.Number,
  epoch: Schema.Number,
  source: Schema.String,
});

/**
 * Replaces the value of a live binding the namespace holds and advances its update, so
 * the cells that read it run with the value a client committed.
 */
const Assign = Schema.Struct({
  kind: Schema.Literal("assign"),
  name: Schema.String,
  text: Schema.String,
  float: Schema.Boolean,
});

/** Removes names from the namespace. */
const Forget = Schema.Struct({
  kind: Schema.Literal("forget"),
  names: Schema.Array(Schema.String),
});

/** Stops every execution started so far, including work they left running. */
const Interrupt = Schema.Struct({ kind: Schema.Literal("interrupt") });

/** Stops the executions of one run, including work they left running. */
const Cancel = Schema.Struct({ kind: Schema.Literal("cancel"), run: Schema.Number });

/** Makes what a trial did part of the namespace. */
const Keep = Schema.Struct({ kind: Schema.Literal("keep") });

/** Puts the namespace back to how it was before a trial that succeeded. */
const Undo = Schema.Struct({ kind: Schema.Literal("undo") });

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
export const Request = Schema.Union([
  Run,
  Load,
  Export,
  Solve,
  Assign,
  Forget,
  Interrupt,
  Cancel,
  Keep,
  Undo,
  Read,
]);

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
    /** What the output shows as data. */
    parts: Schema.optionalKey(Schema.Array(Results.Part)),
    variables: Schema.Array(Variable),
    /** The JSON an export serialized. */
    json: Schema.optionalKey(Schema.String),
    /** The Arrow IPC stream an export serialized a table to. */
    arrow: Schema.optionalKey(Schema.Array(Schema.Uint8Array)),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    name: Schema.NullOr(Schema.String),
    message: Schema.String,
    traceback: Schema.String,
    /** The cell's one-based line the error came from, when the worker knows. */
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
  /** The worker is ready to evaluate, and runs `version` of its language, if it says. */
  Schema.Struct({
    kind: Schema.Literal("ready"),
    version: Schema.optional(Schema.String),
  }),
  /**
   * Another worker can continue from `state`, which holds the namespace as it was before
   * the execution in progress. The worker sends it before it starts anything that can take
   * long and before it reports a cell that succeeded, unless nothing changed since the
   * last one. It changes what `state` refers to only through {@link save}, which holds
   * `lock`.
   *
   * After a trial, `state` holds what the trial left. It counts once the trial is kept,
   * and until then another worker continues from what was saved before the trial.
   */
  Schema.Struct({
    kind: Schema.Literal("saved"),
    state: Schema.Unknown,
    lock: Schema.instanceOf(SharedArrayBuffer),
    /** How many `assign` and `forget` requests this worker had received by then. */
    seen: Schema.Number,
    trial: Schema.optionalKey(Schema.Literal(true)),
  }),
  /** The shared console memory holds text the host has not read, or is full. */
  Schema.Struct({ kind: Schema.Literal("console") }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    executionId: Schema.String,
    result: Result,
    /** Tracked values whose contents the execution changed. */
    updated: Schema.Array(Variable),
  }),
]);

export type Reply = typeof Reply.Type;

/** Sends a reply to the supervisor and hands over the memory of a table it carries. */
export const send = (port: MessagePort | null, reply: Reply) =>
  port?.postMessage(
    reply,
    reply.kind === "done" && reply.result.status === "succeeded" && reply.result.rows
      ? Rows.buffers(reply.result.rows)
      : [],
  );

/** Who may touch what a worker saved: nobody does, the worker does, or its supervisor ended it. */
export const lock = { free: 0, writing: 1, ended: 2 } as const;

/**
 * Changes what the worker saved, unless its supervisor is ending it. The worker then
 * waits for its end, since the next one already reads what it saved.
 */
export function save(held: Int32Array, change: () => void): void {
  if (Atomics.compareExchange(held, 0, lock.free, lock.writing) === lock.ended) {
    Atomics.wait(held, 0, lock.ended);
  }
  change();
  Atomics.store(held, 0, lock.free);
}
