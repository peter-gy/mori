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
  RunOutcome,
  Timestamp,
} from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { defineHostExtension } from "../defineHostExtension.ts";

const Engine = Schema.Struct({
  status: Schema.Literals([
    "idle",
    "starting",
    "ready",
    "unavailable",
    "ended",
  ]).annotateKey({
    description:
      "Where the engine is: `idle` before a runtime needed it, `unavailable` when it could not start, and `ended` once the runtime that used it stopped or failed.",
  }),
  version: Schema.NullOr(Schema.String).annotateKey({
    description: "The engine's version while it runs, or null when it reports none.",
  }),
  message: Schema.NullOr(Schema.String).annotateKey({
    description: "Why the engine is unavailable, or null when it is not.",
  }),
}).annotate({
  description: "The status of one engine a composite document uses.",
  identifier: "MoriCompositeEngine",
});

/** The engines one revision of a composite document uses. */
export const Composite = Schema.Struct({
  id: NotebookId.annotateKey({
    description: "The id of the notebook whose engines the record lists.",
  }),
  document_etag: Etag.annotateKey({
    description:
      "The document revision whose engine markers the entries describe. Equal to the document's `etag` while the record is current.",
  }),
  engines: Schema.Record(Schema.String, Engine).annotateKey({
    description:
      "The status of each engine the document's cells name, by marker kind, such as `sql`.",
  }),
}).annotate({
  description: "The engines one revision of a composite document uses.",
  identifier: "MoriComposite",
});

/** A source binding a linked value derives from: a variable and the cell that bound it. */
export const Ancestor = Schema.Struct({
  host_id: Schema.NullOr(Schema.String).annotateKey({
    description:
      "The instance of the composite host serving the cell, as its `mori.links` names it, or null for a host that publishes none.",
  }),
  notebook_id: NotebookId.annotateKey({
    description: "The notebook that holds the cell.",
  }),
  cell_id: CellId.annotateKey({ description: "The cell that bound the variable." }),
  name: Schema.String.annotateKey({
    description:
      "The variable the cell bound. A link cell binds each of its names separately.",
  }),
  locator: Schema.String.annotateKey({
    description:
      "The absolute path the link resolved when it attached to the cell's notebook, to show people. It can change while the identity stays.",
  }),
}).annotate({
  description:
    "A source binding a linked value derives from. `host_id`, `notebook_id`, `cell_id`, and `name` identify it.",
  identifier: "MoriAncestor",
});

const Sample = Schema.Struct({
  local_revision: Revision.annotateKey({
    description: "The revision of the local name that holds the sampled bytes.",
  }),
  source_revision: Revision.annotateKey({
    description: "The revision of the source's variable the sample was read at.",
  }),
  digest: Schema.String.annotateKey({
    description: "The SHA-256 digest of the sampled bytes, in hex.",
  }),
  capture: Schema.Literals(["sample", "snapshot"]).annotateKey({
    description:
      "How the source took the bytes: `snapshot` when it held them from the run that bound the value, and `sample` when it read the live value.",
  }),
  captured_at: Timestamp.annotateKey({
    description: "When the source took the bytes.",
  }),
  ancestry: Schema.Array(Ancestor).annotateKey({
    description:
      "The source bindings the sampled revision derives from: the revision itself, the revisions its execution read, theirs in turn, and the ancestry of every linked revision among them.",
  }),
  depth: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotateKey({
    description: "How many links the sample crossed, one for a terminal source.",
  }),
}).annotate({
  description: "A source value a link read, and where the value comes from.",
  identifier: "MoriLinkSample",
});

const LinkedName = Schema.Struct({
  source: Schema.String.annotateKey({
    description: "The variable of the source the local name reads.",
  }),
  state: Schema.Literals([
    "held",
    "pending",
    "unbound",
    "disconnected",
    "ended",
  ]).annotateKey({
    description:
      "Whether the link holds a sample of the source's current value: `pending` while the source evaluates it again, `unbound` when the source binds no such name, `ended` when the source's runtime ended, and `disconnected` when the link follows no source.",
  }),
  freshness: Schema.Literals(["current", "outdated", "unbound", "unknown"]).annotateKey(
    {
      description:
        "Whether the held sample is current in its source and its source's live runtime holds it. It is `outdated` when its source result is outdated or not live, or derives from a linked revision that is outdated in its own source.",
    },
  ),
  samples: Schema.Array(Sample).annotateKey({
    description:
      "The samples of this name, the newest last. Older ones stay while a retained execution read their local revision, or while the name still holds it.",
  }),
}).annotate({
  description: "One name a link cell binds, and the samples it holds of it.",
  identifier: "MoriLinkedName",
});

const LinkedNotebook = Schema.Struct({
  id: NotebookId.annotateKey({
    description: "The source notebook's id on its host.",
  }),
  name: Schema.String.annotateKey({ description: "The source notebook's name." }),
  path: Schema.String.annotateKey({
    description: "The source notebook's path in its project.",
  }),
}).annotate({
  description: "The notebook a link resolved its locator to.",
  identifier: "MoriLinkedNotebook",
});

const Link = Schema.Struct({
  locator: Schema.String.annotateKey({
    description: "The source the link cell names, as its first line spells it.",
  }),
  grant: Schema.NullOr(Schema.String).annotateKey({
    description:
      "The name of the grant the link reads its source under, or null until it resolves.",
  }),
  notebook: Schema.NullOr(LinkedNotebook).annotateKey({
    description: "The source notebook, or null until the link resolves.",
  }),
  status: Schema.Literals([
    "resolving",
    "resolved",
    "unresolved",
    "ambiguous",
    "replaced",
    "disconnected",
    "cyclic",
  ]).annotateKey({
    description:
      "Where the link stands. It is `unresolved` until its cell runs the code the document holds, `ambiguous` when more than one granted notebook matches, `replaced` when the path names a notebook with other code, and `cyclic` when a sample would feed the notebook its own output.",
  }),
  message: Schema.NullOr(Schema.String).annotateKey({
    description: "Why the link is not resolved, or null when there is nothing to say.",
  }),
  names: Schema.Record(Schema.String, LinkedName).annotateKey({
    description:
      "The names the cell binds, by local name, and any name an earlier version of it bound whose samples are still read.",
  }),
}).annotate({
  description: "One link cell: the source it reads and the names it binds.",
  identifier: "MoriLink",
});

/** The link cells of one revision of a composite document, and the samples they hold. */
export const Links = Schema.Struct({
  notebook_id: NotebookId.annotateKey({
    description: "The notebook this record belongs to.",
  }),
  document_etag: Etag.annotateKey({
    description:
      "The document revision whose link cells the entries describe. Equal to the document's `etag` while the record is current.",
  }),
  host_id: Schema.String.annotateKey({
    description:
      "The composite host's instance, which names its cells in ancestry. The host mints a new one each time it starts, as it mints new notebook ids.",
  }),
  links: Schema.Record(Schema.String, Link).annotateKey({
    description: "Every link cell of that revision, by cell id.",
  }),
}).annotate({
  description:
    "The link cells of one revision of a composite document, and the samples they hold.",
  identifier: "MoriLinks",
});

/** A value a segment's engine read from another engine or a link. */
export const Transfer = Schema.Struct({
  name: Schema.String.annotateKey({
    description: "The composite name the value is bound to.",
  }),
  revision: Revision.annotateKey({
    description: "The composite revision the transferred bytes hold.",
  }),
  digest: Schema.String.annotateKey({
    description: "The SHA-256 digest of the transferred bytes, in hex.",
  }),
  encoding: Schema.Literals(["json", "arrow"]).annotateKey({
    description: "How the bytes encode the value: JSON, or an Arrow IPC stream.",
  }),
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotateKey({
    description: "How many bytes crossed.",
  }),
  capture_ms: Schema.NullOr(Schema.Number).annotateKey({
    description:
      "How long the producer's export or the link's read took, or null when unknown.",
  }),
  materialize_ms: Schema.NullOr(Schema.Number).annotateKey({
    description:
      "How long the segment's bridge took to load the value, or null until it ran.",
  }),
}).annotate({
  description: "A value a segment's engine read from another engine or a link.",
  identifier: "MoriTransfer",
});

const SegmentQueued = Schema.Struct({
  status: Schema.Literal("queued").annotateKey({
    description: "The segment waits for the ones before it.",
  }),
}).annotate({
  description: "A segment whose run has not reached it.",
  identifier: "MoriSegmentQueued",
});

const SegmentRunning = Schema.Struct({
  status: Schema.Literal("running").annotateKey({
    description: "The segment's engine works on it.",
  }),
  started_at: Timestamp.annotateKey({ description: "When the segment began." }),
}).annotate({
  description: "A segment its engine works on.",
  identifier: "MoriSegmentRunning",
});

const SegmentCompleted = Schema.Struct({
  status: Schema.Literal("completed").annotateKey({
    description: "The segment ended and never changes its state again.",
  }),
  started_at: Schema.NullOr(Timestamp).annotateKey({
    description: "When the segment began. Null if its run ended before it did.",
  }),
  completed_at: Timestamp.annotateKey({ description: "When the segment ended." }),
  outcome: RunOutcome.annotateKey({
    description:
      "How the segment ended, by the rules of a run's outcome applied to its own executions. A segment its run never reached is `cancelled`.",
  }),
}).annotate({
  description: "A segment that ended.",
  identifier: "MoriSegmentCompleted",
});

/** Where a segment is in its lifecycle, tagged on `status` like a run's state. */
export const SegmentState = Schema.Union([
  SegmentQueued,
  SegmentRunning,
  SegmentCompleted,
]).annotate({
  description:
    "Where a segment is in its lifecycle, tagged on `status`. A segment is `queued` once its run is planned, `running` while its engine works on it, and `completed` for good once it ended with its `outcome`.",
  identifier: "MoriSegmentState",
});

/**
 * One stretch of a composite run's plan that a single engine evaluated.
 *
 * Engine segments run as one child run on a private engine notebook. Link cells and
 * Markdown cells form segments the composite evaluates itself, with no child run.
 */
export const Segment = Schema.Struct({
  id: Schema.String.annotateKey({
    description: "Identifies the segment within its notebook.",
  }),
  run_id: RunId.annotateKey({ description: "The run whose plan holds the segment." }),
  engine: Schema.String.annotateKey({
    description:
      "What evaluates the segment: an engine's marker kind, such as `sql`, or `link`, `md`, or `blocked` for cells that cannot run.",
  }),
  execution_ids: Schema.Array(ExecutionId).annotateKey({
    description: "The public executions the segment evaluates, in plan order.",
  }),
  state: SegmentState.annotateKey({
    description: "Where the segment is in its lifecycle.",
  }),
  inputs: Schema.Array(Transfer).annotateKey({
    description: "Each value the segment read from another engine or a link.",
  }),
}).annotate({
  description: "One stretch of a composite run's plan that a single engine evaluated.",
  identifier: "MoriSegment",
});

export default defineHostExtension({
  name: "mori.composite",
  objects: [
    {
      kind: "mori.composite",
      put: Composite,
      streams: ["catalog", "notebook"],
      delete: true,
    },
    {
      kind: "mori.links",
      put: Links,
      streams: ["notebook"],
    },
    {
      kind: "mori.segment",
      put: Segment,
      streams: ["notebook"],
      delete: true,
    },
  ],
  groups: [],
});
