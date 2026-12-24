/** Writes SQL rows and JavaScript records as bounded Arrow IPC streams, and captures
 * a value as Arrow when it holds records and as JSON otherwise.
 * @module
 */
import * as Arrow from "apache-arrow";
import * as Transfer from "./Transfer.ts";
import { Predicate, Result, Schema } from "effect";
import { accepts, arrowLimit, json } from "./Value.ts";
import type { Capture, ReadResult } from "./Value.ts";

type ColumnType = keyof typeof types | Arrow.DataType;
export interface Column {
  readonly name: string;
  readonly type?: ColumnType | undefined;
}

function classify(value: unknown): keyof typeof types {
  if (value === null) {
    return "null";
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return "float";
  }
  if (typeof value === "bigint" && BigInt.asIntN(64, value) === value) {
    return "integer";
  }
  if (typeof value === "string") {
    return "text";
  }
  if (typeof value === "boolean") {
    return "boolean";
  }
  if (Predicate.isUint8Array(value)) {
    return "binary";
  }
  throw new Error("Cast the column to a string or a finite numeric type");
}

const types = {
  integer: new Arrow.Int64(),
  float: new Arrow.Float64(),
  text: new Arrow.Utf8(),
  boolean: new Arrow.Bool(),
  binary: new Arrow.Binary(),
  null: new Arrow.Null(),
};

class Writer extends Arrow.RecordBatchStreamWriter {
  readonly chunks: Array<Uint8Array> = [];
  readonly limit: number;
  bytes = 0;

  constructor(limit: number) {
    super();
    this.limit = limit;
  }
  protected override _write(
    chunk: Parameters<Arrow.RecordBatchStreamWriter["_write"]>[0],
  ): this {
    if (!this._started) {
      return this;
    }
    if (!ArrayBuffer.isView(chunk)) {
      throw new TypeError("Expected an Arrow IPC buffer");
    }
    this.bytes += chunk.byteLength;
    if (this.bytes > this.limit) {
      throw new Error("Arrow value exceeds the " + this.limit + " byte limit");
    }
    const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    for (let offset = 0; offset < bytes.length; offset += 65_536) {
      this.chunks.push(bytes.subarray(offset, offset + 65_536));
    }
    this._position += chunk.byteLength;
    return this;
  }
}

const isList = (type: Arrow.DataType): type is Arrow.List<Arrow.DataType> =>
  Arrow.DataType.isList(type);

// Arrow's timestamp builder takes floating-point milliseconds, including in children.
function columnData(
  name: string,
  type: Arrow.DataType,
  values: Array<unknown>,
): Arrow.Data {
  if (
    !Arrow.DataType.isTimestamp(type) &&
    !isList(type) &&
    !Arrow.DataType.isStruct(type)
  ) {
    return Arrow.vectorFromArray(values, type).data[0];
  }
  const nullBitmap = new Uint8Array(Math.ceil(values.length / 8));
  let nullCount = 0;
  for (const [i, value] of values.entries()) {
    if (value === null) {
      nullCount++;
    } else {
      nullBitmap[i >> 3] |= 1 << (i % 8);
    }
  }
  const validity = { length: values.length, nullBitmap, nullCount };
  if (Arrow.DataType.isTimestamp(type)) {
    const data = BigInt64Array.from(values, (value) => {
      if (value === null) {
        return 0n;
      }
      if (typeof value !== "bigint") {
        throw new Error("Expected an integral timestamp in " + name);
      }
      return value;
    });
    return Arrow.makeData({ type, data, ...validity });
  }
  if (isList(type)) {
    const items: Array<unknown> = [];
    const valueOffsets = new Int32Array(values.length + 1);
    for (const [i, value] of values.entries()) {
      if (Array.isArray(value)) {
        for (const item of value) {
          items.push(item);
        }
      }
      valueOffsets[i + 1] = items.length;
    }
    return Arrow.makeData({
      type,
      valueOffsets,
      child: columnData(name, type.valueType, items),
      ...validity,
    });
  }
  const children = type.children.map((field: Arrow.Field<Arrow.DataType>) =>
    columnData(
      field.name,
      field.type,
      values.map((value) =>
        Predicate.hasProperty(value, field.name) ? value[field.name] : null,
      ),
    ),
  );
  return Arrow.makeData({ type, children, ...validity });
}

/** One batch of `columns` in their order, which an object would change for `"2023"`. */
const ordered = (
  columns: ReadonlyArray<readonly [string, Arrow.Data<Arrow.DataType>]>,
) => {
  const schema = new Arrow.Schema(
    columns.map(([name, { type }]) => new Arrow.Field(name, type, true)),
  );
  return new Arrow.Table(
    schema,
    new Arrow.RecordBatch(
      schema,
      Arrow.makeData({
        type: new Arrow.Struct(schema.fields),
        length: columns[0]?.[1].length ?? 0,
        nullCount: 0,
        children: columns.map(([, data]) => data),
      }),
    ),
  );
};

/** Accumulates bounded record batches and closes them with one Arrow stream footer. */
export class Builder {
  readonly #writer: Writer;
  readonly #columns: ReadonlyArray<Column>;
  readonly #types: Array<ColumnType | undefined>;
  readonly #limit: number;
  #rows: Array<ReadonlyArray<unknown>> = [];
  #estimated = 0;
  #started = false;

  constructor(columns: ReadonlyArray<Column>, limit = arrowLimit) {
    if (new Set(columns.map((c) => c.name)).size !== columns.length) {
      throw new Error("Rename duplicate columns before exporting this table");
    }
    this.#writer = new Writer(limit);
    this.#columns = columns;
    this.#types = columns.map((column) => column.type);
    this.#limit = limit;
  }
  append(row: ReadonlyArray<unknown>) {
    if (row.length !== this.#columns.length) {
      throw new Error("The row does not match the table schema");
    }
    for (const [i, value] of row.entries()) {
      if (value !== null) {
        const expected = this.#types[i];
        const type = typeof expected === "object" ? expected : classify(value);
        if (expected && expected !== type) {
          throw new Error(
            "Cast " + this.#columns[i].name + " to one type before exporting",
          );
        }
        this.#types[i] = type;
      }
      this.#estimated +=
        typeof value === "string"
          ? Buffer.byteLength(value) + 4
          : Predicate.isUint8Array(value)
            ? value.byteLength + 4
            : 8;
      this.#check();
    }
    this.#rows.push(row);
    if (this.#rows.length >= 1024 || this.#estimated >= 1024 * 1024) {
      this.#flush();
    }
  }
  #check() {
    if (this.#estimated + this.#writer.bytes > this.#limit) {
      throw new Error("Arrow value exceeds the " + this.#limit + " byte limit");
    }
  }
  #flush() {
    if (this.#started && !this.#rows.length) {
      return;
    }
    const columns = this.#columns.map((column, i) => {
      const kind = this.#types[i] ?? "null";
      this.#types[i] = kind;
      const type = typeof kind === "object" ? kind : types[kind];
      const values = this.#rows.map((row) => row[i]);
      return [column.name, columnData(column.name, type, values)] as const;
    });
    const table = columns.length
      ? ordered(columns)
      : new Arrow.Table(
          new Arrow.RecordBatch(
            new Arrow.Schema([]),
            Arrow.makeData({
              type: new Arrow.Struct([]),
              length: this.#rows.length,
              children: [],
            }),
          ),
        );
    for (const batch of table.batches) {
      this.#writer.write(batch);
    }
    this.#rows = [];
    this.#estimated = 0;
    this.#started = true;
    this.#check();
  }
  finish(): Capture {
    this.#flush();
    this.#writer.finish();
    return {
      encoding: "arrow",
      mode: "sample",
      capturedAt: new Date().toISOString(),
      chunks: this.#writer.chunks,
    };
  }
}

const plain = (value: unknown) =>
  Predicate.isObject(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

/** Whether JavaScript represents the value as table rows. */
export const isRecords = (value: unknown): value is ReadonlyArray<unknown> =>
  Array.isArray(value) && value.length > 0 && value.every(plain);

function infer(values: ReadonlyArray<unknown>, depth: number): Arrow.DataType {
  if (depth > Transfer.depth) {
    throw new Error("Arrow column exceeds the nesting limit");
  }
  const present = values.filter((v) => v !== null);
  const first = present[0];
  if (first === undefined) {
    return types.null;
  }
  if (Array.isArray(first) && present.every((v) => Array.isArray(v))) {
    return new Arrow.List(
      new Arrow.Field("item", infer(present.flat(), depth + 1), true),
    );
  }
  if (plain(first) && present.every(Predicate.isObject) && present.every(plain)) {
    const keys = new Set(present.flatMap((v) => Object.keys(v)));
    return new Arrow.Struct(
      [...keys].map(
        (key) =>
          new Arrow.Field(
            key,
            infer(
              present.map((v) => (Object.hasOwn(v, key) ? v[key] : null)),
              depth + 1,
            ),
            true,
          ),
      ),
    );
  }
  const type = classify(first);
  if (typeof type !== "string" || !present.every((v) => classify(v) === type)) {
    throw new Error("Cast the column to one Arrow type");
  }
  return types[type];
}

/** Encodes plain records with nullable fields, nested structs and list columns. */
export function records(rows: ReadonlyArray<unknown>, limit = arrowLimit) {
  const columns = new Map<string, Array<unknown>>();
  let bytes = 0;
  type FieldValue =
    | null
    | string
    | number
    | boolean
    | bigint
    | Uint8Array
    | ReadonlyArray<FieldValue>
    | { readonly [name: string]: FieldValue };
  const visit = (value: unknown, depth: number): FieldValue => {
    if (depth > Transfer.depth) {
      throw new Error("Arrow column exceeds the nesting limit");
    }
    bytes += typeof value === "string" ? Buffer.byteLength(value) + 4 : 8;
    if (bytes > limit) {
      throw new Error("Arrow value exceeds the " + limit + " byte limit");
    }
    if (Array.isArray(value)) {
      const items: Array<FieldValue> = [];
      for (let i = 0; i < value.length; i++) {
        items.push(visit(value[i], depth + 1));
      }
      return items;
    }
    if (Predicate.isObject(value) && plain(value)) {
      if (
        Object.getOwnPropertySymbols(value).some((key) =>
          Object.prototype.propertyIsEnumerable.call(value, key),
        )
      ) {
        throw new Error("Arrow records require string keys");
      }
      return Object.fromEntries(
        Object.keys(value).map((key) => [key, visit(value[key], depth + 1)]),
      );
    }
    classify(value);
    if (
      value === null ||
      typeof value === "number" ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      typeof value === "bigint" ||
      Predicate.isUint8Array(value)
    ) {
      return value;
    }
    throw new Error("Invalid Arrow field");
  };
  const held = rows.map((row) => {
    if (!plain(row)) {
      throw new Error("Expected a plain record");
    }
    const copy = visit(row, 0);
    if (!Predicate.isObject(copy) || !plain(copy)) {
      throw new Error("Expected a table row");
    }
    for (const key of Object.keys(copy)) {
      const values = columns.get(key) ?? [];
      columns.set(key, values);
      values.push(copy[key]);
    }
    return copy;
  });
  const builder = new Builder(
    [...columns].map(([name, values]) => ({ name, type: infer(values, 0) })),
    limit,
  );
  for (const row of held) {
    builder.append(
      [...columns.keys()].map((key) => (Object.hasOwn(row, key) ? row[key] : null)),
    );
  }
  return builder.finish();
}

/**
 * Captures a sample of `value`, as Arrow when it holds records and as JSON otherwise.
 *
 * Use `json` for values such as an R list that look like rows after decoding.
 * When `accept` declines that encoding, answers the encoding alone and serializes
 * nothing. Throws when the value exceeds its encoding's byte limit or cannot cross.
 */
export function sample(
  value: unknown,
  accept: string | undefined,
  format: "auto" | "json" = "auto",
): ReadResult {
  const rows = format === "auto" && isRecords(value);
  const encoding = rows ? "arrow" : "json";
  if (!accepts(accept, encoding)) {
    return { encoding, mode: "sample" };
  }
  return rows ? records(value) : json(value);
}

/**
 * Serializes the value an export cell names, or explains what keeps it from crossing.
 *
 * With `auto`, records become an Arrow IPC stream. Other values and explicit
 * `json` exports use the JSON writer, which stops once the text passes `limit` bytes.
 */
export function encode(
  value: unknown,
  limit: number,
  format: "auto" | "json" = "auto",
): Result.Result<
  { readonly arrow: ReadonlyArray<Uint8Array> } | { readonly json: string },
  string
> {
  if (format === "json" || !isRecords(value)) {
    return Result.map(Transfer.encode(value, limit), (text) => ({ json: text }));
  }
  try {
    return Result.succeed({ arrow: records(value).chunks });
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : String(error));
  }
}

/** The Arrow column representation of a SQL scalar type. */
export function sqlType(name: string): ColumnType | undefined {
  const decimal = /^DECIMAL\((\d+),\s*(\d+)\)$/i.exec(name);
  if (decimal) {
    return new Arrow.Decimal(Number(decimal[2]), Number(decimal[1]));
  }
  if (name === "DATE") {
    return new Arrow.DateDay();
  }
  if (name === "TIMESTAMP" || name === "TIMESTAMP WITH TIME ZONE") {
    return new Arrow.TimestampMicrosecond("UTC");
  }
  if (/^(?:U?(?:TINY|SMALL|BIG)?INT(?:EGER)?|INT[248])$/i.test(name)) {
    return "integer";
  }
  if (/^(?:REAL|FLOAT|DOUBLE(?: PRECISION)?)$/i.test(name)) {
    return "float";
  }
  if (/^(?:TEXT|CHAR|VARCHAR|STRING)/i.test(name)) {
    return "text";
  }
  if (/^(?:BOOLEAN|BOOL)$/i.test(name)) {
    return "boolean";
  }
  if (/^(?:BLOB|BINARY)$/i.test(name)) {
    return "binary";
  }
  return undefined;
}

/** Resolves the Arrow type used by a SQL field inside a list or struct. */
export function dataType(name: string): Arrow.DataType {
  const type = sqlType(name);
  if (!type) {
    throw new Error(
      `Cast SQL type ${name} to VARCHAR in the query to transfer it as text.`,
    );
  }
  return typeof type === "string" ? types[type] : type;
}

/** Requires a complete IPC stream, including its end marker. */
export function validate(chunks: ReadonlyArray<Uint8Array>) {
  const footer = Buffer.alloc(8);
  let end = 8;
  for (let i = chunks.length - 1; i >= 0 && end > 0; i--) {
    const chunk = chunks[i];
    const count = Math.min(end, chunk.byteLength);
    end -= count;
    footer.set(chunk.subarray(chunk.byteLength - count), end);
  }
  if (end !== 0 || footer.readInt32LE(0) !== -1 || footer.readInt32LE(4) !== 0) {
    throw new Error("Incomplete Arrow IPC stream");
  }
  const reader = Arrow.RecordBatchReader.from(chunks).open();
  if (!reader.isStream()) {
    throw new Error("Expected an Arrow IPC stream");
  }
  if (!reader.schema) {
    throw new Error("Missing Arrow stream schema");
  }
  for (const batch of reader) {
    if (!batch.schema) {
      throw new Error("Missing Arrow record batch schema");
    }
  }
}

/** Decodes an IPC stream as JSON records under the records-v1 conversion policy. */
export function toRecords(bytes: ReadonlyArray<Uint8Array>, limit: number): string {
  const table = Arrow.tableFromIPC(bytes);
  const names = table.schema.fields.map((field) => field.name);
  if (new Set(names).size !== names.length) {
    throw new Error("Rename duplicate columns before transferring the table");
  }
  const columns = table.schema.fields.map((field, i) => {
    const vector = table.getChildAt(i);
    if (!vector || field.metadata.has("ARROW:extension:name")) {
      throw new Error("Cast " + field.name + " to a records column");
    }
    return { field, vector };
  });
  if (limit < 2) {
    throw new Error("Records exceed the conversion budget");
  }
  let remaining = limit - 2;
  const rows: Array<string> = [];
  for (let index = 0; index < table.numRows; index++) {
    const record = Object.fromEntries(
      columns.map(({ field, vector }) => [
        field.name,
        recordsField(field.name, vector, index),
      ]),
    );
    const json = Transfer.encode(record, remaining);
    if (Result.isFailure(json)) {
      throw new Error(json.failure);
    }
    rows.push(json.success);
    remaining -= Buffer.byteLength(json.success) + 1;
  }
  return "[" + rows.join(",") + "]";
}

/** Spells milliseconds since 1970 in ISO 8601, whose four-digit years end at 9999. */
function instant(name: string, millis: number): string {
  const date = new Date(millis);
  const year = date.getUTCFullYear();
  if (!(year >= 0 && year <= 9999)) {
    throw new Error(
      name +
        " holds a date outside the years 0 to 9999. Cast it to VARCHAR before transferring it",
    );
  }
  return date.toISOString();
}

function recordsField(name: string, vector: Arrow.Vector, index: number): Schema.Json {
  const type: unknown = vector.type;
  if (Arrow.DataType.isTimestamp(type) && vector.isValid(index)) {
    let i = index;
    for (const batch of vector.data) {
      if (i >= batch.length) {
        i -= batch.length;
        continue;
      }
      const values: unknown = batch.values;
      if (
        !ArrayBuffer.isView(values) ||
        !("length" in values) ||
        !Predicate.hasProperty(values, i)
      ) {
        throw new Error("Invalid timestamp data");
      }
      const raw: unknown = values[i];
      if (typeof raw !== "bigint") {
        throw new Error("Invalid timestamp in " + name);
      }
      const micros =
        type.unit === Arrow.TimeUnit.SECOND
          ? raw * 1_000_000n
          : type.unit === Arrow.TimeUnit.MILLISECOND
            ? raw * 1000n
            : type.unit === Arrow.TimeUnit.NANOSECOND
              ? raw / 1000n
              : raw;
      const sub = ((micros % 1000n) + 1000n) % 1000n;
      return (
        instant(name, Number((micros - sub) / 1000n)).slice(0, -1) +
        String(sub).padStart(3, "0") +
        "Z"
      );
    }
  }
  return recordValue(name, type, vector.get(index));
}
function recordValue(name: string, type: unknown, value: unknown): Schema.Json {
  if (value === null) {
    return null;
  }
  if (!Schema.is(Schema.instanceOf(Arrow.DataType))(type)) {
    throw new Error("Invalid Arrow column type");
  }
  if (Arrow.DataType.isDictionary(type)) {
    return recordValue(name, type.dictionary, value);
  }
  if (Arrow.DataType.isDate(type) && typeof value === "number") {
    return instant(name, value).slice(0, 10);
  }
  if (Arrow.DataType.isTimestamp(type) && typeof value === "number") {
    const millis = Math.floor(value);
    return (
      instant(name, millis).slice(0, -1) +
      String(Math.min(999, Math.round((value - millis) * 1000))).padStart(3, "0") +
      "Z"
    );
  }
  if (typeof value === "bigint" && Number.isSafeInteger(Number(value))) {
    return Number(value);
  }
  if (
    (Arrow.DataType.isInt(type) || Arrow.DataType.isFloat(type)) &&
    typeof value === "number" &&
    Number.isFinite(value)
  ) {
    return value;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (Arrow.DataType.isList(type) && Predicate.isIterable(value)) {
    return Array.from(value, (item: unknown) =>
      recordValue(name, type.valueType, item),
    );
  }
  if (Arrow.DataType.isStruct(type) && Predicate.isObject(value)) {
    return Object.fromEntries(
      type.children.map((field) => [
        field.name,
        recordValue(name + "." + field.name, field.type, value[field.name]),
      ]),
    );
  }
  throw new Error(
    "Cast column " + name + " to DOUBLE or VARCHAR before transferring it as records",
  );
}

const quoted = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const string = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const integers = new Map([
  [8, "TINYINT"],
  [16, "SMALLINT"],
  [32, "INTEGER"],
  [64, "BIGINT"],
]);
/** The DuckDB type of a bridged column, or undefined for one whose values imply it. */
function columnType(type: Arrow.DataType): string | undefined {
  if (Arrow.DataType.isDictionary(type)) {
    const dictionary: unknown = type.dictionary;
    return Schema.is(Schema.instanceOf(Arrow.DataType))(dictionary)
      ? columnType(dictionary)
      : undefined;
  }
  if (Arrow.DataType.isDecimal(type)) {
    return "DECIMAL(" + type.precision + "," + type.scale + ")";
  }
  const integer = Arrow.DataType.isInt(type) ? integers.get(type.bitWidth) : undefined;
  if (Arrow.DataType.isInt(type) && integer !== undefined) {
    return (type.isSigned ? "" : "U") + integer;
  }
  if (Arrow.DataType.isFloat(type)) {
    return "DOUBLE";
  }
  if (Arrow.DataType.isBool(type)) {
    return "BOOLEAN";
  }
  if (
    Arrow.DataType.isUtf8(type) ||
    Arrow.DataType.isLargeUtf8(type) ||
    Arrow.DataType.isUtf8View(type)
  ) {
    return "VARCHAR";
  }
  if (Arrow.DataType.isBinary(type) || Arrow.DataType.isLargeBinary(type)) {
    return "BLOB";
  }
  if (Arrow.DataType.isDate(type)) {
    return "DATE";
  }
  if (Arrow.DataType.isTimestamp(type)) {
    return "TIMESTAMP";
  }
  return undefined;
}

/** Reads one value of a bridged column, with dates, times, and decimals as text. */
function scalar(name: string, type: Arrow.DataType, vector: Arrow.Vector, i: number) {
  if (Arrow.DataType.isTimestamp(type) && vector.isValid(i)) {
    const text = recordsField(name, vector, i);
    if (typeof text !== "string") {
      throw new Error("Invalid timestamp in " + name);
    }
    // Both engines spell a wall-clock time this way.
    return text.replace("T", " ").replace(/\.?0*Z$/, "");
  }
  const value: unknown = vector.get(i);
  if (value === null || Predicate.isUint8Array(value) || typeof value === "bigint") {
    return value;
  }
  if (Arrow.DataType.isStruct(type) || Arrow.DataType.isList(type)) {
    throw new Error("Cast " + name + " to a SQL scalar before importing");
  }
  if (Arrow.DataType.isDecimal(type)) {
    const raw = String(value);
    if (!/^-?\d+$/.test(raw)) {
      throw new Error("Invalid decimal in " + name);
    }
    const digits = raw.replace("-", "").padStart(type.scale + 1, "0");
    const scaled = type.scale
      ? digits.slice(0, -type.scale) + "." + digits.slice(-type.scale)
      : digits;
    return (raw.startsWith("-") ? "-" : "") + scaled;
  }
  const item = recordValue(name, type, value);
  if (
    typeof item === "number" ||
    typeof item === "boolean" ||
    typeof item === "string"
  ) {
    return item;
  }
  throw new Error("Cast " + name + " to a SQL scalar before importing");
}

/**
 * Spells values for DuckDB, which reads each back as its column's type, and for SQLite,
 * which has integers, reals, text, and blobs. SQLite keeps dates, timestamps, decimals,
 * and integers past 64 signed bits as text, as a tabular file loaded into it does.
 */
const dialects = {
  duckdb: {
    literal: (value: NonNullable<ReturnType<typeof scalar>>) =>
      typeof value === "string"
        ? string(value)
        : Predicate.isUint8Array(value)
          ? "from_hex('" + Buffer.from(value).toString("hex") + "')"
          : String(value).toUpperCase(),
    column: (value: string, type: Arrow.DataType) => {
      const cast = columnType(type);
      return cast === undefined ? value : "CAST(" + value + " AS " + cast + ")";
    },
  },
  sqlite: {
    literal: (value: NonNullable<ReturnType<typeof scalar>>) =>
      typeof value === "string"
        ? string(value)
        : Predicate.isUint8Array(value)
          ? "X'" + Buffer.from(value).toString("hex") + "'"
          : typeof value === "bigint" && BigInt.asIntN(64, value) !== value
            ? string(String(value))
            : String(value).toUpperCase(),
    column: (value: string, type: Arrow.DataType) =>
      Arrow.DataType.isFloat(type) ? "CAST(" + value + " AS REAL)" : value,
  },
};

/**
 * Builds a SQL relation for a staged Arrow stream, in the SQL of the engine that reads
 * it, with exact decimal and int64 values.
 *
 * In DuckDB each column keeps its Arrow type. A timestamp becomes a `TIMESTAMP` holding
 * its UTC wall-clock time. The SQL host stages a zoneless timestamp as a UTC instant, so
 * the relation reads back the source's own values whatever the session's time zone.
 */
export function sqlRelation(
  bytes: ReadonlyArray<Uint8Array>,
  limit: number,
  dialect: keyof typeof dialects,
) {
  const table = Arrow.tableFromIPC(bytes);
  const { literal, column } = dialects[dialect];
  const columns = table.schema.fields.map((field, i) => {
    const vector = table.getChildAt(i);
    if (!vector) {
      throw new Error("Missing Arrow column " + field.name);
    }
    const type = Schema.decodeUnknownSync(Schema.instanceOf(Arrow.DataType))(
      vector.type,
    );
    return { name: field.name, type, vector };
  });
  if (!columns.length) {
    throw new Error("A SQL relation needs at least one column");
  }
  const rows: Array<string> = [];
  let size = 0;
  for (let i = 0; i < table.numRows; i++) {
    const row =
      "(" +
      columns
        .map(({ name, type, vector }) => {
          const value = scalar(name, type, vector, i);
          return value === null ? "NULL" : literal(value);
        })
        .join(",") +
      ")";
    size += Buffer.byteLength(row) + 1;
    if (size > limit) {
      throw new Error("SQL conversion exceeds the " + limit + " byte limit");
    }
    rows.push(row);
  }
  const project = (value: string, c: (typeof columns)[number]) =>
    column(value, c.type) + " AS " + quoted(c.name);
  const sql = rows.length
    ? "WITH records(" +
      columns.map((c) => quoted(c.name)).join(",") +
      ") AS (VALUES " +
      rows.join(",") +
      ") SELECT " +
      columns.map((c) => project(quoted(c.name), c)).join(",") +
      " FROM records"
    : "SELECT " + columns.map((c) => project("NULL", c)).join(",") + " WHERE FALSE";
  return { sql, count: table.numRows };
}
