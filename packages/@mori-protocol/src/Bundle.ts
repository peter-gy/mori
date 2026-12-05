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

/** Media as an output or console entry carries it. */
export interface Media {
  readonly mimetype: string;
  readonly data: string;
}

/**
 * `media` with `representations` added, as a bundle.
 *
 * Media that is already a bundle keeps its representations, other media becomes the
 * bundle's first representation, and null media gives a bundle of `representations`
 * alone. A representation that isn't text, such as a descriptor object, stays JSON.
 */
export function extend(
  media: Media | null,
  representations: Readonly<Record<string, Schema.Json>>,
): Media {
  const own: Record<string, Schema.Json> =
    media === null
      ? {}
      : media.mimetype === mimetype
        ? { ...Option.getOrElse(decode(media.data), () => ({})) }
        : { [media.mimetype]: media.data };
  return { mimetype, data: JSON.stringify({ ...own, ...representations }) };
}

/** A representation taken out of a bundle, and the media left without it. */
export interface Taken {
  readonly media: Media | null;
  readonly value: Schema.Json | undefined;
}

/**
 * Takes the representation of `type` out of a bundle.
 *
 * Returns the representation, undefined when the media holds none, and the media
 * without it: the one representation left as plain media, the rest as a bundle, or
 * null when nothing is left.
 */
export function take(media: Media | null, type: string): Taken {
  if (media === null || media.mimetype !== mimetype) {
    return { media, value: undefined };
  }
  const decoded = Option.getOrUndefined(decode(media.data));
  if (decoded === undefined || !(type in decoded)) {
    return { media, value: undefined };
  }
  const { [type]: value, ...rest } = decoded;
  const left = Object.entries(rest);
  const [only] = left;
  return {
    value,
    media:
      left.length === 0
        ? null
        : left.length === 1 && only !== undefined
          ? {
              mimetype: only[0],
              data: typeof only[1] === "string" ? only[1] : JSON.stringify(only[1]),
            }
          : { mimetype, data: JSON.stringify(rest) },
  };
}
