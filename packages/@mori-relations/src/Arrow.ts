/** Read and capture Arrow columns at their native precision. @module */
import * as Arrow from "apache-arrow";
import { Predicate, Schema } from "effect";
import * as Rows from "./Rows.ts";
import * as Text from "./Text.ts";

/** A value of an Arrow column: decimals, dates, times, and bytes as `Text` spells them. */
export type Value =
  | string
  | boolean
  | number
  | bigint
  | null
  | ReadonlyArray<Value>
  | { readonly [name: string]: Value };
type Read = (index: number) => Value;

const isTicks = Schema.is(Schema.instanceOf(BigInt64Array));
const isParts = Schema.is(Schema.instanceOf(Int32Array));
const isArrowData = Schema.is(Schema.instanceOf(Arrow.Data));

/** Reads the values of a column by row, with null for a missing one. */
export function vectorReader(vector: Arrow.Vector): Read {
  const chunks = vector.data.map((data: unknown) => {
    if (!isArrowData(data)) {
      throw new TypeError("Malformed Arrow vector");
    }
    return { length: data.length, read: reader(data) };
  });
  let start = 0;
  let chunk = 0;

  return (index) => {
    if (index < start) {
      start = 0;
      chunk = 0;
    }
    while (chunks[chunk] && index >= start + chunks[chunk].length) {
      start += chunks[chunk].length;
      chunk++;
    }
    return chunks[chunk]?.read(index - start) ?? null;
  };
}

function decimal(value: string, scale: number) {
  if (scale <= 0) {
    return value + "0".repeat(-scale);
  }
  const negative = value.startsWith("-");
  const digits = (negative ? value.slice(1) : value).padStart(scale + 1, "0");
  return (negative ? "-" : "") + digits.slice(0, -scale) + "." + digits.slice(-scale);
}

const units: Record<Arrow.TimeUnit, Text.Unit> = {
  [Arrow.TimeUnit.SECOND]: 1,
  [Arrow.TimeUnit.MILLISECOND]: 1000,
  [Arrow.TimeUnit.MICROSECOND]: 1_000_000,
  [Arrow.TimeUnit.NANOSECOND]: 1_000_000_000,
};

function rawIndex(buffer: unknown, index: number) {
  if (ArrayBuffer.isView(buffer) && Predicate.hasProperty(buffer, index)) {
    const value = buffer[index];
    if (typeof value === "bigint" || typeof value === "number") {
      return value;
    }
  }
  throw new TypeError("Malformed Arrow data");
}

function readData(data: Arrow.Data<Arrow.DataType>): Read {
  const { type } = data;
  const values: unknown = data.values;
  if (Arrow.DataType.isTimestamp(type) && isTicks(values)) {
    // Arrow counts a time without a zone as if its clock showed UTC.
    return (i) => Text.moment(values[i], units[type.unit], Boolean(type.timezone));
  }
  if (Arrow.DataType.isDate(type)) {
    return (i) => {
      const value = rawIndex(values, i);
      const date = new Date(
        type.unit === Arrow.DateUnit.DAY ? Number(value) * 86_400_000 : Number(value),
      );
      if (Number.isNaN(date.getTime())) {
        return String(value);
      }
      return Text.day(date);
    };
  }
  if (Arrow.DataType.isTime(type)) {
    return (i) => Text.time(BigInt(rawIndex(values, i)), units[type.unit]);
  }
  if (Arrow.DataType.isDictionary(type) && data.dictionary) {
    const read = vectorReader(data.dictionary);
    return (i) => read(Number(rawIndex(values, i)));
  }
  if (Arrow.DataType.isStruct(type)) {
    const children = data.children.map(reader);
    const names = type.children.map(({ name }) => name);
    return new Set(names).size === names.length
      ? (i) =>
          Object.fromEntries(names.map((name, column) => [name, children[column](i)]))
      : (i) => children.map((read) => read(i));
  }
  if (Arrow.DataType.isUnion(type)) {
    const children = data.children.map(reader);
    const types: unknown = data.typeIds;
    const offsets: unknown = data.valueOffsets;
    return (i) =>
      children[type.typeIdToChildIndex[Number(rawIndex(types, i))]](
        type.mode === Arrow.UnionMode.Dense ? Number(rawIndex(offsets, i)) : i,
      );
  }
  if (
    Arrow.DataType.isList(type) ||
    Arrow.DataType.isLargeList(type) ||
    Arrow.DataType.isFixedSizeList(type) ||
    Arrow.DataType.isMap(type)
  ) {
    const read = reader(data.children[0]);
    const offsets: unknown = data.valueOffsets;
    return (i) => {
      const start = Arrow.DataType.isFixedSizeList(type)
        ? i * type.listSize
        : Number(rawIndex(offsets, i));
      const end = Arrow.DataType.isFixedSizeList(type)
        ? start + type.listSize
        : Number(rawIndex(offsets, i + 1));
      if (end - start > Rows.maxRows) {
        throw new RangeError("Arrow list exceeds the in-memory row limit");
      }
      return Array.from({ length: end - start }, (_, index) => read(start + index));
    };
  }
  const vector = Arrow.makeVector(data);
  if (Arrow.DataType.isDecimal(type)) {
    return (i) => decimal(String(vector.get(i)), type.scale);
  }
  const isSingle =
    Arrow.DataType.isFloat(type) && type.precision !== Arrow.Precision.DOUBLE;
  return (i) => {
    const value: unknown = vector.get(i);
    if (isSingle && typeof value === "number") {
      return Text.single(value);
    }
    if (Predicate.isUint8Array(value)) {
      return Rows.cell(value);
    }
    if (isParts(value)) {
      return Array.from(value);
    }
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      typeof value === "number" ||
      typeof value === "bigint"
    ) {
      return value;
    }
    throw new TypeError("Unsupported Arrow scalar");
  };
}

function reader(data: Arrow.Data<Arrow.DataType>): Read {
  const read = readData(data);
  return (i) => (data.getValid(i) ? read(i) : null);
}

/** Captures the rows of a table for display and queries. */
export function capture(table: Arrow.Table<Arrow.TypeMap>): Rows.Snapshot {
  const columns = table.schema.fields.map((field) => ({
    name: field.name,
    type: String(field.type),
  }));
  const readers = columns.map((_, column) => {
    const vector = table.getChildAt<Arrow.DataType>(column);
    return vector ? vectorReader(vector) : () => null;
  });
  return Rows.fromCells(columns, table.numRows, (row, column) => readers[column](row));
}
