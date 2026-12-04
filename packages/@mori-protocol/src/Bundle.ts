/**
 * Outputs that carry the same value in several media types, as marimo's mimebundle.
 *
 * A host that can show a value more simply than as HTML, such as a chart as SVG or a
 * Markdown cell as its source, sends both in one bundle. Clients choose the
 * representation they draw best and skip the types they don't know, so stock marimo
 * clients keep their HTML while mori draws the SVG or the Markdown.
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
import { Option, Schema } from "effect";

/** The media type of a bundle, whose data is a JSON object of media type to data. */
export const mimetype = "application/vnd.marimo+mimebundle";

/** A bundle of `representations`, in the order a client that can't choose reads them. */
export const make = (representations: Readonly<Record<string, string>>) => ({
  mimetype,
  data: JSON.stringify(representations),
});

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);

/**
 * A bundle's representations by media type, or undefined for media that isn't a valid
 * bundle. A representation that isn't text, such as a Vega spec, comes back as JSON.
 */
export function representations(media: {
  readonly mimetype: string;
  readonly data: string;
}): ReadonlyMap<string, string> | undefined {
  if (media.mimetype !== mimetype) {
    return undefined;
  }
  const decoded = Option.getOrUndefined(decode(media.data));
  return decoded === undefined
    ? undefined
    : new Map(
        Object.entries(decoded).map(([type, value]) => [
          type,
          typeof value === "string" ? value : JSON.stringify(value),
        ]),
      );
}
