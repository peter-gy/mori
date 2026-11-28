/** Engine status, linked-source provenance, and the engine segments of composite runs.
 * @module
 */
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import {
  Etag,
  ExecutionId,
  NotebookId,
  Revision,
  RunId,
  Timestamp,
} from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";

const Engine = Schema.Struct({
  status: Schema.Literals(["idle", "starting", "ready", "unavailable", "ended"]),
  version: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
});

const Sample = Schema.Struct({
  local_revision: Revision,
  source_revision: Revision,
  digest: Schema.String,
  capture: Schema.Literals(["sample", "snapshot"]),
  captured_at: Timestamp,
});

const Link = Schema.Struct({
  locator: Schema.String,
  host: Schema.NullOr(Schema.String),
  notebook: Schema.NullOr(
    Schema.Struct({ id: NotebookId, name: Schema.String, path: Schema.String }),
  ),
  status: Schema.Literals([
    "resolving",
    "resolved",
    "unresolved",
    "ambiguous",
    "replaced",
    "disconnected",
  ]),
  names: Schema.Record(
    Schema.String,
    Schema.Struct({
      source: Schema.String,
      state: Schema.Literals(["held", "pending", "unbound", "disconnected", "ended"]),
      freshness: Schema.Literals(["current", "outdated", "unbound", "unknown"]),
      samples: Schema.Array(Sample),
    }),
  ),
});

/** The engines and links used by one revision of a composite document. */
export const Composite = Schema.Struct({
  notebook_id: NotebookId,
  document_etag: Etag,
  engines: Schema.Record(Schema.String, Engine),
  links: Schema.Record(Schema.String, Link),
}).annotate({ identifier: "MoriComposite" });

/** A value a segment's engine read from another engine or a link. */
export const Transfer = Schema.Struct({
  /** The composite name the value is bound to. */
  name: Schema.String,
  /** The composite revision the transferred bytes hold. */
  revision: Revision,
  digest: Schema.String,
  encoding: Schema.Literals(["json", "arrow"]),
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** How long the producer's export or the link's read took, or null when unknown. */
  capture_ms: Schema.NullOr(Schema.Number),
  /** How long the segment's bridge took to load the value, or null until it ran. */
  materialize_ms: Schema.NullOr(Schema.Number),
}).annotate({ identifier: "MoriTransfer" });

/**
 * One stretch of a composite run's plan that a single engine evaluated.
 *
 * Engine segments run as one child run on a private engine notebook. Link cells and
 * Markdown cells form segments the composite evaluates itself, with no child run.
 */
export const Segment = Schema.Struct({
  id: Schema.String,
  run_id: RunId,
  /** `sql`, `js`, `python`, `link`, or `md`. */
  engine: Schema.String,
  /** The child run that evaluated the segment, or null when none was admitted. */
  child_run_id: Schema.NullOr(Schema.String),
  /** The public executions the segment evaluated, in plan order. */
  execution_ids: Schema.Array(ExecutionId),
  state: Schema.Literals(["queued", "running", "completed"]),
  started_at: Schema.NullOr(Timestamp),
  completed_at: Schema.NullOr(Timestamp),
  inputs: Schema.Array(Transfer),
}).annotate({ identifier: "MoriSegment" });

export default defineFeature({
  objects: [
    {
      kind: "mori.composite",
      schema: Composite,
      streams: ["catalog", "notebook"],
      removable: false,
    },
    {
      kind: "mori.segment",
      schema: Segment,
      streams: ["notebook"],
      removable: true,
    },
  ],
});
