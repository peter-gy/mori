/**
 * Turns the value of a `mori.load` cell into Mojo code that declares its variable and the
 * payload that fills it.
 *
 * `mori_load[T]` in `mori_rt` makes the value from the payload, for any `T` made of numbers,
 * `Bool`, `String`, `Optional`, `List`, `Dict[String, V]`, and structs of these. A cell can
 * name `T` itself. Otherwise {@link declare} finds a type that holds the value.
 *
 * @module
 */
import { Predicate, Result, Schema } from "effect";
import * as Mangle from "./mangle.ts";

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/** The code of an import whose value is staged for `slot`. */
export const loader = (name: string, type: string, slot: number): string =>
  `var ${Mangle.mojoRef(name)} = mori_load[${type}](${String(slot)}, ${JSON.stringify(name)})`;

/** A name for a field that Mojo accepts, and that `taken` does not have. */
function fieldName(
  key: string,
  taken: ReadonlySet<string>,
  accepts: (name: string) => boolean,
): string {
  const plain = key
    .normalize("NFKD")
    .replaceAll(/[^A-Za-z0-9_]+/g, "_")
    .replaceAll(/_{2,}/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  let base = /^[A-Za-z]/.test(plain) ? plain : `x${plain}`;

  // Every struct that can be copied has a method `copy`.
  if (!accepts(base) || base === "copy") {
    base += "_";
  }
  let unique = base;

  for (let count = 2; taken.has(unique); count++) {
    unique = `${base}${String(count)}`;
  }

  return unique;
}

/** The code of an import, and the names of its fields by the keys of the value. */
export interface Declaration {
  readonly code: string;
  readonly fields: ReadonlyMap<string, string>;
}

/**
 * Declares `name` with a type that holds `value`, or says why there is none.
 *
 * A number becomes a `Float64`, which holds every number that crosses exactly. As an `Int`,
 * `total / count` would drop its fraction without a word. A list without elements, a
 * column without values, and `null` alone say nothing of their type, and take `Float64` as
 * the type of what they would hold.
 */
export function declare(
  name: string,
  value: unknown,
  slot: number,
  accepts: (name: string) => boolean,
): Result.Result<Declaration, string> {
  const fields = new Map<string, string>();
  const structs = new Map<string, string>();

  const typeOf = (
    values: ReadonlyArray<unknown>,
    stem: string,
  ): Result.Result<string, string> => {
    const present = values.filter(Predicate.isNotNullish);

    if (present.length < values.length) {
      return Result.map(typeOf(present, stem), (type) => `Optional[${type}]`);
    }
    if (present.every(Predicate.isNumber)) {
      return Result.succeed("Float64");
    }
    if (present.every(Predicate.isString)) {
      return Result.succeed("String");
    }
    if (present.every(Predicate.isBoolean)) {
      return Result.succeed("Bool");
    }
    if (present.every(Array.isArray)) {
      return Result.map(typeOf(present.flat(), stem), (type) => `List[${type}]`);
    }
    if (!present.every(isRecord)) {
      return Result.fail(
        "It mixes values of different kinds, which no Mojo type holds",
      );
    }
    const keys = new Set(present.flatMap((record) => Object.keys(record)));
    const members: Array<string> = [];

    for (const key of keys) {
      const field =
        fields.get(key) ?? fieldName(key, new Set(fields.values()), accepts);

      fields.set(key, field);
      const type = typeOf(
        present.map((record) => record[key]),
        `${stem}_${field}`,
      );

      if (Result.isFailure(type)) {
        return Result.fail(`${key}: ${type.failure}`);
      }
      members.push(`    var ${field}: ${type.success}`);
    }
    if (members.length === 0) {
      return Result.succeed("Dict[String, Float64]");
    }
    let struct = `_${stem}_row`;

    for (let count = 2; structs.has(struct); count++) {
      struct = `_${stem}_row${String(count)}`;
    }
    structs.set(struct, `struct ${struct}(Copyable, Movable):\n${members.join("\n")}`);

    return Result.succeed(struct);
  };

  return Result.map(typeOf([value], Mangle.safeAlias(name)), (type) => ({
    code: [...structs.values(), loader(name, type, slot)].join("\n\n"),
    fields,
  }));
}

/**
 * Writes `value` as `mori_load` reads it: a tag for the kind of each value, then what it
 * holds. Keys that `fields` renames go by their new name.
 */
export function encode(
  value: unknown,
  fields: ReadonlyMap<string, string> = new Map(),
): Uint8Array {
  let bytes = Buffer.allocUnsafe(1024);
  let at = 0;

  /** Writes `size` more bytes with `put`, into a larger buffer when this one is full. */
  const add = (size: number, put: (into: Buffer, at: number) => void) => {
    if (at + size > bytes.length) {
      const larger = Buffer.allocUnsafe(Math.max(at + size, bytes.length * 2));

      bytes.copy(larger, 0, 0, at);
      bytes = larger;
    }
    put(bytes, at);
    at += size;
  };
  const tag = (kind: string) => add(1, (into, start) => into.write(kind, start));
  const size = (count: number) =>
    add(4, (into, start) => into.writeUInt32LE(count, start));
  const text = (item: string) => {
    const length = Buffer.byteLength(item);

    size(length);
    add(length, (into, start) => into.write(item, start));
  };
  const write = (item: unknown): void => {
    if (Predicate.isNumber(item)) {
      tag("d");
      add(8, (into, start) => into.writeDoubleLE(item, start));
    } else if (Predicate.isString(item)) {
      tag("s");
      text(item);
    } else if (Predicate.isBoolean(item)) {
      tag(item ? "t" : "f");
    } else if (Array.isArray(item)) {
      tag("[");
      size(item.length);
      item.forEach(write);
    } else if (isRecord(item)) {
      const entries = Object.entries(item);

      tag("{");
      size(entries.length);
      for (const [key, held] of entries) {
        text(fields.get(key) ?? key);
        write(held);
      }
    } else {
      tag("0");
    }
  };

  write(value);

  return bytes.subarray(0, at);
}
