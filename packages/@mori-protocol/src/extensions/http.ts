/**
 * The HTTP exchange behind an output, carried in the output's mimebundle metadata.
 *
 * A host whose cells send HTTP requests, such as `@mori/hurl`, describes the request
 * and response an output shows under {@link metadataKey}: the method, URL, status,
 * timings, and what the response says about its own lifetime. The description lives
 * exactly as long as the output, because it is part of that record. Its `cache` tells a
 * client when the server's copy may have changed, which is a separate question from the
 * core's freshness: a result stays current by the core's rules until its code or inputs
 * change, whatever the server does. The [spec](../../extensions/http/spec.md) defines
 * the fields.
 *
 * @module
 */
import { Option, Schema } from "effect";
import * as Bundle from "../Bundle.ts";

/** The metadata key of an exchange in an output's mimebundle. */
export const metadataKey = "mori.http";

/** What a response says about how long it stays fresh, after RFC 9111. */
export const Cache = Schema.Struct({
  /** The `ETag` validator, or null. */
  etag: Schema.NullOr(Schema.String),
  /** The `Last-Modified` validator, or null. */
  last_modified: Schema.NullOr(Schema.String),
  /**
   * When the response stops being fresh, from `Cache-Control: max-age` or `Expires`,
   * or null when it gives no lifetime. A response marked `no-cache` or `no-store`, or
   * with `max-age=0`, is stale when it arrives.
   */
  expires_at: Schema.NullOr(Schema.String),
  /** Whether the server answered `304 Not Modified` to a conditional request. */
  revalidated: Schema.Boolean,
}).annotate({ identifier: "MoriHttpCache" });
export type Cache = typeof Cache.Type;

/** One request and the response the output shows. */
export const Exchange = Schema.Struct({
  method: Schema.String,
  /** The URL of the final request, after any redirects. */
  url: Schema.String,
  status: Schema.Int,
  /** The response's media type without parameters, or null when it names none. */
  content_type: Schema.NullOr(Schema.String),
  /** The size of the response body in bytes. */
  bytes: Schema.Int,
  /** When the request started, as an RFC 3339 timestamp. */
  started_at: Schema.String,
  /** How long the exchange took, in milliseconds. */
  duration_ms: Schema.Number,
  /** Milliseconds until the first response byte arrived. */
  first_byte_ms: Schema.Number,
  /** How many requests the cell sent, redirects included. */
  requests: Schema.Int,
  cache: Cache,
}).annotate({ identifier: "MoriHttpExchange" });
export type Exchange = typeof Exchange.Type;

const decodeExchange = Schema.decodeUnknownOption(Exchange);

/** `media` describing the exchange it shows. */
export const attach = (media: Bundle.Media, exchange: Exchange) =>
  Bundle.annotate(media, metadataKey, exchange);

/**
 * Splits output media into what it shows and the exchange it describes, which is
 * undefined for media that describes none.
 */
export function detach(media: Bundle.Media | null) {
  const taken = Bundle.take(media, metadataKey);

  return {
    media: taken.media,
    exchange:
      taken.value === undefined
        ? undefined
        : Option.getOrUndefined(decodeExchange(taken.value)),
  };
}

/**
 * Whether the server's copy may have changed by `now`: the response gave a lifetime
 * and it has passed. A response without one says nothing either way.
 */
export const expired = (exchange: Exchange, now: Date): boolean =>
  exchange.cache.expires_at !== null &&
  Date.parse(exchange.cache.expires_at) <= now.getTime();
