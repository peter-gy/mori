/**
 * Renders the values cells produce as protocol media, types, and previews.
 *
 * Runs in the worker, where the values live. Strings and other primitives show as
 * plain text, rows of plain objects as an HTML table, other plain objects and arrays
 * as JSON, and {@link Html} values as the markup they carry. Instances of classes
 * show as Node's inspection of them.
 *
 * @module
 */
import * as Bundle from "@mori/protocol/Bundle";
import * as Rows from "@mori/relations";
import * as Arrow from "apache-arrow";
import * as Util from "node:util";
import { Predicate, Schema } from "effect";
import * as ArrowRows from "./arrow.ts";
import type * as Messages from "@mori/core/WorkerMessages";

type Media = typeof Messages.Media.Type;

type Json = typeof Schema.Json.Type;
const isArrowTable = Schema.is(Schema.instanceOf(Arrow.Table));

const brand: unique symbol = Symbol("html");
const representations: unique symbol = Symbol("representations");

/** Markup that renders as HTML, made by the `md`, `html`, `svg`, and `chart` helpers. */
export interface Html {
  readonly [brand]: string;
  /** Simpler forms of the same output, such as a chart's SVG, by media type. */
  readonly [representations]: Readonly<Record<string, string>> | undefined;
  readonly toString: () => string;
  readonly [Util.inspect.custom]: () => string;
}

/** An object whose properties a table or chart reads by column name. */
const Row = Schema.Record(Schema.String, Schema.Unknown);

/** A row of a table or chart. */
type Row = typeof Row.Type;

/**
 * Wraps markup so a cell's output, or a template it is interpolated in, renders it.
 * `alternatives` are simpler forms of the same output, such as a chart's SVG, which
 * the cell's output carries beside the HTML.
 */
export const html = (
  markup: string,
  alternatives?: Readonly<Record<string, string>>,
): Html => ({
  [brand]: markup,
  [representations]: alternatives,
  toString: () => markup,
  [Util.inspect.custom]: () =>
    "Html(" + (markup.length > 40 ? markup.slice(0, 40) + "…" : markup) + ")",
});

/** Whether `value` is markup made by {@link html}. */
export const isHtml = (value: unknown): value is Html =>
  Predicate.hasProperty(value, brand) && Predicate.isString(value[brand]);

/** The markup of an {@link Html} value. */
export const markup = (value: Html): string => value[brand];

/** Escapes text for HTML element content and attribute values. */
export const escape = (text: string): string =>
  text.replaceAll(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ??
      char,
  );

/** Whether `value` is an object literal or `Object.create(null)`, not a class instance. */
function isPlain(value: unknown): value is Row {
  if (!Predicate.isObject(value) || isHtml(value)) {
    return false;
  }

  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === null || prototype === Object.prototype;
}

/** The constructor name of an object, or `Object` when it has none. */
function className(value: unknown): string {
  const prototype: unknown = Object.getPrototypeOf(value);

  if (
    Predicate.hasProperty(prototype, "constructor") &&
    Predicate.isFunction(prototype.constructor) &&
    prototype.constructor.name
  ) {
    return prototype.constructor.name;
  }

  return "Object";
}

/** The name clients show as a variable's type. */
export function typeName(value: unknown): string {
  if (value === null) {
    return "null";
  }

  if (isHtml(value)) {
    return "Html";
  }

  if (Array.isArray(value)) {
    return "Array";
  }

  if (Predicate.isFunction(value)) {
    return Function.prototype.toString.call(value).startsWith("class")
      ? "class"
      : "function";
  }

  if (Predicate.isObjectKeyword(value)) {
    return className(value);
  }

  return typeof value;
}

/** A one-line summary of a value, at most 100 characters. */
export function preview(value: unknown): string {
  const text = isHtml(value)
    ? "Html(" + markup(value).length.toLocaleString("en-US") + " characters)"
    : Util.inspect(value, {
        depth: 1,
        breakLength: Number.POSITIVE_INFINITY,
        maxArrayLength: 6,
        maxStringLength: 60,
        compact: true,
      });
  const suffix =
    Array.isArray(value) && value.length > 6
      ? " (" + value.length.toLocaleString("en-US") + " items)"
      : "";

  return text.length + suffix.length > 100
    ? text.slice(0, 99 - suffix.length) + "…" + suffix
    : text + suffix;
}

/** Formats a number for a table cell or chart label. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return String(value);
  }

  return value.toLocaleString("en-US", {
    maximumFractionDigits: Number.isInteger(value) ? 0 : Math.abs(value) >= 100 ? 1 : 3,
  });
}

/** A JSON value standing for `value`, cut off at `depth` levels and 200 items. */
function toJson(value: unknown, depth: number, seen: Set<object>): Json {
  if (value === null || Predicate.isString(value) || Predicate.isBoolean(value)) {
    return value;
  }

  if (Predicate.isNumber(value)) {
    return Number.isFinite(value) ? value : String(value);
  }

  if (Predicate.isBigInt(value) || Predicate.isSymbol(value)) {
    return value.toString();
  }

  if (value === undefined || Predicate.isFunction(value)) {
    return null;
  }

  if (!Predicate.isObjectKeyword(value)) {
    return null;
  }

  if (seen.has(value)) {
    return "[Circular]";
  }

  if (depth === 0) {
    return Array.isArray(value) ? "[Array]" : "[Object]";
  }

  seen.add(value);
  let json: Json;

  if (Array.isArray(value)) {
    json = value.slice(0, 200).map((item: unknown) => toJson(item, depth - 1, seen));
  } else if (Predicate.isDate(value)) {
    json = Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  } else {
    json = Object.fromEntries(
      Object.entries(value)
        .slice(0, 200)
        .map(([key, item]: [string, unknown]) => [key, toJson(item, depth - 1, seen)]),
    );
  }

  seen.delete(value);

  return json;
}

const tableRows = 50;
const tableColumns = 20;
const cellStyle =
  "padding:3px 14px 3px 0;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent);";

function cellText(value: unknown): string {
  if (Predicate.isNumber(value)) {
    return formatNumber(value);
  }

  if (Predicate.isString(value)) {
    return value;
  }

  if (value === null || value === undefined) {
    return "";
  }

  return isHtml(value) ? markup(value) : preview(value);
}

/** Renders rows of plain objects as an HTML table of the first 50 rows. */
function table(rows: ReadonlyArray<Row>): string {
  const columns = [
    ...new Set(rows.slice(0, tableRows).flatMap((row) => Object.keys(row))),
  ];
  const shown = columns.slice(0, tableColumns);
  const numeric = new Set(
    shown.filter((column) =>
      rows
        .slice(0, tableRows)
        .every(
          (row) =>
            row[column] === undefined ||
            row[column] === null ||
            Predicate.isNumber(row[column]),
        ),
    ),
  );
  const align = (column: string) =>
    numeric.has(column) ? "text-align:right;" : "text-align:left;";
  const head = shown
    .map(
      (column) =>
        '<th style="' +
        align(column) +
        "padding:4px 14px 4px 0;border-bottom:1px solid currentColor;font-weight:600" +
        '">' +
        escape(column) +
        "</th>",
    )
    .join("");
  const body = rows
    .slice(0, tableRows)
    .map(
      (row) =>
        "<tr>" +
        shown
          .map((column) => {
            const value = row[column];
            const raw = cellText(value);
            const text =
              raw.length > 1024
                ? escape(raw.slice(0, 1024)) + "…"
                : isHtml(value)
                  ? raw
                  : escape(raw);

            return '<td style="' + cellStyle + align(column) + '">' + text + "</td>";
          })
          .join("") +
        "</tr>",
    )
    .join("");
  const summary =
    rows.length.toLocaleString("en-US") +
    (rows.length === 1 ? " row" : " rows") +
    " × " +
    columns.length.toLocaleString("en-US") +
    (columns.length === 1 ? " column" : " columns") +
    (rows.length > tableRows ? ", showing the first " + tableRows : "") +
    (columns.length > tableColumns ? " and " + tableColumns + " columns" : "");

  return (
    '<div style="font:13px/1.45 system-ui,-apple-system,sans-serif;overflow-x:auto">' +
    '<table style="border-collapse:collapse;font-variant-numeric:tabular-nums">' +
    "<thead><tr>" +
    head +
    "</tr></thead><tbody>" +
    body +
    "</tbody></table>" +
    '<div style="opacity:0.7;font-size:12px;margin-top:6px">' +
    summary +
    "</div></div>"
  );
}

/** Whether `value` is a non-empty array of plain objects, which shows as a table. */
const isRows = (value: unknown): value is ReadonlyArray<Row> =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((row: unknown) => isPlain(row));

/** The media a cell's output value shows as, or null for `undefined`. */
function media(value: unknown): Media | null {
  if (value === undefined) {
    return null;
  }

  if (isHtml(value)) {
    const alternatives = value[representations];
    return alternatives === undefined
      ? { mimetype: "text/html", data: markup(value) }
      : Bundle.make({ "text/html": markup(value), ...alternatives });
  }

  if (Predicate.isString(value)) {
    return { mimetype: "text/plain", data: value };
  }

  if (Array.isArray(value) || isPlain(value)) {
    return {
      mimetype: "application/json",
      data: JSON.stringify(toJson(value, 8, new Set())),
    };
  }

  return {
    mimetype: "text/plain",
    data: Util.inspect(value, { depth: 4, breakLength: 88, maxArrayLength: 100 }),
  };
}

interface Display {
  readonly output: Media | null;
  readonly rows?: Rows.Snapshot;
}

/** Snapshot the displayed value while it still belongs to the evaluating worker. */
export function display(value: unknown): Display {
  const arrow = isArrowTable(value);
  const records = !arrow && isRows(value);
  const output = arrow
    ? {
        mimetype: "text/plain",
        data: `Arrow table with ${value.numRows} rows and ${value.numCols} columns`,
      }
    : records
      ? { mimetype: "text/html", data: table(value) }
      : media(value);
  try {
    const rows =
      arrow && value.numRows <= Rows.maxRows && value.numCols <= Rows.maxColumns
        ? ArrowRows.capture(value)
        : records && value.length <= Rows.maxRows
          ? Rows.fromRecords(value)
          : null;
    return rows && rows.columns.length > 0 ? { output, rows } : { output };
  } catch {
    return { output };
  }
}
