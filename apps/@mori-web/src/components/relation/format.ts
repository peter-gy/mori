/** How the relation table reads a column's type and displays its values. @module */
import type * as Relations from "@mori/protocol/Relations";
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

/** The kind of a host type name, such as `BIGINT`, `DECIMAL(38,2)` or `VARCHAR`. */
export function columnKind(type: string): Kind {
  if (/^BOOL(?:EAN)?$/i.test(type)) {
    return "boolean";
  }
  if (/^(?:U?(?:TINY|SMALL|BIG|HUGE)?INT(?:EGER|[0-9]+)?|LONG)$/i.test(type)) {
    return "integer";
  }
  if (/^(?:NUMERIC|NUMBER|DECIMAL)(?:$|[\s(0-9])/i.test(type)) {
    return "decimal";
  }
  if (/^(?:REAL|DOUBLE|FLOAT)(?:$|[\s(0-9])/i.test(type)) {
    return "float";
  }
  if (/^DATE$/i.test(type)) {
    return "date";
  }
  if (/^(?:TIMESTAMP|DATETIME|TIME)/i.test(type)) {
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

/** A cell's text for display. Copy, export and filters keep the original value. */
export function display(cell: string | null, kind: Kind, name: string): Display {
  if (cell === null) {
    return { text: "null", tone: "null" };
  }
  if (cell === "") {
    return { text: '""', tone: "empty" };
  }
  const line = cell.replaceAll(/\r\n?|\n/g, "↵");
  if (kind === "integer" && !identifier.test(name)) {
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
    return { text: line.slice(0, 10) };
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

/** A value with its line breaks and JSON layout, for the row inspector. */
export function fullValue(cell: string | null) {
  if (cell === null) {
    return null;
  }
  const trimmed = cell.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(JSON.parse(cell), null, 2);
    } catch {
      return cell;
    }
  }
  return cell;
}

const midnight = /^\d{4}-\d{2}-\d{2}[ T]00:00(?::00(?:\.0+)?)?(?:Z|[+-]00(?::?00)?)?$/;

/**
 * How each column displays, from its type, its header, and the values first loaded:
 * its width in `ch`, and its kind, where a timestamp column whose loaded values all
 * fall at midnight reads as dates. Measured once, so columns stay put as rows scroll.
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
    const typed = columnKind(type);
    const kind: Kind =
      typed === "time" &&
      cells.some((cell) => cell !== null) &&
      cells.every((cell) => cell === null || midnight.test(cell))
        ? "date"
        : typed;
    const longest = cells.reduce((max, cell) => {
      const shown = display(cell, kind, labels[column]);
      return Math.max(max, shown.text.length + (shown.muted?.length ?? 0));
    }, 0);
    const minimum = kind === "date" ? 10 : 6;
    // The header holds the glyph and a sort arrow beside the name.
    const header = labels[column].length + 5;
    return { kind, width: Math.min(28, Math.max(minimum, header, longest + 1)) };
  });
  return {
    widths: layout.map(({ width }) => width),
    kinds: layout.map(({ kind }) => kind),
  };
}
