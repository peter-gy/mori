/** How the relation table reads a column's type and displays its values. @module */
import type * as Relations from "@mori/protocol/Relations";
import * as Json from "@mori/relations/Json";
import { Schema } from "effect";

export const Kind = Schema.Literals([
  "integer",
  "decimal",
  "float",
  "boolean",
  "date",
  "time",
  "text",
]);
export type Kind = typeof Kind.Type;

/**
 * The kind of a host type name: a SQL type such as `BIGINT`, `DECIMAL(38,2)` or
 * `TIMESTAMP WITH TIME ZONE`, an Arrow type such as `Float64`, `Date32<DAY>` or
 * `Dictionary<Int32, Utf8>`, or a value kind such as `number`, `integer`,
 * `string` or `datetime` from the JavaScript, Lua, Malloy and Python hosts.
 */
export function columnKind(type: string): Kind {
  const name = type.startsWith("Dictionary<")
    ? type.slice(type.indexOf(", ") + 2, -1)
    : type;
  if (/^BOOL(?:EAN)?$/i.test(name)) {
    return "boolean";
  }
  if (/^(?:U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER|[0-9]+)?|LONG)$/i.test(name)) {
    return "integer";
  }
  if (/^(?:NUMERIC|DECIMAL)(?:$|[\s([0-9])/i.test(name)) {
    return "decimal";
  }
  // `number` is a JavaScript, Lua, Malloy or Python number: a double.
  if (/^(?:REAL|DOUBLE|FLOAT|NUMBER)(?:$|[\s(0-9])/i.test(name)) {
    return "float";
  }
  if (/^DATE(?:$|[0-9]+<)/i.test(name)) {
    return "date";
  }
  if (/^(?:TIMESTAMP|DATETIME|TIME)/i.test(name)) {
    return "time";
  }
  return "text";
}

export const numeric = (kind: Kind) =>
  kind === "integer" || kind === "decimal" || kind === "float";

/** The short cue drawn before a column's name. Dates and times draw an icon instead. */
export const glyphs: Record<Kind, string> = {
  integer: "123",
  decimal: "1.2",
  float: "1.2",
  boolean: "T/F",
  date: "",
  time: "",
  text: "Aa",
};

/** Names whose integers read as labels, where digit grouping would mislead. */
const identifier = /(?:^|_)(?:id|key|year|yr|zip|code|number|no)$|^id[A-Z_]?/i;

/** Whether a column's integers read as labels, such as `order_id` or `year`. */
export const labelled = (name: string) => identifier.test(name);

const integerPattern = /^([+-]?)(\d+)$/;
const decimalPattern = /^([+-]?)(\d+)(\.\d+)?$/;

function group(digits: string) {
  return digits.replaceAll(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const floats = {
  large: new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }),
  unit: new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 }),
  small: new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 }),
};

function float(value: string) {
  const number = Number(value);
  if (!Number.isFinite(number) || value.trim() === "") {
    return value;
  }
  const size = Math.abs(number);
  if (size !== 0 && (size >= 1e15 || size < 1e-6)) {
    return number.toExponential(3);
  }
  return (size >= 100 ? floats.large : size >= 1 ? floats.unit : floats.small).format(
    number,
  );
}

export type Display = {
  /** The text drawn in the cell. */
  readonly text: string;
  /** A muted suffix, such as a midnight time after a date. */
  readonly muted?: string;
  /** How the value is styled: `null`, `empty`, a boolean, or plain. */
  readonly tone?: "null" | "empty" | "true" | "false";
};

/**
 * The day an ISO date or timestamp starts with, or undefined for other text, such as
 * `infinity` or a year past 9999.
 */
export const dayOf = (text: string) =>
  /^(\d{4}-\d{2}-\d{2})(?:$|[ T]\d)/.exec(text)?.[1];

/** A cell's text for display. Copy, export and filters keep the original value. */
export function display(cell: string | null, kind: Kind, name: string): Display {
  if (cell === null) {
    return { text: "null", tone: "null" };
  }
  if (cell === "") {
    return { text: '""', tone: "empty" };
  }
  const line = cell.replaceAll(/\r\n?|\n/g, "↵");
  if (kind === "integer" && !labelled(name)) {
    const match = integerPattern.exec(line);
    return { text: match ? match[1] + group(match[2]) : line };
  }
  if (kind === "decimal") {
    const match = decimalPattern.exec(line);
    return { text: match ? match[1] + group(match[2]) + (match[3] ?? "") : line };
  }
  if (kind === "boolean" && (line === "true" || line === "false")) {
    return { text: line, tone: line };
  }
  if (kind === "float") {
    return { text: float(line) };
  }
  if (kind === "date") {
    return { text: dayOf(line) ?? line };
  }
  if (kind === "time") {
    const split = /^(\d{4}-\d{2}-\d{2})([ T].*)$/.exec(line);
    return split ? { text: split[1], muted: split[2] } : { text: line };
  }
  return { text: line };
}

/** A summary value, such as a profile's min, displayed like the column's cells. */
export const summaryValue = (value: string | null, kind: Kind, name: string) => {
  const shown = display(value, kind, name);
  return shown.muted && !/^[ T]00:00(?::00(?:\.0+)?)?$/.test(shown.muted)
    ? shown.text + shown.muted
    : shown.text;
};

const counts = new Intl.NumberFormat("en-US");

export const count = (value: number) => counts.format(value);

const rules = new Intl.PluralRules("en-US");

/** `1 row`, `12 rows`. */
export const plural = (value: number, one: string, other = one + "s") =>
  `${count(value)} ${rules.select(value) === "one" ? one : other}`;

/** Unique labels for columns whose names repeat or are empty. */
export function columnLabels(columns: ReadonlyArray<Relations.Column>) {
  const names = new Map<string, number>();
  for (const { name } of columns) {
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return columns.map(({ name }, index) =>
    name === ""
      ? `Column ${index + 1}`
      : (names.get(name) ?? 0) > 1
        ? `${name} (${index + 1})`
        : name,
  );
}

/**
 * A value with its line breaks and JSON layout, for the row inspector. Numbers keep the
 * digits the value has, since a JavaScript number would round a large id.
 */
export function fullValue(cell: string | null) {
  if (cell === null) {
    return null;
  }
  const trimmed = cell.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return Json.pretty(cell);
    } catch {
      return cell;
    }
  }
  return cell;
}

const midnight = /^\d{4}-\d{2}-\d{2}[ T]00:00(?::00(?:\.0+)?)?(?:Z|[+-]00(?::?00)?)?$/;

/** The widest a column fits itself to, in `ch`. A drag on its header edge goes further. */
const fittedWidth = 28;

/** The width in `ch` that shows a column's header and the widest of `cells`, up to `limit`. */
export function fit(
  cells: ReadonlyArray<string | null>,
  kind: Kind,
  label: string,
  limit: number,
) {
  const longest = cells.reduce((max, cell) => {
    const shown = display(cell, kind, label);
    return Math.max(max, shown.text.length + (shown.muted?.length ?? 0));
  }, 0);
  const minimum = kind === "date" ? 10 : 6;
  // The header holds the glyph, a sort arrow and the column panel's chevron beside the name.
  const header = label.length + 8;
  return Math.min(limit, Math.max(minimum, header, longest + 1));
}

/**
 * How each column displays, from its type, its header, and the values first loaded:
 * its width in `ch`, and its kind. A timestamp column whose loaded values all fall at
 * midnight reads as dates, and a `number` column whose loaded values are all whole
 * reads as integers. Measured once, so columns stay put as rows scroll.
 */
export function columnLayout(
  columns: ReadonlyArray<Relations.Column>,
  labels: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string | null>>,
  projection: ReadonlyArray<number>,
) {
  const layout = columns.map(({ type }, column) => {
    const position = projection.indexOf(column);
    const cells = position === -1 ? [] : rows.map((row) => row[position] ?? null);
    const values = cells.filter((cell) => cell !== null);
    const typed = columnKind(type);
    const kind: Kind =
      values.length === 0
        ? typed
        : typed === "time" && values.every((cell) => midnight.test(cell))
          ? "date"
          : /^number$/i.test(type) && values.every((cell) => integerPattern.test(cell))
            ? "integer"
            : typed;
    return { kind, width: fit(cells, kind, labels[column], fittedWidth) };
  });
  return {
    widths: layout.map(({ width }) => width),
    kinds: layout.map(({ kind }) => kind),
  };
}

/** The most rows a grid shows whole, where every value is in view. */
const shownWhole = 11;

/** Whether a table of `rows` rows draws its columns' distributions, null when unknown. */
export const distributed = (rows: number | null) => rows === null || rows > shownWhole;

/** The width of a table whose columns are `widths` wide, with row numbers of `digits`. */
export const tableWidth = (widths: ReadonlyArray<number>, digits: number) =>
  `calc(${widths.reduce((sum, width) => sum + width + 2, digits)}ch + 18px)`;
