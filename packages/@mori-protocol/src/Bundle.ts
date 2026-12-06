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
import { Option, Schema } from "effect";

/** The media type of a bundle, whose data is a JSON object of media type to data. */
export const mimetype = "application/vnd.marimo+mimebundle";

/** The key of an object bundle that holds its metadata rather than a representation. */
export const metadataKey = "__metadata__";

/** A bundle of `representations`, in the order a client that can't choose reads them. */
export const make = (representations: Readonly<Record<string, string>>) => ({
  mimetype,
  data: JSON.stringify(representations),
});

/** Media as an output or console entry carries it. */
export interface Media {
  readonly mimetype: string;
  readonly data: string;
}

type Json = Schema.Json;
type JsonObject = { readonly [key: string]: Json };

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isArray = (value: Json | undefined): value is ReadonlyArray<Json> =>
  Array.isArray(value);

/** A bundle's representations and metadata, and the shape that holds them. */
interface Parsed {
  readonly tuple: boolean;
  readonly representations: JsonObject;
  readonly metadata: JsonObject;
}

function parse(media: Media | null): Parsed | undefined {
  if (media === null || media.mimetype !== mimetype) {
    return undefined;
  }
  const value = Option.getOrUndefined(decode(media.data));
  if (isArray(value)) {
    const [representations, metadata = {}] = value;
    return value.length <= 2 && isObject(representations) && isObject(metadata)
      ? { tuple: true, representations, metadata }
      : undefined;
  }
  if (!isObject(value)) {
    return undefined;
  }
  const { [metadataKey]: metadata = {}, ...representations } = value;
  return isObject(metadata) ? { tuple: false, representations, metadata } : undefined;
}

function write(parsed: Parsed): Media {
  const metadata = Object.keys(parsed.metadata).length > 0;
  const data: Json = parsed.tuple
    ? [parsed.representations, parsed.metadata]
    : metadata
      ? { ...parsed.representations, [metadataKey]: parsed.metadata }
      : parsed.representations;
  return { mimetype, data: JSON.stringify(data) };
}

const text = (value: Json) =>
  typeof value === "string" ? value : JSON.stringify(value);

/**
 * A bundle's representations by media type, without its metadata, or undefined for
 * media that isn't a valid bundle. A representation that isn't text, such as a Vega
 * spec, comes back as JSON.
 */
export function representations(media: Media): ReadonlyMap<string, string> | undefined {
  const parsed = parse(media);
  return parsed === undefined
    ? undefined
    : new Map(
        Object.entries(parsed.representations).map(([type, value]) => [
          type,
          text(value),
        ]),
      );
}

/**
 * `media` with `value` as its metadata under `key`.
 *
 * A bundle keeps its shape, its representations, and the metadata it had. Other media
 * becomes an object bundle whose one representation it is.
 */
export function annotate(media: Media, key: string, value: Json): Media {
  const parsed = parse(media) ?? {
    tuple: false,
    representations: { [media.mimetype]: media.data },
    metadata: {},
  };
  return write({ ...parsed, metadata: { ...parsed.metadata, [key]: value } });
}

/**
 * The text a client draws of `media`: its data when it is `text/plain`, or the
 * `text/plain` representation of a bundle that has no other, or undefined otherwise.
 */
export function plainText(media: Media): string | undefined {
  if (media.mimetype === "text/plain") {
    return media.data;
  }
  const parsed = parse(media);
  const entries = parsed === undefined ? [] : Object.entries(parsed.representations);
  const [only] = entries;

  return entries.length === 1 &&
    only?.[0] === "text/plain" &&
    typeof only[1] === "string"
    ? only[1]
    : undefined;
}

/** `media` showing `text` as its `text/plain`, in its own shape and with its metadata. */
export function withPlainText(media: Media, text: string): Media {
  const parsed = parse(media);

  return parsed === undefined
    ? { mimetype: "text/plain", data: text }
    : write({ ...parsed, representations: { "text/plain": text } });
}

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
export function take(media: Media | null, key: string): Taken {
  const parsed = parse(media);
  if (parsed === undefined || !(key in parsed.metadata)) {
    return { media, value: undefined };
  }
  const { [key]: value, ...metadata } = parsed.metadata;
  const left = Object.entries(parsed.representations);
  const [only] = left;
  return {
    value,
    media:
      !parsed.tuple && Object.keys(metadata).length === 0 && left.length <= 1
        ? only === undefined
          ? null
          : { mimetype: only[0], data: text(only[1]) }
        : write({ ...parsed, metadata }),
  };
}
