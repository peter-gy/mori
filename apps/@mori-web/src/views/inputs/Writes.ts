/**
 * The changes of a control as the tab keeps them, as `ValueWrites.ts` moves them on.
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

/** A {@link ValueWrites.State} of values that `value` describes. */
export const Writes = <A, I>(value: Schema.Codec<A, I>) =>
  Schema.Struct({
    sending: Schema.NullOr(Schema.Struct({ value, base: Revision })),
    next: Schema.NullOr(Schema.Struct({ value, seen: Revision })),
    taken: Schema.NullOr(
      Schema.Struct({ value, revision: Revision, since: Schema.Number }),
    ),
  });
