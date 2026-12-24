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
import * as ArrowRows from "@mori/relations/Arrow";
import { renderTable, unviewed } from "@mori/relations/Html";
import * as Text from "@mori/relations/Text";
import * as Arrow from "apache-arrow";
import * as Util from "node:util";
import { Predicate, Schema } from "effect";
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

/** The items of a list or fields of an object that its JSON shows. */
const shownItems = 200;

/** Says how many of `count` items the JSON leaves out, or nothing when it shows all. */
const left = (count: number) =>
  count > shownItems ? [`… ${(count - shownItems).toLocaleString("en-US")} more`] : [];

/**
 * A JSON value standing for `value`, cut off at `depth` levels and {@link shownItems}
 * items, with a last item that says how many it leaves out.
 */
function toJson(value: unknown, depth: number, seen: Set<object>): Json {
  if (value === null || Predicate.isString(value) || Predicate.isBoolean(value)) {
    return value;
  }

  const special = Text.special(value);

  if (special !== undefined) {
    return special;
  }

  if (Predicate.isNumber(value) || Predicate.isBigInt(value)) {
    return Number(value);
  }

  if (Predicate.isSymbol(value)) {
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
    json = [
      ...value
        .slice(0, shownItems)
        .map((item: unknown) => toJson(item, depth - 1, seen)),
      ...left(value.length),
    ];
  } else {
    const entries = Object.entries(value);
    const fields: ReadonlyArray<readonly [string, Json]> = [
      ...entries
        .slice(0, shownItems)
        .map(
          ([key, item]: [string, unknown]) =>
            [key, toJson(item, depth - 1, seen)] as const,
        ),
      ...left(entries.length).map((text) => ["…", text] as const),
    ];
    json = Object.fromEntries(fields);
  }

  seen.delete(value);

  return json;
}

/** Shows markup as markup, and values that JSON has no form for as a cell shows them. */
const formatJsCell = (value: unknown) =>
  isHtml(value)
    ? { text: markup(value), html: true }
    : Predicate.isObjectKeyword(value) &&
        !Array.isArray(value) &&
        !isPlain(value) &&
        Text.special(value) === undefined
      ? { text: preview(value) }
      : undefined;

/** Renders rows of plain objects as an HTML table of the first 50 rows. */
const table = (rows: ReadonlyArray<Row>): string =>
  renderTable(rows, { formatCell: formatJsCell });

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
  if (!arrow && !records) {
    return { output };
  }

  try {
    const rows = arrow ? ArrowRows.capture(value) : Rows.fromRecords(value);

    return rows.columns.length > 0 ? { output, rows } : { output };
  } catch (error) {
    return { output: output && unviewed(output, error) };
  }
}
