/**
 * What pages show about a registered view without rendering it.
 *
 * @module
 */
import { Schema } from "effect";

/** A registered view's id, name, description, and icon. */
export const ViewInfo = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: Schema.String,
  icon: Schema.String,
});
export type ViewInfo = typeof ViewInfo.Type;
