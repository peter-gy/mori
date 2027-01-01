import { Schema } from "effect";
import * as Bundle from "../Bundle.js";
/** The metadata key of an exchange in an output's mimebundle. */
export declare const metadataKey = "mori.http";
/** What a response says about how long it stays fresh, after RFC 9111. */
export declare const Cache: Schema.Struct<{
    readonly etag: Schema.NullOr<Schema.String>;
    readonly last_modified: Schema.NullOr<Schema.String>;
    readonly expires_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
    readonly revalidated: Schema.Boolean;
}>;
export type Cache = typeof Cache.Type;
/** One request and the response the output shows. */
export declare const Exchange: Schema.Struct<{
    readonly method: Schema.String;
    readonly url: Schema.String;
    readonly status: Schema.Int;
    readonly content_type: Schema.NullOr<Schema.String>;
    readonly bytes: Schema.Int;
    readonly started_at: Schema.brand<Schema.String, "Timestamp">;
    readonly duration_ms: Schema.Number;
    readonly first_byte_ms: Schema.Number;
    readonly requests: Schema.Int;
    readonly cache: Schema.Struct<{
        readonly etag: Schema.NullOr<Schema.String>;
        readonly last_modified: Schema.NullOr<Schema.String>;
        readonly expires_at: Schema.NullOr<Schema.brand<Schema.String, "Timestamp">>;
        readonly revalidated: Schema.Boolean;
    }>;
}>;
export type Exchange = typeof Exchange.Type;
/** `media` describing the exchange it shows. */
export declare const attach: (media: Bundle.Media, exchange: Exchange) => Bundle.Media;
/**
 * Splits output media into what it shows and the exchange it describes, which is
 * undefined for media that describes none.
 */
export declare function detach(media: Bundle.Media | null): {
    media: Bundle.Media | null;
    exchange: {
        readonly method: string;
        readonly url: string;
        readonly status: number;
        readonly content_type: string | null;
        readonly bytes: number;
        readonly started_at: string & import("effect/Brand").Brand<"Timestamp">;
        readonly duration_ms: number;
        readonly first_byte_ms: number;
        readonly requests: number;
        readonly cache: {
            readonly etag: string | null;
            readonly last_modified: string | null;
            readonly expires_at: (string & import("effect/Brand").Brand<"Timestamp">) | null;
            readonly revalidated: boolean;
        };
    } | undefined;
};
/**
 * Whether the server's copy may have changed by `now`: the response gave a lifetime
 * and it has passed. A response without one says nothing either way.
 */
export declare const expired: (exchange: Exchange, now: Date) => boolean;
