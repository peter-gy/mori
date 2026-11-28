/** Writes SQL rows and JavaScript records as bounded Arrow IPC streams.
 * @module
 */
import * as Arrow from "apache-arrow";
import { Predicate } from "effect";
import { arrowLimit } from "./Value.ts";
import type { Capture } from "./Value.ts";

type ColumnType = "integer" | "float" | "text" | "boolean" | "binary" | "null";
export interface Column {
  readonly name: string;
  readonly type?: ColumnType | undefined;
}

function classify(value: unknown): ColumnType {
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
  get bytes() {
    return this._position;
  }
}

/** Accumulates bounded record batches and closes them with one Arrow stream footer. */
export class Builder {
  readonly #writer = new Writer();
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
        const type = classify(value);
        const expected = this.#types[i];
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
      return [
        column.name,
        Arrow.vectorFromArray(
          this.#rows.map((row) => row[i]),
          types[kind],
        ),
      ] as const;
    });
    const table = new Arrow.Table(Object.fromEntries(columns));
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
    const bytes = this.#writer.toUint8Array(true);
    if (bytes.byteLength > this.#limit) {
      throw new Error("Arrow value exceeds the " + this.#limit + " byte limit");
    }
    const chunks: Array<Uint8Array> = [];
    for (let offset = 0; offset < bytes.length; offset += 65_536) {
      chunks.push(bytes.subarray(offset, offset + 65_536));
    }
    return {
      encoding: "arrow",
      mode: "sample",
      capturedAt: new Date().toISOString(),
      chunks,
    };
  }
}

/** Encodes an array of plain records using their field names as table columns. */
export function records(rows: ReadonlyArray<unknown>, limit = arrowLimit) {
  const first = rows[0];
  const names = Predicate.isObject(first) ? Object.keys(first) : [];
  const builder = new Builder(
    names.map((name) => ({ name })),
    limit,
  );
  for (const row of rows) {
    if (
      !Predicate.isObject(row) ||
      (Object.getPrototypeOf(row) !== null &&
        Object.getPrototypeOf(row) !== Object.prototype) ||
      Reflect.ownKeys(row).length !== names.length ||
      !names.every((name) => Object.hasOwn(row, name))
    ) {
      throw new Error(
        "Arrow records must be plain objects with the same named columns",
      );
    }
    builder.append(names.map((name) => row[name]));
  }
  return builder.finish();
}

/** The Arrow column representation of a SQL scalar type. */
export function sqlType(name: string): ColumnType | undefined {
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
