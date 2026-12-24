/**
 * Turns an HTTP response into the output a cell shows.
 *
 * A JSON array of objects becomes a table whose rows clients page and query through
 * `mori.relation`, with an HTML table of its first rows for clients that draw HTML.
 * Other JSON shows indented, HTML as HTML, text as text, and images as images, so the
 * output kinds the web and the renderer already draw take every body. An output shows at
 * most {@link maxShownBytes}: longer text and JSON are cut, and HTML and images, which
 * do not survive a cut, give their size instead. Every output carries the exchange under
 * `mori.http`.
 *
 * @module
 */
import type * as Protocol from "@mori/core/Protocol";
import * as Bundle from "@mori/protocol/Bundle";
import * as Http from "@mori/protocol/Http";
import { Schemas } from "@mori/protocol/Schemas";
import * as Rows from "@mori/relations";
import { renderTable, unviewed } from "@mori/relations/Html";
import { Option, Schema } from "effect";
import type * as Hurl from "../Hurl.ts";

/** The bytes of a body an output shows. */
export const maxShownBytes = 4 * 1024 * 1024;

/** A size in the largest unit that keeps it above one, such as `32 MiB`. */
export const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toLocaleString("en-US", { maximumFractionDigits: 1 })} MiB`
    : `${Math.ceil(bytes / 1024).toLocaleString("en-US")} KiB`;

const header = (call: Hurl.Call, name: string) =>
  call.response.headers.find((entry) => entry.name.toLowerCase() === name)?.value ??
  null;

/** The response's media type without parameters, lowercased, or null. */
const contentType = (call: Hurl.Call) =>
  header(call, "content-type")?.split(";")[0]?.trim().toLowerCase() || null;

const isJson = (type: string | null) =>
  type !== null && (type === "application/json" || type.endsWith("+json"));

const isText = (type: string | null) =>
  type === null ||
  type.startsWith("text/") ||
  type.endsWith("+xml") ||
  [
    "application/xml",
    "application/javascript",
    "application/x-www-form-urlencoded",
    "application/graphql",
  ].includes(type);

/** The seconds a `Cache-Control` directive such as `max-age=30` names, or undefined. */
function seconds(directives: ReadonlyArray<string>, name: string) {
  const directive = directives.find((entry) => entry.startsWith(name + "="));
  const value = Number(directive?.slice(name.length + 1).replaceAll('"', ""));

  return directive !== undefined && Number.isFinite(value) ? value : undefined;
}

/** The last moment ISO 8601 spells with a four-digit year. */
const latest = Date.parse("9999-12-31T23:59:59.999Z");

/** Spells a time, moved into the years 1970 to 9999, since a server names any lifetime. */
const timestamp = (time: number) =>
  Schemas.Timestamp.make(new Date(Math.max(0, Math.min(time, latest))).toISOString());

/** When the response stops being fresh, after RFC 9111, or null when it gives no lifetime. */
function expiry(call: Hurl.Call): typeof Schemas.Timestamp.Type | null {
  const arrived = Date.parse(call.timings.end_call);
  const directives = (header(call, "cache-control") ?? "")
    .toLowerCase()
    .split(",")
    .map((entry) => entry.trim());

  if (directives.includes("no-store") || directives.includes("no-cache")) {
    return timestamp(arrived);
  }
  // `s-maxage` binds shared caches only, and a notebook's runtime is a private one.
  const lifetime = seconds(directives, "max-age");

  if (lifetime !== undefined) {
    return timestamp(arrived + lifetime * 1000);
  }
  const expires = Date.parse(header(call, "expires") ?? "");
  const date = Date.parse(header(call, "date") ?? "");

  if (Number.isNaN(expires)) {
    return header(call, "expires") === null ? null : timestamp(arrived);
  }
  return timestamp(Number.isNaN(date) ? expires : arrived + (expires - date));
}

/** The exchange `mori.http` describes, for the cell's last request. */
function exchange(
  call: Hurl.Call,
  body: Uint8Array | undefined,
  requests: number,
): Http.Exchange {
  return {
    method: call.request.method,
    url: call.request.url,
    status: call.response.status,
    content_type: contentType(call),
    bytes: body?.byteLength ?? 0,
    started_at: timestamp(Date.parse(call.timings.begin_call)),
    duration_ms: call.timings.total / 1000,
    first_byte_ms: call.timings.start_transfer / 1000,
    requests,
    cache: {
      etag: header(call, "etag"),
      last_modified: header(call, "last-modified"),
      expires_at: expiry(call),
      revalidated: call.response.status === 304,
    },
  };
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));
const isRecords = Schema.is(Schema.Array(Schema.Record(Schema.String, Schema.Json)));

const reasons = new Map([
  [200, "OK"],
  [201, "Created"],
  [202, "Accepted"],
  [204, "No Content"],
  [301, "Moved Permanently"],
  [302, "Found"],
  [304, "Not Modified"],
  [400, "Bad Request"],
  [401, "Unauthorized"],
  [403, "Forbidden"],
  [404, "Not Found"],
  [409, "Conflict"],
  [422, "Unprocessable Content"],
  [429, "Too Many Requests"],
  [500, "Internal Server Error"],
  [502, "Bad Gateway"],
  [503, "Service Unavailable"],
]);

/** A status line such as `204 No Content`. */
const statusLine = (status: number) =>
  `${status}${reasons.has(status) ? " " + reasons.get(status) : ""}`;

/** What a body shows, before the exchange is attached to its media. */
interface Presented {
  readonly media: Bundle.Media;
  readonly rows?: Rows.Snapshot | undefined;
}

/** What a response shows: its media, and the rows of a table body. */
export interface Shown {
  readonly media: Protocol.Media;
  readonly rows: Rows.Snapshot | undefined;
}

const decoder = new TextDecoder("utf-8");

/** Text as an output shows it, cut at {@link maxShownBytes} with a line that says so. */
function plain(text: string): Bundle.Media {
  const bytes = Buffer.byteLength(text);

  if (bytes <= maxShownBytes) {
    return { mimetype: "text/plain", data: text };
  }
  // Decoding whole bytes back may leave a broken last character, which is cut too.
  const start = decoder
    .decode(Buffer.from(text).subarray(0, maxShownBytes))
    .replace(/\uFFFD$/, "");

  return {
    mimetype: "text/plain",
    data: `${start}\n… The output shows the first ${size(maxShownBytes)} of ${size(bytes)}.`,
  };
}

/** A body that is shown whole, or its size when it is too large for an output. */
const whole = (
  type: string,
  body: Uint8Array,
  encode: (body: Uint8Array) => string,
): Bundle.Media =>
  body.byteLength > maxShownBytes
    ? {
        mimetype: "text/plain",
        data: `${size(body.byteLength)} of ${type}, more than the ${size(maxShownBytes)} an output shows.`,
      }
    : { mimetype: type, data: encode(body) };

/** A JSON body as a table when it is one, and as text otherwise. */
function structured(text: string): Presented {
  const value = Option.getOrUndefined(decodeJson(text));

  if (value === undefined) {
    return { media: plain(text) };
  }
  if (isRecords(value) && value.length > 0) {
    try {
      const rows = Rows.fromRecords(value);
      const columns = rows.columns.map((column) => column.name);

      return {
        media: Bundle.make({ "text/html": renderTable(value, { columns }) }),
        rows,
      };
    } catch (error) {
      return {
        media: unviewed({ mimetype: "text/html", data: renderTable(value) }, error),
        rows: undefined,
      };
    }
  }
  const shown = JSON.stringify(value, null, 2);

  return {
    media:
      Buffer.byteLength(shown) > maxShownBytes
        ? plain(shown)
        : { mimetype: "application/json", data: shown },
  };
}

/** The media of a body, before the exchange is attached. */
function present(
  call: Hurl.Call,
  body: Uint8Array | undefined,
  redact: (text: string) => string,
): Presented {
  const type = contentType(call);
  const decode = (bytes: Uint8Array) => redact(decoder.decode(bytes));

  if (body === undefined || body.byteLength === 0) {
    return {
      media: { mimetype: "text/plain", data: statusLine(call.response.status) },
    };
  }
  if (isJson(type)) {
    return structured(decode(body));
  }
  if (type === "text/html" || type === "image/svg+xml") {
    return { media: whole(type, body, decode) };
  }
  if (type?.startsWith("image/")) {
    return {
      media: whole(type, body, (bytes) => Buffer.from(bytes).toString("base64")),
    };
  }
  if (isText(type)) {
    return { media: plain(decode(body)) };
  }
  return {
    media: {
      mimetype: "text/plain",
      data: `${body.byteLength.toLocaleString("en-US")} bytes of ${type ?? "data"}`,
    },
  };
}

/** What a cell shows for its last response. */
export function show(
  call: Hurl.Call,
  body: Uint8Array | undefined,
  requests: number,
  redact: (text: string) => string,
): Shown {
  const { media, rows } = present(call, body, redact);

  return { media: Http.attach(media, exchange(call, body, requests)), rows };
}
