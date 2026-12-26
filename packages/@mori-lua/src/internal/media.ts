/**
 * Spells the JSON values a runtime binds as Lua literals.
 *
 * @module
 */
import { Predicate } from "effect";
import type { Schema } from "effect";
import { quote } from "../Analysis.ts";

/** A record of an imported value. */
type Row = { readonly [column: string]: Schema.Json };

const plain = (value: unknown): value is Row =>
  Predicate.isObject(value) &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

/**
 * Spells a decoded JSON value as a Lua expression that builds a fresh copy of it.
 *
 * Objects become tables with string keys and arrays become lists, so `null` drops a
 * field and leaves a hole in a list. A non-empty list of objects becomes records that
 * keep their columns in the order the first rows name them, through the `__records`
 * function the prelude's literal loader provides. With `float`, a whole number reads
 * back as a Lua float, such as `10.0`.
 */
export function literal(value: unknown, float = false): string {
  if (value === null || value === undefined) {
    return "nil";
  }
  if (Predicate.isBoolean(value)) {
    return value ? "true" : "false";
  }
  if (Predicate.isNumber(value)) {
    return !Number.isInteger(value)
      ? String(value)
      : Number.isSafeInteger(value)
        ? String(value) + (float ? ".0" : "")
        : value.toExponential();
  }
  if (Predicate.isString(value)) {
    return quote(value);
  }
  if (Array.isArray(value)) {
    const items = `{${value.map((item: unknown) => literal(item)).join(",")}}`;

    if (value.length > 0 && value.every(plain)) {
      const columns = [...new Set(value.flatMap((row) => Object.keys(row)))];

      return `__records(${items},{${columns.map(quote).join(",")}})`;
    }

    return items;
  }
  if (plain(value)) {
    return `{${Object.entries(value)
      .flatMap(([key, item]) =>
        item === null ? [] : [`[${quote(key)}]=${literal(item)}`],
      )
      .join(",")}}`;
  }

  throw new TypeError("A JSON value holds only objects, arrays, and scalars");
}
