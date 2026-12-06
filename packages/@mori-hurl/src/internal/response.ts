/**
 * Turns an HTTP response into the output a cell shows.
 *
 * A JSON array of objects becomes a table whose rows clients page and query through
 * `mori.relation`, with an HTML table of its first rows for clients that draw HTML.
 * Other JSON shows indented, HTML as HTML, text as text, and images as images, so the
 * output kinds the web and the renderer already draw take every body. Every output
 * carries the exchange under `mori.http`.
 *
 * @module
 */
import type * as Protocol from "@mori/core/Protocol";
import * as Bundle from "@mori/protocol/Bundle";
import * as Http from "@mori/protocol/Http";
import * as Rows from "@mori/relations";
import { Option, Predicate, Schema } from "effect";
import type * as Hurl from "../Hurl.ts";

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

/** When the response stops being fresh, after RFC 9111, or null when it gives no lifetime. */
function expiry(call: Hurl.Call): string | null {
  const arrived = Date.parse(call.timings.end_call);
  const directives = (header(call, "cache-control") ?? "")
    .toLowerCase()
    .split(",")
    .map((entry) => entry.trim());

  if (directives.includes("no-store") || directives.includes("no-cache")) {
    return new Date(arrived).toISOString();
  }
  // `s-maxage` binds shared caches only, and a notebook's runtime is a private one.
  const lifetime = seconds(directives, "max-age");

  if (lifetime !== undefined) {
    return new Date(arrived + lifetime * 1000).toISOString();
  }
  const expires = Date.parse(header(call, "expires") ?? "");
  const date = Date.parse(header(call, "date") ?? "");

  if (Number.isNaN(expires)) {
    return header(call, "expires") === null ? null : new Date(arrived).toISOString();
  }
  return new Date(
    Number.isNaN(date) ? expires : arrived + (expires - date),
  ).toISOString();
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
    started_at: new Date(Date.parse(call.timings.begin_call)).toISOString(),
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

const escape = (text: string) =>
  text.replaceAll(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ??
      char,
  );

const shownRows = 50;
const shownColumns = 20;

/** A record's field as a table cell shows it. */
const cellText = (value: Schema.Json | undefined) =>
  value === undefined || value === null
    ? ""
    : Predicate.isNumber(value)
      ? value.toLocaleString("en-US", { maximumFractionDigits: 4 })
      : Predicate.isString(value)
        ? value
        : JSON.stringify(value);

type Row = { readonly [column: string]: Schema.Json };

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));
const isRecords = Schema.is(Schema.Array(Schema.Record(Schema.String, Schema.Json)));

/** An HTML table of the first 50 rows, for clients that draw no relations. */
function table(records: ReadonlyArray<Row>, columns: ReadonlyArray<string>): string {
  const shown = columns.slice(0, shownColumns);
  const rows = records.slice(0, shownRows);
  const numeric = new Set(
    shown.filter((column) =>
      rows.every((row) => row[column] === undefined || Predicate.isNumber(row[column])),
    ),
  );
  const align = (column: string) =>
    numeric.has(column) ? "text-align:right" : "text-align:left";
  const head = shown
    .map(
      (column) =>
        `<th style="${align(column)};padding:4px 14px 4px 0;border-bottom:1px solid currentColor;font-weight:600">${escape(column)}</th>`,
    )
    .join("");
  const body = rows
    .map(
      (row) =>
        "<tr>" +
        shown
          .map(
            (column) =>
              `<td style="${align(column)};padding:3px 14px 3px 0;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent)">${escape(cellText(row[column]).slice(0, 1024))}</td>`,
          )
          .join("") +
        "</tr>",
    )
    .join("");
  const summary =
    records.length.toLocaleString("en-US") +
    (records.length === 1 ? " row" : " rows") +
    " × " +
    columns.length.toLocaleString("en-US") +
    (columns.length === 1 ? " column" : " columns") +
    (records.length > shownRows ? ", showing the first " + shownRows : "");

  return (
    '<div style="font:13px/1.45 system-ui,sans-serif;overflow-x:auto">' +
    '<table style="border-collapse:collapse;font-variant-numeric:tabular-nums">' +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>` +
    `<div style="opacity:0.7;font-size:12px;margin-top:6px">${summary}</div></div>`
  );
}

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

/** What a response shows: its media, and the rows of a table body. */
export interface Shown {
  readonly media: Protocol.Media;
  readonly rows: Rows.Snapshot | undefined;
  /** The decoded JSON body, or undefined for any other body. */
  readonly json: Schema.Json | undefined;
}

const decoder = new TextDecoder("utf-8");

/** The media of a body, before the exchange is attached. */
function present(
  call: Hurl.Call,
  body: Uint8Array | undefined,
  redact: (text: string) => string,
): Omit<Shown, "media"> & { readonly media: Bundle.Media } {
  const type = contentType(call);

  if (body === undefined || body.byteLength === 0) {
    return {
      media: { mimetype: "text/plain", data: statusLine(call.response.status) },
      rows: undefined,
      json: undefined,
    };
  }
  if (isJson(type)) {
    const text = redact(decoder.decode(body));
    const value = Option.getOrUndefined(decodeJson(text));

    if (value !== undefined && isRecords(value) && value.length > 0) {
      try {
        const records = value;
        const rows = Rows.fromRecords(records);

        return {
          media: Bundle.make({
            "text/html": table(
              records,
              rows.columns.map((column) => column.name),
            ),
          }),
          rows,
          json: value,
        };
      } catch {
        // A table past the in-memory limits shows as JSON.
      }
    }
    return {
      media: {
        mimetype: value === undefined ? "text/plain" : "application/json",
        data: value === undefined ? text : JSON.stringify(value, null, 2),
      },
      rows: undefined,
      json: value,
    };
  }
  if (type === "text/html") {
    return {
      media: { mimetype: "text/html", data: redact(decoder.decode(body)) },
      rows: undefined,
      json: undefined,
    };
  }
  if (type === "image/svg+xml") {
    return {
      media: { mimetype: type, data: redact(decoder.decode(body)) },
      rows: undefined,
      json: undefined,
    };
  }
  if (type !== null && type.startsWith("image/")) {
    return {
      media: { mimetype: type, data: Buffer.from(body).toString("base64") },
      rows: undefined,
      json: undefined,
    };
  }
  if (isText(type)) {
    return {
      media: { mimetype: "text/plain", data: redact(decoder.decode(body)) },
      rows: undefined,
      json: undefined,
    };
  }
  return {
    media: {
      mimetype: "text/plain",
      data: `${body.byteLength.toLocaleString("en-US")} bytes of ${type ?? "data"}`,
    },
    rows: undefined,
    json: undefined,
  };
}

/** What a cell shows for its last response. */
export function show(
  call: Hurl.Call,
  body: Uint8Array | undefined,
  requests: number,
  redact: (text: string) => string,
): Shown {
  const presented = present(call, body, redact);

  return {
    ...presented,
    media: Http.attach(presented.media, exchange(call, body, requests)),
  };
}
