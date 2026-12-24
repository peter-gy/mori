/**
 * What a control keeps in its model of the value it changes, as `ValueWrites.ts` moves it
 * on.
 *
 * @module
 */
import { Schema } from "effect";
import type * as ValueWrites from "./ValueWrites.ts";

/** A {@link ValueWrites.State}. */
export const Writes: Schema.Codec<ValueWrites.State> = Schema.Struct({
  sending: Schema.NullOr(Schema.Struct({ value: Schema.Json, base: Schema.String })),
  next: Schema.NullOr(Schema.Struct({ value: Schema.Json })),
  taken: Schema.NullOr(
    Schema.Struct({
      value: Schema.Json,
      revision: Schema.String,
      version: Schema.Number,
      replaced: Schema.Array(Schema.String),
    }),
  ),
});
