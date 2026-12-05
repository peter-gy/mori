/** Engine status, linked-source provenance, and the engine segments of composite runs.
 *
 * The lifetime and reset behavior of each object are specified in
 * [spec.md](../../extensions/composite/spec.md).
 *
 * @module
 */
import {
  CellId,
  Etag,
  ExecutionId,
  NotebookId,
  Revision,
  RunId,
  Timestamp,
} from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { defineHostExtension } from "../defineHostExtension.ts";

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

/**
 * A source binding a linked value derives from: a variable and the cell that bound it.
 *
 * `host`, `notebook_id`, `cell_id`, and `name` identify the binding. `locator` names its
 * notebook for people and may change while the identity stays.
 */
export const Ancestor = Schema.Struct({
  /** The instance of the composite host serving the cell, or null for another host. */
  host: Schema.NullOr(Schema.String),
  notebook_id: NotebookId,
  cell_id: CellId,
  /** The variable the cell bound. A link cell binds each of its names separately. */
  name: Schema.String,
  /** The absolute path the link resolved when it attached to the cell's notebook. */
  locator: Schema.String,
}).annotate({ identifier: "MoriAncestor" });

const Sample = Schema.Struct({
  local_revision: Revision,
  source_revision: Revision,
  digest: Schema.String,
  capture: Schema.Literals(["sample", "snapshot"]),
  captured_at: Timestamp,
  /**
   * The source bindings the sampled revision derives from: the revision itself, the
   * revisions its execution read, theirs in turn, and the ancestry of every linked
   * revision among them.
   */
  ancestry: Schema.Array(Ancestor),
  /** How many links the sample crossed, one for a terminal source. */
  depth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});

const Link = Schema.Struct({
  locator: Schema.String,
  /** The name of the grant the link reads its source under, once resolved. */
  grant: Schema.NullOr(Schema.String),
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
       * Whether the held sample is current in its source and its source's live runtime
       * holds it. A sample is outdated when its source result is outdated or not live,
       * and a composite source's value is outdated when a linked revision it derives
       * from is outdated in its own source.
       */
      freshness: Schema.Literals(["current", "outdated", "unbound", "unknown"]),
      /** The held sample last, after the older samples retained executions still read. */
      samples: Schema.Array(Sample),
    }),
  ),
});

/** The link cells of one revision of a composite document, and the samples they hold. */
export const Links = Schema.Struct({
  notebook_id: NotebookId,
  document_etag: Etag,
  /**
   * The composite host's instance, which names its cells in ancestry. The host mints a
   * new one each time it starts, as it mints new notebook ids.
   */
  host: Schema.String,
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

export default defineHostExtension({
  name: "mori.composite",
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
