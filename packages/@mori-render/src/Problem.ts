/** The problem a render that drew nothing answers with. @module */
import { Schema } from "effect";

/** A render failed, with what an agent or person can do next. */
export class RenderProblem extends Schema.TaggedError<RenderProblem>()(
  "@mori/render/Problem",
  {
    title: Schema.String,
    detail: Schema.String,
    next: Schema.String,
    status: Schema.optionalKey(Schema.Literals([404, 422, 503])),
  },
) {}
