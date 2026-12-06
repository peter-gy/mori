/**
 * Turns what the Lua prelude produces into bytes and markup the protocol carries:
 * PNG images for canvas pixels, an HTML table for records, and Lua literals for the
 * JSON values a runtime binds.
 *
 * @module
 */
import * as NodeZlib from "node:zlib";
import { Predicate } from "effect";
import type { Schema } from "effect";
import { quote } from "../Analysis.ts";

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;

  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xed_b8_83_20 ^ (value >>> 1) : value >>> 1;
  }

  return value >>> 0;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xff_ff_ff_ff;

  for (const byte of bytes) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function chunk(type: string, data: Uint8Array) {
  const out = Buffer.alloc(12 + data.length);

  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);

  return out;
}

/**
 * Encodes `cols` by `rows` RGBA pixels, given as hexadecimal text row by row, as a
 * base64 PNG.
 */
export function png(cols: number, rows: number, hex: string): string {
  const pixels = Buffer.from(hex, "hex");
  const stride = cols * 4;

  if (pixels.length !== stride * rows) {
    throw new RangeError("The pixels do not fill the raster");
  }
  const scanlines = Buffer.alloc((stride + 1) * rows);

  for (let row = 0; row < rows; row++) {
    pixels.copy(scanlines, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
  }
  const header = Buffer.alloc(13);

  header.writeUInt32BE(cols, 0);
  header.writeUInt32BE(rows, 4);
  header.set([8, 6, 0, 0, 0], 8);

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(scanlines)),
    chunk("IEND", new Uint8Array()),
  ]).toString("base64");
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

/** A JSON record, as a decoded list of rows holds them. */
type Row = { readonly [column: string]: Schema.Json };

/** Renders records as an HTML table of the first 50 rows, for clients without relations. */
export function table(
  records: ReadonlyArray<Row>,
  columns: ReadonlyArray<string>,
): string {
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

const plain = (value: unknown): value is Row =>
  Predicate.isObject(value) &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

/**
 * Spells a decoded JSON value as a Lua expression that builds a fresh copy of it.
 *
 * Objects become tables with string keys and arrays become lists, so `null` drops a
 * field and leaves a hole in a list. A non-empty list of objects becomes records that
 * keep their columns in the order the first rows name them, through the `__records`
 * function the prelude's literal loader provides. With `float`, a whole number reads
 * back as a Lua float, such as `10.0`.
 */
export function literal(value: unknown, float = false): string {
  if (value === null || value === undefined) {
    return "nil";
  }
  if (Predicate.isBoolean(value)) {
    return value ? "true" : "false";
  }
  if (Predicate.isNumber(value)) {
    return !Number.isInteger(value)
      ? String(value)
      : Number.isSafeInteger(value)
        ? String(value) + (float ? ".0" : "")
        : value.toExponential();
  }
  if (Predicate.isString(value)) {
    return quote(value);
  }
  if (Array.isArray(value)) {
    const items = `{${value.map((item: unknown) => literal(item)).join(",")}}`;

    if (value.length > 0 && value.every(plain)) {
      const columns = [...new Set(value.flatMap((row) => Object.keys(row)))];

      return `__records(${items},{${columns.map(quote).join(",")}})`;
    }

    return items;
  }
  if (plain(value)) {
    return `{${Object.entries(value)
      .flatMap(([key, item]) =>
        item === null ? [] : [`[${quote(key)}]=${literal(item)}`],
      )
      .join(",")}}`;
  }

  throw new TypeError("A JSON value holds only objects, arrays, and scalars");
}
