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
import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
import * as Bundle from "../Bundle.js";
/** The metadata key of a preview's description in an output's mimebundle. */
export declare const metadataKey = "mori.preview";
/** Names the full text one publication of an output shows the start of. */
export declare const Revision: Schema.brand<Schema.NonEmptyString, "MoriOutputRevision">;
export type Revision = typeof Revision.Type;
/** The full text behind a capped output, as the output's mimebundle describes it. */
export declare const Preview: Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriOutputRevision">;
    readonly bytes: Schema.Int;
}>;
export type Preview = typeof Preview.Type;
/** A preview as a client addresses it: the full text behind output `id`. */
export declare const OutputPreview: Schema.Struct<{
    readonly revision: Schema.brand<Schema.NonEmptyString, "MoriOutputRevision">;
    readonly bytes: Schema.Int;
    readonly id: Schema.brand<Schema.String, "ItemId">;
}>;
export type OutputPreview = typeof OutputPreview.Type;
/** Capped text that also describes the full text behind it. */
export declare const attach: (text: string, preview: Preview) => Bundle.Media;
/**
 * Splits output media into what it shows and the preview it describes, which is
 * undefined for media that describes none.
 */
export declare function detach(media: {
    readonly mimetype: string;
    readonly data: string;
} | null): {
    media: Bundle.Media | null;
    preview: {
        readonly revision: string & import("effect/Brand").Brand<"MoriOutputRevision">;
        readonly bytes: number;
    } | undefined;
};
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.output", HttpApiEndpoint.HttpApiEndpoint<"read", "GET", "/extensions/mori.output/notebooks/:notebook_id/outputs/:output_id/text", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
        readonly outputId: Schema.brand<Schema.String, "ItemId">;
    }>, {
        readonly notebookId: "notebook_id";
        readonly outputId: "output_id";
    }>>, Schema.toCodecStringTree<Schema.Struct<{
        readonly revision: Schema.brand<Schema.NonEmptyString, "MoriOutputRevision">;
    }>>, never, never, Schema.toCodecJson<Schema.String>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.output";
};
export default _default;
