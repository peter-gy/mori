/** Notebook presence and runtime state shared by catalogs and live views.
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
