/** Capture immutable rows for a retained output or an inline data resource. @module */
import * as Relations from "@mori/protocol/Relations";
import { Predicate, Schema } from "effect";
import * as Text from "./Text.ts";

const Cell = Schema.NullOr(Schema.String);
export const Snapshot = Schema.Struct({
  columns: Schema.Array(Relations.Column),
  data: Schema.Array(Schema.Array(Cell)),
  // Null entries reuse display text for strings and null cells.
  json: Schema.optionalKey(Schema.Array(Schema.Array(Cell))),
});
export type Snapshot = typeof Snapshot.Type;

export const maxRows = 1_000_000;
export const maxColumns = 2048;
const maxCells = 2_000_000;
const maxBytes = 32 * 1024 * 1024;
const maxCellBytes = 1024 * 1024;
const encoder = new TextEncoder();

const RecordShape = Schema.Record(Schema.String, Schema.Unknown);
export type RecordRow = typeof RecordShape.Type;

class Budget {
  #bytes = 0;

  add(value: string | null) {
    if (value === null) {
      return;
    }
    if (value.length > maxCellBytes) {
      throw new RangeError("Table value exceeds 1 MiB");
    }
    const size = encoder.encode(value).length;
    this.#bytes += size;
    if (size > maxCellBytes) {
      throw new RangeError("Table value exceeds 1 MiB");
    }
    if (this.#bytes > maxBytes) {
      throw new RangeError("Table text exceeds 32 MiB");
    }
  }
}

function dimensions(rows: number, columns: number) {
  if (rows > maxRows || columns > maxColumns || rows * columns > maxCells) {
    throw new RangeError("Table exceeds the in-memory row or column limit");
  }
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
  dimensions(length, columns.length);
  const budget = new Budget();
  for (const { name, type } of columns) {
    budget.add(name);
    budget.add(type);
  }
  const jsonBudget = new Budget();
  const data: Array<Array<string | null>> = [];
  const json: Array<Array<string | null>> = [];
  for (let row = 0; row < length; row++) {
    const displayed: Array<string | null> = [];
    const encoded: Array<string | null> = [];
    for (let column = 0; column < columns.length; column++) {
      const value = read(row, column);
      const text = cell(value);
      const token = typeof value === "string" ? null : jsonCell(value);
      budget.add(text);
      jsonBudget.add(token);
      displayed.push(text);
      encoded.push(token);
    }
    data.push(displayed);
    json.push(encoded);
  }
  return { columns, data, json };
}

/** Snapshot every named field, including columns introduced after the first record. */
export function fromRecords(records: ReadonlyArray<RecordRow>): Snapshot {
  dimensions(records.length, 0);
  const budget = new Budget();
  const columns: Array<Relations.Column> = [];
  const index = new Map<string, number>();
  const data: Array<Array<string | null>> = [];
  const json: Array<Array<string | null>> = [];
  const jsonBudget = new Budget();
  for (const record of records) {
    const row: Array<string | null> = [];
    const encoded: Array<string | null> = [];
    for (const [name, value] of Object.entries(record)) {
      const type = kind(value);
      let at = index.get(name);
      if (at === undefined) {
        dimensions(records.length, columns.length + 1);
        budget.add(name);
        at = columns.length;
        columns.push({ name, type });
        index.set(name, at);
      } else if (type !== "null" && columns[at].type !== type) {
        columns[at] = { name, type: columns[at].type === "null" ? type : "mixed" };
      }
      const shown = cell(value);
      budget.add(shown);
      row[at] = shown;
      encoded[at] = typeof value === "string" ? null : jsonCell(value);
      jsonBudget.add(encoded[at]);
    }
    data.push(row);
    json.push(encoded);
  }
  for (let row = 0; row < data.length; row++) {
    for (let i = 0; i < columns.length; i++) {
      data[row][i] ??= null;
      json[row][i] ??= null;
    }
  }
  return { columns, data, json };
}
