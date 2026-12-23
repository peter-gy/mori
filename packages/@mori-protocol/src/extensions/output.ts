/**
 * Bounded previews of large text outputs and revision-addressed reads of their full
 * text.
 *
 * A host that caps a text output sends the leading text and describes the rest inside
 * the same output record: the output's media is a marimo mimebundle with the capped
 * `text/plain` and metadata under {@link metadataKey} naming the full text's revision
 * and size. The [spec](../../extensions/output/spec.md) defines the read.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import { ItemId, NotebookId } from "@marimo-team/host-protocol/Schemas";
import { Option, Schema } from "effect";
import { HttpApiEndpoint, OpenApi } from "effect/http-api";
import * as Bundle from "../Bundle.ts";
import { defineHostExtension, notebookGroup } from "../defineHostExtension.ts";

/** The metadata key of a preview's description in an output's mimebundle. */
export const metadataKey = "mori.preview";

/** The full text behind a capped output, as the output's mimebundle describes it. */
export const Preview = Schema.Struct({
  /** The revision of the full text, changed whenever the output is replaced. */
  revision: ItemId,
  /** The size of the full text in UTF-8 bytes. */
  bytes: Schema.Int.check(Schema.isGreaterThan(0)),
}).annotate({ identifier: "MoriOutputPreview" });
export type Preview = typeof Preview.Type;

/** A preview as a client addresses it: the full text behind output `id`. */
export const OutputPreview = Schema.Struct({ id: ItemId, ...Preview.fields });
export type OutputPreview = typeof OutputPreview.Type;

/** Capped text that also describes the full text behind it. */
export const attach = (text: string, preview: Preview) =>
  Bundle.annotate({ mimetype: "text/plain", data: text }, metadataKey, preview);

const decodePreview = Schema.decodeUnknownOption(Preview);

/**
 * Splits output media into what it shows and the preview it describes, which is
 * undefined for media that describes none.
 */
export function detach(
  media: { readonly mimetype: string; readonly data: string } | null,
) {
  const taken = Bundle.take(media, metadataKey);
  return {
    media: taken.media,
    preview:
      taken.value === undefined
        ? undefined
        : Option.getOrUndefined(decodePreview(taken.value)),
  };
}

const read = HttpApiEndpoint.get("read", "/outputs/:output_id/text", {
  params: Schema.Struct({ notebookId: NotebookId, outputId: ItemId }).pipe(
    Schema.encodeKeys({ notebookId: "notebook_id", outputId: "output_id" }),
  ),
  query: Schema.Struct({ revision: ItemId }),
  success: Schema.String,
  error: Problems.Common.members,
})
  .annotate(OpenApi.Identifier, "mori.output.read")
  .annotate(OpenApi.Summary, "Read the full text behind a retained output preview");

export default defineHostExtension({
  name: "mori.output",
  objects: [],
  groups: [notebookGroup("mori.output", [read])],
});
