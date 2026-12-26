/**
 * Reads the values a C++ program writes, and turns them into what mori shows and sends to
 * other engines.
 *
 * `mori.hpp` in the compiler writes a value as a tag and what the tag says. A list of
 * numbers comes as the numbers side by side, and a list of structs as one column per
 * member. A writer stops at a limit, so every list says how many elements it has.
 *
 * @module
 */
import type * as Rows from "@mori/relations";
import { Result } from "effect";

/** A value of a C++ program. */
export type Value =
  | {
      readonly kind: "plain";
      readonly value: null | boolean | number | bigint | string;
    }
  | {
      readonly kind: "list";
      readonly total: number;
      readonly items: ReadonlyArray<Value>;
    }
  | {
      readonly kind: "numbers";
      readonly total: number;
      readonly items: ReadonlyArray<number | bigint>;
    }
  | {
      readonly kind: "record";
      readonly fields: ReadonlyArray<readonly [string, Value]>;
    }
  | {
      readonly kind: "map";
      readonly total: number;
      readonly entries: ReadonlyArray<readonly [Value, Value]>;
      /** Whether its keys are text, so it can be an object elsewhere. */
      readonly named: boolean;
    }
  | {
      readonly kind: "table";
      readonly total: number;
      readonly rows: number;
      readonly columns: ReadonlyArray<readonly [string, Value]>;
    }
  /** An object with private parts, which can be looked at. */
  | { readonly kind: "opaque"; readonly text: string }
  /** Something that means nothing outside C++: what it is, and why. */
  | { readonly kind: "refused"; readonly what: string; readonly reason: string };

const decoder = new TextDecoder();

/** An integer as a number while a number holds it exactly. */
const integer = (value: bigint) =>
  value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value;

/** How to read one number of each kind, and its size. */
const numbers = {
  d: [8, (view: DataView, at: number) => view.getFloat64(at, true)],
  f: [
    4,
    (view: DataView, at: number) => Number(view.getFloat32(at, true).toPrecision(7)),
  ],
  b: [1, (view: DataView, at: number) => view.getInt8(at)],
  B: [1, (view: DataView, at: number) => view.getUint8(at)],
  s: [2, (view: DataView, at: number) => view.getInt16(at, true)],
  S: [2, (view: DataView, at: number) => view.getUint16(at, true)],
  i: [4, (view: DataView, at: number) => view.getInt32(at, true)],
  I: [4, (view: DataView, at: number) => view.getUint32(at, true)],
  l: [8, (view: DataView, at: number) => integer(view.getBigInt64(at, true))],
  L: [8, (view: DataView, at: number) => integer(view.getBigUint64(at, true))],
} as const;

const isNumber = (tag: string): tag is keyof typeof numbers => tag in numbers;

/** Reads the value that `bytes` hold. */
export function read(bytes: Uint8Array): Value {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;

  const skip = (size: number) => {
    at += size;

    return at - size;
  };
  const tag = () => String.fromCharCode(view.getUint8(skip(1)));
  const count = () => view.getUint32(skip(4), true);
  const total = () => view.getFloat64(skip(8), true);
  const text = () => {
    const size = count();

    return decoder.decode(bytes.subarray(skip(size), at));
  };
  const plain = (value: null | boolean | number | bigint | string): Value => ({
    kind: "plain",
    value,
  });
  const times = <A>(size: number, one: () => A) => Array.from({ length: size }, one);

  const value = (): Value => {
    const kind = tag();

    if (isNumber(kind)) {
      const [size, get] = numbers[kind];

      return plain(get(view, skip(size)));
    }
    switch (kind) {
      case "0":
        return plain(null);
      case "?":
        return plain(view.getUint8(skip(1)) !== 0);
      case '"':
        return plain(text());
      case "~":
        return { kind: "opaque", text: text() };
      case "!":
        return { kind: "refused", what: text(), reason: text() };
      case "#": {
        const of = tag();

        if (!isNumber(of)) {
          throw new Error(`The program wrote numbers of an unknown kind ${of}`);
        }
        const [size, get] = numbers[of];

        return {
          kind: "numbers",
          total: total(),
          items: times(count(), () => get(view, skip(size))),
        };
      }
      case "[":
        return { kind: "list", total: total(), items: times(count(), value) };
      case "R":
        return {
          kind: "record",
          fields: times(count(), () => [text(), value()] as const),
        };
      case "{":
        return {
          kind: "map",
          total: total(),
          entries: times(count(), () => [plain(text()), value()] as const),
          named: true,
        };
      case "M":
        return {
          kind: "map",
          total: total(),
          entries: times(count(), () => [value(), value()] as const),
          named: false,
        };
      case "T": {
        const all = total();
        const rows = count();

        return {
          kind: "table",
          total: all,
          rows,
          columns: times(count(), () => [text(), value()] as const),
        };
      }
      default:
        throw new Error(`The program wrote a value with the unknown tag ${kind}`);
    }
  };

  return value();
}

/** The elements of a table's column. */
const cells = (column: Value): ReadonlyArray<Value> =>
  column.kind === "numbers"
    ? column.items.map((value) => ({ kind: "plain", value }) as const)
    : column.kind === "list"
      ? column.items
      : [];

const spelled = (value: number | bigint) =>
  typeof value === "bigint"
    ? String(value)
    : Object.is(value, -0)
      ? "-0"
      : Number.isNaN(value)
        ? "nan"
        : value === Infinity
          ? "inf"
          : value === -Infinity
            ? "-inf"
            : String(value);

/** A value as text, as C++ would write it. Text at the top is not quoted. */
export function describe(value: Value, limit = 200): string {
  let room = limit;
  const put = (text: string) => {
    room -= text.length;

    return text;
  };
  const list = <A>(
    items: ReadonlyArray<A>,
    total: number,
    one: (item: A) => string,
  ): string => {
    const parts: Array<string> = [];

    for (const item of items) {
      if (room <= 0) {
        break;
      }
      parts.push(one(item));
    }

    return `{${parts.join(", ")}${parts.length < total ? (parts.length > 0 ? ", …" : "…") : ""}}`;
  };
  const write = (item: Value, top: boolean): string => {
    switch (item.kind) {
      case "plain":
        return put(
          item.value === null
            ? "null"
            : typeof item.value === "string"
              ? top
                ? item.value
                : JSON.stringify(item.value)
              : typeof item.value === "boolean"
                ? String(item.value)
                : spelled(item.value),
        );
      case "numbers":
        return list(item.items, item.total, (number) => put(spelled(number)));
      case "list":
        return list(item.items, item.total, (element) => write(element, false));
      case "record":
        return list(
          item.fields,
          item.fields.length,
          ([name, field]) => put(`.${name} = `) + write(field, false),
        );
      case "map":
        return list(
          item.entries,
          item.total,
          ([key, element]) => write(key, false) + ": " + write(element, false),
        );
      case "table":
        return `${item.total} ${item.total === 1 ? "row" : "rows"} of ${item.columns.map(([name]) => name).join(", ")}`;
      case "opaque":
        return put(item.text);
      case "refused":
        return put(item.what);
    }
  };
  const text = write(value, true);

  return text.length > limit + 40 ? text.slice(0, limit) + "…" : text;
}

/** A value as other engines take it, or why it cannot leave C++. */
export function portable(value: Value): Result.Result<unknown, string> {
  const inside = (where: string, reason: string) => `${reason} (${where})`;

  switch (value.kind) {
    case "plain":
      return Result.succeed(value.value);
    case "refused":
      return Result.fail(value.reason);
    case "opaque":
      return Result.fail("A class with private members exists only in C++");
    case "numbers":
      return Result.succeed(value.items);
    case "list": {
      const items: Array<unknown> = [];

      for (const [index, item] of value.items.entries()) {
        const one = portable(item);

        if (Result.isFailure(one)) {
          return Result.fail(inside(`element ${index}`, one.failure));
        }
        items.push(one.success);
      }

      return Result.succeed(items);
    }
    case "record":
    case "map": {
      const entries = value.kind === "map" ? value.entries : [];
      const named = value.kind === "record" ? value.fields : [];
      const all: Array<readonly [string, Value]> = [...named];

      for (const [key, item] of entries) {
        all.push([describe(key), item]);
      }
      const object: Record<string, unknown> = {};

      for (const [name, item] of all) {
        const one = portable(item);

        if (Result.isFailure(one)) {
          return Result.fail(inside(name, one.failure));
        }
        Object.defineProperty(object, name, {
          value: one.success,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }

      return Result.succeed(object);
    }
    case "table": {
      const columns: Array<readonly [string, ReadonlyArray<unknown>]> = [];

      for (const [name, column] of value.columns) {
        const one = portable(column);

        if (Result.isFailure(one)) {
          return Result.fail(inside(name, one.failure));
        }
        columns.push([name, Array.isArray(one.success) ? one.success : []]);
      }

      return Result.succeed(
        Array.from({ length: value.rows }, (_, row) =>
          Object.fromEntries(columns.map(([name, column]) => [name, column[row]])),
        ),
      );
    }
  }
}

/** The columns of a table as the table viewer takes them. */
export const columns = (table: Extract<Value, { kind: "table" }>): Array<Rows.Column> =>
  table.columns.map(([name, column]) => ({
    name,
    values:
      column.kind === "numbers"
        ? column.items
        : cells(column).map((cell) => {
            const one = cell.kind === "plain" ? cell.value : portable(cell);

            return Result.isResult(one)
              ? Result.isSuccess(one)
                ? one.success
                : describe(cell)
              : one;
          }),
  }));

/** Library types that have a shorter name than the one the compiler spells out. */
const aliases: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bstd::/g, ""],
  [/mersenne_twister_engine<unsigned long, 32,[^<>]*>/g, "mt19937"],
  [/mersenne_twister_engine<unsigned long, 64,[^<>]*>/g, "mt19937_64"],
  [/span<([^<>]*), 18446744073709551615>/g, "span<$1>"],
  [/basic_(\w*stream|regex|ofstream|ifstream)<char(?:, regex_traits<char>)?>/g, "$1"],
  [/(queue|stack)<([^<>]*), deque<\2>>/g, "$1<$2>"],
  [/chrono::duration<long, ratio<1, 1>>/g, "chrono::seconds"],
  [/chrono::duration<long, ratio<1, 1000>>/g, "chrono::milliseconds"],
  [/chrono::duration<long, ratio<1, 1000000000>>/g, "chrono::nanoseconds"],
  [
    /chrono::time_point<chrono::system_clock, [\w:]+>/g,
    "chrono::system_clock::time_point",
  ],
];

/** A type as a person writes it under `using namespace std`. */
export const typeName = (type: string): string =>
  aliases.reduce((name, [long, short]) => name.replace(long, short), type);

/** The name of a class as `typeid` spells it, such as `St13runtime_error` or `N3geo5ErrorE`. */
export function className(mangled: string): string {
  const [, body = ""] = /^(?:N?St|N)?(.*?)E?$/.exec(mangled) ?? [];
  const parts: Array<string> = [];
  let rest = body;

  for (
    let size = /^\d+/.exec(rest)?.[0];
    size !== undefined;
    size = /^\d+/.exec(rest)?.[0]
  ) {
    parts.push(rest.slice(size.length, size.length + Number(size)));
    rest = rest.slice(size.length + Number(size));
  }

  return parts.length === 0 || rest !== "" ? mangled : parts.join("::");
}

/** What a sanitizer's report means for the person who wrote the code. */
export function fault(report: string): string {
  const pointer =
    /^(load of|store to|member access within|reference binding to) null pointer of type '(?:struct |class |const )*(.*)'$/.exec(
      report,
    );
  const index = /^index (-?\d+) out of bounds for type '(.*)'$/.exec(report);

  if (pointer !== null) {
    return `This uses a null pointer to ${typeName(pointer[2] ?? "")}`;
  }
  if (index !== null) {
    return `Index ${index[1]} is outside this ${typeName(index[2] ?? "")}`;
  }
  if (report.startsWith("execution reached the end of a value-returning function")) {
    return "This function ended without returning a value";
  }

  return report.charAt(0).toUpperCase() + report.slice(1);
}

/** A C++ type for data from outside, with what it needs declared before it. */
interface Shape {
  readonly type: string;
  readonly declarations: ReadonlyArray<string>;
  readonly write: (value: unknown, out: Array<Uint8Array>) => void;
}

const encoder = new TextEncoder();
const scalar = (tag: string, size: number, set: (view: DataView) => void) => {
  const bytes = new Uint8Array(size + 1);

  bytes[0] = tag.charCodeAt(0);
  set(new DataView(bytes.buffer));

  return bytes;
};
const lengthOf = (size: number) => {
  const bytes = new Uint8Array(4);

  new DataView(bytes.buffer).setUint32(0, size, true);

  return bytes;
};
const writeText = (text: string, out: Array<Uint8Array>) => {
  const bytes = encoder.encode(text);

  out.push(lengthOf(bytes.length), bytes);
};
const writeNumber = (value: unknown, out: Array<Uint8Array>) => {
  out.push(
    typeof value === "bigint" ||
      (Number.isInteger(value) && !Number.isSafeInteger(value))
      ? scalar("l", 8, (view) => view.setBigInt64(1, BigInt(String(value)), true))
      : scalar("d", 8, (view) => view.setFloat64(1, Number(value), true)),
  );
};
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A name for a member that C++ accepts, and that no other member has. */
function member(
  name: string,
  taken: Set<string>,
  accepts: (name: string) => boolean,
): string {
  const plain = name
    .normalize("NFKD")
    .replaceAll(/[^A-Za-z0-9_]+/g, "_")
    .replaceAll(/_{2,}/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  let base = /^[A-Za-z]/.test(plain) ? plain : "x" + plain;

  if (!accepts(base)) {
    base += "_";
  }
  let unique = base;

  for (let count = 2; taken.has(unique); count++) {
    unique = base + String(count);
  }
  taken.add(unique);

  return unique;
}

/**
 * Finds the C++ type that holds every one of `values`, or says why there is none.
 *
 * A number becomes a `double`. As a whole number, `total / count` would drop its fraction
 * without a word, and a `double` where C++ needs a whole number does not compile.
 */
function shapeOf(
  values: ReadonlyArray<unknown>,
  name: string,
  accepts: (name: string) => boolean,
): Shape | string {
  const present = values.filter((value) => value !== null && value !== undefined);

  if (present.length < values.length) {
    const inner = shapeOf(present, name, accepts);

    return typeof inner === "string"
      ? inner
      : {
          type: `optional<${inner.type}>`,
          declarations: inner.declarations,
          write: (value, out) => {
            if (value === null || value === undefined) {
              out.push(encoder.encode("0"));
            } else {
              inner.write(value, out);
            }
          },
        };
  }
  if (
    present.every((value) => typeof value === "number" || typeof value === "bigint")
  ) {
    const wide = present.some(
      (value) =>
        typeof value === "bigint" ||
        (Number.isInteger(value) && !Number.isSafeInteger(value)),
    );

    return { type: wide ? "long" : "double", declarations: [], write: writeNumber };
  }
  if (present.every((value) => typeof value === "string")) {
    return {
      type: "string",
      declarations: [],
      write: (value, out) => {
        out.push(encoder.encode('"'));
        writeText(String(value), out);
      },
    };
  }
  if (present.every((value) => typeof value === "boolean")) {
    return {
      type: "bool",
      declarations: [],
      write: (value, out) => out.push(new Uint8Array([0x3f, value === true ? 1 : 0])),
    };
  }
  if (present.every((value) => Array.isArray(value))) {
    const inner = shapeOf(present.flat(), name, accepts);

    return typeof inner === "string"
      ? inner
      : {
          type: `vector<${inner.type}>`,
          declarations: inner.declarations,
          write: (value, out) => {
            const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [];
            const head = new Uint8Array(9);

            head[0] = 0x5b;
            out.push(head, lengthOf(items.length));
            for (const item of items) {
              inner.write(item, out);
            }
          },
        };
  }
  if (present.every(isObject)) {
    const keys = [...new Set(present.flatMap((value) => Object.keys(value)))];
    const taken = new Set<string>();
    const fields: Array<readonly [key: string, name: string, shape: Shape]> = [];

    for (const key of keys) {
      const field = member(key, taken, accepts);
      const shape = shapeOf(
        present.map((value) => value[key]),
        `${name}_${field}`,
        accepts,
      );

      if (typeof shape === "string") {
        return `${key}: ${shape}`;
      }
      fields.push([key, field, shape]);
    }
    const type = `${name}_row`;

    return {
      type,
      declarations: [
        ...fields.flatMap(([, , shape]) => shape.declarations),
        `struct ${type} { ${fields.map(([, field, shape]) => `${shape.type} ${field};`).join(" ")} };`,
      ],
      write: (value, out) => {
        const object = isObject(value) ? value : {};

        out.push(encoder.encode("R"), lengthOf(fields.length));
        for (const [key, , shape] of fields) {
          writeText(key, out);
          shape.write(object[key], out);
        }
      },
    };
  }

  return "It mixes values of different kinds, which no C++ type holds";
}

/** Data from another engine, as the declaration of a variable and the bytes to fill it. */
export interface Incoming {
  readonly code: string;
  readonly bytes: Uint8Array;
}

/** Joins what a shape wrote. */
const joined = (parts: ReadonlyArray<Uint8Array>) =>
  new Uint8Array(Buffer.concat(parts));

/** Declares `name` for `value` with the type its data has, or says why C++ has none. */
export function declare(
  name: string,
  value: unknown,
  accepts: (name: string) => boolean,
): Incoming | string {
  // `null` alone says nothing of its type, and an empty list could hold anything.
  const shape = shapeOf([value], name, accepts);

  if (typeof shape === "string") {
    return shape;
  }
  const parts: Array<Uint8Array> = [];

  shape.write(value, parts);

  return {
    code: [...shape.declarations, `${shape.type} ${name}{};`].join("\n"),
    bytes: joined(parts),
  };
}

/** A JSON value of a live binding in the form the program reads. */
export function incoming(value: unknown): Uint8Array {
  const shape = shapeOf([value], "live", () => true);
  const parts: Array<Uint8Array> = [];

  if (typeof shape !== "string") {
    shape.write(value, parts);
  }

  return joined(parts);
}
