/**
 * Captures immutable rows for a retained output or an inline data resource.
 *
 * A {@link Snapshot} keeps each column's values together. Numbers stay numbers and get
 * their text when somebody reads them, so a table of a million rows costs about what its
 * values take, crosses from a worker without a copy, and sorts without parsing text.
 *
 * @module
 */
import * as Relations from "@mori/protocol/Relations";
import { Predicate, Schema } from "effect";
import * as Text from "./Text.ts";

type Cell = string | null;

/** A column of numbers. */
export interface Numbers {
  readonly kind: "numbers";
  readonly values: Float64Array<ArrayBuffer>;
  /** 1 for each row without a value, or null when every row has one. */
  readonly missing: Uint8Array<ArrayBuffer> | null;
}

/** A column of strings. */
interface Texts {
  readonly kind: "texts";
  readonly values: ReadonlyArray<Cell>;
}

/** A column of any other values, as their display text beside their JSON. */
interface Spelled {
  readonly kind: "spelled";
  readonly values: ReadonlyArray<Cell>;
  /** The JSON of each value, or null when the text of every value is its JSON. */
  readonly json: ReadonlyArray<Cell> | null;
}

/** The values of one column. */
export type Values = Numbers | Texts | Spelled;

/** A table's columns with their values. */
export interface Snapshot {
  readonly columns: ReadonlyArray<Relations.Column>;
  readonly rows: number;
  /** The values of each column, one for each row. */
  readonly values: ReadonlyArray<Values>;
}

const isColumns = Schema.is(Schema.Array(Relations.Column));
const isFloats = Schema.is(Schema.instanceOf(Float64Array));
const isCells = (value: unknown, rows: number): value is ReadonlyArray<Cell> =>
  Array.isArray(value) &&
  value.length === rows &&
  value.every((cell) => cell === null || typeof cell === "string");

function isValues(value: unknown, rows: number): value is Values {
  if (!Predicate.isObject(value)) {
    return false;
  }
  switch (value.kind) {
    case "numbers":
      return (
        isFloats(value.values) &&
        value.values.length === rows &&
        (value.missing === null ||
          (Predicate.isUint8Array(value.missing) && value.missing.length === rows))
      );
    case "texts":
      return isCells(value.values, rows);
    case "spelled":
      return (
        isCells(value.values, rows) &&
        (value.json === null || isCells(value.json, rows))
      );
    default:
      return false;
  }
}

/** The snapshots found whole, since a union of messages asks about one for each member. */
const whole = new WeakSet<object>();

/** Decodes a snapshot another thread sent, whose columns must all hold every row. */
export const Snapshot = Schema.declare((value: unknown): value is Snapshot => {
  if (!Predicate.isObject(value)) {
    return false;
  }
  if (whole.has(value)) {
    return true;
  }
  const { columns, rows, values } = value;
  const isWhole =
    typeof rows === "number" &&
    isColumns(columns) &&
    Array.isArray(values) &&
    values.length === columns.length &&
    values.every((column: unknown) => isValues(column, rows));

  if (isWhole) {
    whole.add(value);
  }

  return isWhole;
});

export const maxRows = 1_000_000;
export const maxColumns = 2048;
const maxBytes = 128 * 1024 * 1024;
const maxCellBytes = 1024 * 1024;
/** What a value takes beside its text. */
const valueBytes = 8;

const tooLarge = "The table takes more than 128 MiB";

/** Why no snapshot can hold a table of this shape, or undefined when one may. */
export const refusal = (rows: number, columns: number): string | undefined =>
  rows > maxRows
    ? "The table has more than 1,000,000 rows"
    : columns > maxColumns
      ? "The table has more than 2,048 columns"
      : rows * columns * valueBytes > maxBytes
        ? tooLarge
        : undefined;

function admit(rows: number, columns: number) {
  const reason = refusal(rows, columns);

  if (reason !== undefined) {
    throw new RangeError(reason);
  }
}

/** About how many bytes of memory a snapshot takes. */
export const sizeOf = ({ values }: Snapshot): number =>
  values.reduce(
    (total, column) =>
      total +
      (column.kind === "numbers"
        ? column.values.byteLength + (column.missing?.byteLength ?? 0)
        : textSize(column.values) +
          (column.kind === "spelled" ? textSize(column.json ?? []) : 0)),
    0,
  );

const textSize = (cells: ReadonlyArray<Cell>) =>
  cells.reduce((size, cell) => size + valueBytes + (cell?.length ?? 0), 0);

/** The buffers a snapshot can hand to another thread without copying them. */
export const buffers = ({ values }: Snapshot): Array<ArrayBuffer> =>
  values.flatMap((column) =>
    column.kind === "numbers"
      ? [
          column.values.buffer,
          ...(column.missing === null ? [] : [column.missing.buffer]),
        ]
      : [],
  );

/** The display text of a column's value in `row`, or null for a missing one. */
export const textAt = (column: Values, row: number): Cell =>
  column.kind === "numbers"
    ? column.missing?.[row] === 1
      ? null
      : Text.number(column.values[row])
    : column.values[row];

/** The JSON of a column's value in `row`, or null for a missing one. */
export function jsonAt(column: Values, row: number): Cell {
  switch (column.kind) {
    case "numbers":
      return column.missing?.[row] === 1 ? null : jsonCell(column.values[row]);
    case "texts": {
      const text = column.values[row];

      return text === null ? null : JSON.stringify(text);
    }
    case "spelled":
      return (column.json ?? column.values)[row];
  }
}

const RecordShape = Schema.Record(Schema.String, Schema.Unknown);
export type RecordRow = typeof RecordShape.Type;

/** Counts what a table's texts take, and refuses one that takes too much. */
class Budget {
  #bytes: number;

  constructor(cells: number) {
    this.#bytes = cells * valueBytes;
  }

  add(text: Cell) {
    if (text === null) {
      return;
    }
    if (text.length > maxCellBytes) {
      throw new RangeError("Table value exceeds 1 MiB");
    }
    this.#bytes += text.length;
    if (this.#bytes > maxBytes) {
      throw new RangeError(tooLarge);
    }
  }
}

/**
 * The number that holds a value whole, with its text and its JSON, or undefined. An
 * integer beyond ±(2⁵³ − 1) is spelled, since its JSON says that it is exact.
 */
function exact(value: unknown): number | undefined {
  if (typeof value === "number") {
    return value;
  }
  const text = isNumberText(value)
    ? value.text
    : typeof value === "bigint"
      ? String(value)
      : undefined;
  const number = Number(text);

  return text !== undefined &&
    Text.number(number) === text &&
    (!Number.isInteger(number) || Number.isSafeInteger(number))
    ? number
    : undefined;
}

/** The type of a column that holds a value of type `found` beside those of type `type`. */
const joined = (type: string, found: string) =>
  found === "null" || found === type ? type : type === "null" ? found : "mixed";

/**
 * Collects the values of one column in the form that holds them, which begins as numbers
 * and gives way at the first value of another kind.
 */
function collect<A>(length: number, budget: Budget, read: (row: number) => A) {
  const numbers = new Float64Array(length);
  let missing: Uint8Array<ArrayBuffer> | null = null;
  let type = "null";
  let row = 0;

  for (; row < length; row++) {
    const value = read(row);

    if (typeof value === "number") {
      numbers[row] = value;
      type = type === "number" ? type : joined(type, "number");
    } else if (value === null || value === undefined) {
      missing ??= new Uint8Array(length);
      missing[row] = 1;
    } else {
      const number = exact(value);

      if (number === undefined) {
        break;
      }
      numbers[row] = number;
      type = joined(type, kind(value));
    }
  }
  const before: Numbers = { kind: "numbers", values: numbers, missing };

  if (row === length) {
    return { type, values: before };
  }
  const texts = Array.from({ length: row }, (_, i) => textAt(before, i));
  let json =
    type === "null" ? null : Array.from({ length: row }, (_, i) => jsonAt(before, i));

  for (; row < length; row++) {
    const value = read(row);
    const text = cell(value);

    budget.add(text);
    if (typeof value !== "string" && text !== null) {
      json ??= texts.map((held) => (held === null ? null : JSON.stringify(held)));
    }
    texts.push(text);
    if (json !== null) {
      const token = jsonCell(value);

      if (token !== text) {
        budget.add(token);
      }
      json.push(token);
    }
    type = joined(type, kind(value));
  }
  const values: Values =
    json === null
      ? { kind: "texts", values: texts }
      : {
          kind: "spelled",
          values: texts,
          json: json.every((token, i) => token === texts[i]) ? null : json,
        };

  return { type, values };
}

/** A JSON number's original token, before conversion to a JavaScript number. */
export class NumberText {
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}

/** Whether a value is a {@link NumberText}. */
export const isNumberText = Schema.is(Schema.instanceOf(NumberText));

/** Whether every entry is a record whose own enumerable fields are the table columns. */
export function isRecordArray(value: unknown): value is ReadonlyArray<RecordRow> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item: unknown) => {
      if (!Predicate.isObject(item)) {
        return false;
      }
      const prototype: unknown = Object.getPrototypeOf(item);
      return prototype === null || prototype === Object.prototype;
    })
  );
}

function kind(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (isNumberText(value)) {
    return "number";
  }
  if (Predicate.isDate(value)) {
    return "datetime";
  }
  if (Predicate.isUint8Array(value)) {
    return "binary";
  }
  switch (typeof value) {
    case "number":
      return "number";
    case "bigint":
      return "integer";
    case "boolean":
      return "boolean";
    case "string":
      return "string";
    default:
      return "json";
  }
}

/** The date or other value a JSON replacer was called for, before `toJSON` spelled it. */
const original = <A>(holder: unknown, key: string, field: A) =>
  typeof field === "string" && Predicate.hasProperty(holder, key) ? holder[key] : field;

/** The text of a value, as `Text` spells it, or null for a missing one. */
export function cell(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (isNumberText(value)) {
    return value.text;
  }
  if (Predicate.isUint8Array(value) && value.length > maxCellBytes / 2) {
    throw new RangeError("Table value exceeds 1 MiB");
  }
  const special = Text.special(value);
  if (special !== undefined) {
    return special;
  }
  if (typeof value === "object") {
    return (
      JSON.stringify(value, function (this: unknown, key, field: unknown) {
        const held = original(this, key, field);
        const text = Text.special(held);
        if (text !== undefined) {
          return text;
        }
        if (typeof held === "bigint") {
          return Number(held);
        }
        return isNumberText(held) ? JSON.rawJSON(held.text) : field;
      }) ?? null
    );
  }
  return typeof value === "number" ? Text.number(value) : String(value);
}

/** Bytes in hexadecimal, which typed JSON marks as bytes beside them. */
const hex = (value: Uint8Array) => Text.bytes(value).slice(2);

/** Encode a value before its native type is flattened into display text. */
export function jsonCell(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (Predicate.isUint8Array(value)) {
    return JSON.stringify({ $mori: "bytes", value: hex(value) });
  }
  return (
    JSON.stringify(value, function (this: unknown, key, written: unknown) {
      const field = original(this, key, written);
      if (Predicate.isDate(field)) {
        return Text.instant(field);
      }
      if (isNumberText(field)) {
        const token = field.text;
        if (/^-?\d+$/.test(token) && !Number.isSafeInteger(Number(token))) {
          return { $mori: "integer", value: token };
        }
        return JSON.rawJSON(token);
      }
      if (typeof field === "bigint") {
        const number = Number(field);
        return Number.isSafeInteger(number)
          ? number
          : { $mori: "integer", value: String(field) };
      }
      if (typeof field === "number") {
        if (!Number.isFinite(field)) {
          return { $mori: "float", value: String(field) };
        }
        if (Object.is(field, -0)) {
          return JSON.rawJSON("-0");
        }
      }
      if (Predicate.isUint8Array(field)) {
        return { $mori: "bytes", value: hex(field) };
      }
      if (Predicate.isObject(field) && Object.hasOwn(field, "$mori")) {
        return { $mori: "object", value: Object.entries(field) };
      }
      return field;
    }) ?? null
  );
}

/** Capture a positional table, preserving supplied names, types, and ordinal order. */
export function fromCells<A>(
  columns: ReadonlyArray<Relations.Column>,
  length: number,
  read: (row: number, column: number) => A,
): Snapshot {
  admit(length, columns.length);
  const budget = new Budget(length * columns.length);
  for (const { name, type } of columns) {
    budget.add(name);
    budget.add(type);
  }

  return {
    columns,
    rows: length,
    values: columns.map(
      (_, column) => collect(length, budget, (row) => read(row, column)).values,
    ),
  };
}

/** A column an engine holds: its values one by one, or numbers it already keeps together. */
export interface Column {
  readonly name: string;
  readonly values: ReadonlyArray<unknown> | Numbers;
}

/** Snapshot whole columns of `length` rows, whose names may repeat. */
export function fromColumns(columns: ReadonlyArray<Column>, length: number): Snapshot {
  return capture(
    columns.map(({ name, values }) => ({
      name,
      values: "kind" in values ? values : (row: number) => values[row],
    })),
    length,
  );
}

/** Snapshot every named field, including columns introduced after the first record. */
export function fromRecords(records: ReadonlyArray<RecordRow>): Snapshot {
  const names = new Set<string>();

  for (const record of records) {
    for (const name of Object.keys(record)) {
      names.add(name);
    }
  }

  return capture(
    Array.from(names, (name) => ({
      name,
      values: (row: number) =>
        Object.hasOwn(records[row], name) ? records[row][name] : null,
    })),
    records.length,
  );
}

function capture<A>(
  columns: ReadonlyArray<{
    readonly name: string;
    readonly values: Numbers | ((row: number) => A);
  }>,
  length: number,
): Snapshot {
  admit(length, columns.length);
  const budget = new Budget(length * columns.length);
  const captured = columns.map(({ name, values }) => {
    budget.add(name);

    return {
      name,
      ...(typeof values === "function"
        ? collect(length, budget, values)
        : { type: "number", values }),
    };
  });

  return {
    columns: captured.map(({ name, type }) => ({ name, type })),
    rows: length,
    values: captured.map(({ values }) => values),
  };
}
