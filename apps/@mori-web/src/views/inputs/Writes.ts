/**
 * What a control keeps in its model of the value it changes, as `ValueWrites.ts` moves it
 * on.
 *
 * @module
 */
import { Schema } from "effect";
import type * as ValueWrites from "./ValueWrites.ts";

/** A {@link ValueWrites.Revision}. */
export const Revision: Schema.Codec<ValueWrites.Revision> = Schema.Struct({
  name: Schema.String,
  version: Schema.Number,
});

/** A {@link ValueWrites.State}. */
export const Writes: Schema.Codec<ValueWrites.State> = Schema.Struct({
  sending: Schema.NullOr(Schema.Struct({ value: Schema.Json, base: Revision })),
  next: Schema.NullOr(Schema.Struct({ value: Schema.Json, seen: Revision })),
  taken: Schema.NullOr(
    Schema.Struct({ value: Schema.Json, revision: Revision, since: Schema.Number }),
  ),
});
