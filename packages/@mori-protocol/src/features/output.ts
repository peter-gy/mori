/** Bounded previews and revision-addressed reads of large text outputs. @module */
import { defineFeature } from "@marimo-team/host-protocol/experimental";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { ItemId, NotebookId } from "@marimo-team/host-protocol/Schemas";
import { Schema } from "effect";
import { HttpApiEndpoint, OpenApi } from "effect/http-api";

/** Identifies the full text retained for an output preview. */
export const OutputPreview = Schema.Struct({
  /** The item id of the preceding output record. */
  id: ItemId,
  /** The revision of the full text, changed whenever the output is replaced. */
  revision: ItemId,
  /** The size of the full text in UTF-8 bytes. */
  bytes: Schema.Int.check(Schema.isGreaterThan(0)),
}).annotate({ identifier: "MoriOutputPreview" });

const ReadOutput = HttpApiEndpoint.get(
  "readOutput",
  "/notebooks/:notebook_id/outputs/:output_id/text",
  {
    params: Schema.Struct({ notebookId: NotebookId, outputId: ItemId }).pipe(
      Schema.encodeKeys({ notebookId: "notebook_id", outputId: "output_id" }),
    ),
    query: Schema.Struct({ revision: ItemId }),
    success: Schema.String,
    error: Problems.Common.members,
  },
)
  .annotate(OpenApi.Identifier, "mori.output.read")
  .annotate(OpenApi.Summary, "Read the full text behind a retained output preview");

export default defineFeature({
  notebook: { endpoints: [ReadOutput] },
  objects: [
    {
      kind: "mori.output.preview",
      schema: OutputPreview,
      streams: ["notebook"],
      removable: false,
    },
  ],
});
