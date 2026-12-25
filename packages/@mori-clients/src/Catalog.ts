/**
 * A host's catalog as people see it: its projects, and its notebooks with their
 * runtimes and who is attached.
 *
 * A gateway folds a host's catalog stream into a {@link Catalog} and answers it as JSON,
 * so a page that lists many hosts opens no stream and reads none of the protocol's
 * records.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { Catalog } from "@mori/clients/Catalog";
 *
 * const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Catalog));
 * ```
 *
 * @module
 */
import { Schema } from "effect";

/** A client following the notebook, such as a browser, a CLI, or an agent. */
export const Attachment = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  name: Schema.NullOr(Schema.String),
  identity: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
});
export type Attachment = typeof Attachment.Type;

/** The notebook's runtime. */
export const Runtime = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["starting", "ready", "stopping", "ended"]),
  /** Why it is starting, or why it failed. */
  message: Schema.NullOr(Schema.String),
  failed: Schema.Boolean,
});
export type Runtime = typeof Runtime.Type;

/** A notebook as the host's catalog describes it. */
export const Notebook = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.NullOr(Schema.String),
  project: Schema.String,
  operations: Schema.Array(Schema.String),
  engines: Schema.Array(Schema.String),
  /** The runtime's status, or null while the notebook has none. */
  runtime: Schema.NullOr(Runtime),
  attachments: Schema.Array(Attachment),
  modifiedAt: Schema.NullOr(Schema.Number),
});
export type Notebook = typeof Notebook.Type;

/** A project, the unit a host indexes notebooks in. */
export const Project = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  root: Schema.NullOr(Schema.String),
  status: Schema.Literals(["indexing", "indexed", "partial"]),
  /** The operations the host grants for this project. */
  operations: Schema.Array(Schema.String),
});
export type Project = typeof Project.Type;

/** What a host's catalog says, with notebooks in name order. */
export const Catalog = Schema.Struct({
  phase: Schema.Literals(["snapshot", "replay", "live"]),
  connection: Schema.Literals(["connecting", "connected", "closed"]),
  operations: Schema.Array(Schema.String),
  projects: Schema.Array(Project),
  notebooks: Schema.Array(Notebook),
});
export type Catalog = typeof Catalog.Type;
