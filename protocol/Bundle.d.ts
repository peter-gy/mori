/**
 * Outputs that carry the same value in several media types, as marimo's mimebundle.
 *
 * A host that can show a value more simply than as HTML, such as a chart as SVG or a
 * Markdown cell as its source, sends both in one bundle. Clients choose the
 * representation they draw best and skip the types they don't know, so stock marimo
 * clients keep their HTML while mori draws the SVG or the Markdown.
 *
 * marimo accepts two shapes. An object maps media types to representations and keeps
 * per-type metadata under {@link metadataKey}. A tuple `[representations, metadata]`
 * keeps it in its second element. mori's descriptions of an output, such as the table
 * it shows, travel as namespaced metadata in whichever shape the bundle has, so marimo's
 * renderer, which makes a tab of every representation, draws the output unchanged.
 *
 * @example
 * ```ts
 * import * as Bundle from "@mori/protocol/Bundle";
 *
 * const media = Bundle.make({ "text/html": "<h1>Hi</h1>", "text/markdown": "# Hi" });
 * Bundle.representations(media)?.get("text/markdown"); // "# Hi"
 * ```
 *
 * @module
 */
import { Schema } from "effect";
/** The media type of a bundle, whose data is a JSON object of media type to data. */
export declare const mimetype = "application/vnd.marimo+mimebundle";
/** The key of an object bundle that holds its metadata rather than a representation. */
export declare const metadataKey = "__metadata__";
/** A bundle of `representations`, in the order a client that can't choose reads them. */
export declare const make: (representations: Readonly<Record<string, string>>) => {
    mimetype: string;
    data: string;
};
/** Media as an output or console entry carries it. */
export interface Media {
    readonly mimetype: string;
    readonly data: string;
}
type Json = Schema.Json;
/**
 * A bundle's representations by media type, without its metadata, or undefined for
 * media that isn't a valid bundle. A representation that isn't text, such as a Vega
 * spec, comes back as JSON.
 */
export declare function representations(media: Media): ReadonlyMap<string, string> | undefined;
/**
 * `media` with `value` as its metadata under `key`.
 *
 * A bundle keeps its shape, its representations, and the metadata it had. Other media
 * becomes an object bundle whose one representation it is.
 */
export declare function annotate(media: Media, key: string, value: Json): Media;
/**
 * The text a client draws of `media`: its data when it is `text/plain`, or the
 * `text/plain` representation of a bundle that has no other, or undefined otherwise.
 */
export declare function plainText(media: Media): string | undefined;
/** `media` showing `text` as its `text/plain`, in its own shape and with its metadata. */
export declare function withPlainText(media: Media, text: string): Media;
/** Metadata taken out of a bundle, and the media left without it. */
export interface Taken {
    readonly media: Media | null;
    readonly value: Json | undefined;
}
/**
 * Takes the metadata under `key` out of a bundle.
 *
 * Returns the value, undefined when the media holds none, and the media without it. An
 * object bundle left with one representation and no metadata becomes that plain media,
 * as {@link annotate} found it.
 */
export declare function take(media: Media | null, key: string): Taken;
export {};
