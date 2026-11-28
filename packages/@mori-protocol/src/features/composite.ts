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

/** The engines one revision of a composite document uses. */
export const Composite = Schema.Struct({
  notebook_id: NotebookId,
  document_etag: Etag,
  engines: Schema.Record(Schema.String, Engine),
}).annotate({ identifier: "MoriComposite" });

const Sample = Schema.Struct({
  local_revision: Revision,
  source_revision: Revision,
  digest: Schema.String,
  capture: Schema.Literals(["sample", "snapshot"]),
  captured_at: Timestamp,
});

/** A cell a linked value derives from, named by its notebook's absolute path. */
export const Ancestor = Schema.Struct({
  path: Schema.String,
  cell: Schema.String,
}).annotate({ identifier: "MoriAncestor" });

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
    "cyclic",
  ]),
  /** Why the link is not resolved, or null when it is. */
  message: Schema.NullOr(Schema.String),
  names: Schema.Record(
    Schema.String,
    Schema.Struct({
      source: Schema.String,
      state: Schema.Literals(["held", "pending", "unbound", "disconnected", "ended"]),
      /**
       * Whether the sampled value is current in its source. A composite source's value
       * is outdated when a linked value it derives from is outdated in its own source.
       */
      freshness: Schema.Literals(["current", "outdated", "unbound", "unknown"]),
      /** The source cells the held sample derives from, across every composite hop. */
      ancestry: Schema.Array(Ancestor),
      /** How many links the held sample crossed, one for a terminal source. */
      depth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      samples: Schema.Array(Sample),
    }),
  ),
});

/** The link cells of one revision of a composite document, and the samples they hold. */
export const Links = Schema.Struct({
  notebook_id: NotebookId,
  document_etag: Etag,
  links: Schema.Record(Schema.String, Link),
}).annotate({ identifier: "MoriLinks" });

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
      kind: "mori.links",
      schema: Links,
      streams: ["notebook"],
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
