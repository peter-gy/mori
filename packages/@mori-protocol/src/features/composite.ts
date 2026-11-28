/** Engine status and the provenance of values imported by link cells.
 * @module
 */
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import {
  Etag,
  NotebookId,
  Revision,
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

export default defineFeature({
  objects: [
    {
      kind: "mori.composite",
      schema: Composite,
      streams: ["catalog", "notebook"],
      removable: false,
    },
  ],
});
