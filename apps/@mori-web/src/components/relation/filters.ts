/** The row filters the relation table drafts, adds and names. @module */
import type * as Relations from "@mori/protocol/Relations";
import { Schema } from "effect";
import type { Kind } from "./format.ts";
import { columnKind } from "./format.ts";

export const Operator = Schema.Literals([
  "contains",
  "eq",
  "ne",
  "lt",
  "lte",
  "gt",
  "gte",
  "is_null",
  "not_null",
]);
export type Operator = typeof Operator.Type;

export const operators: Record<Operator, string> = {
  contains: "contains",
  eq: "=",
  ne: "≠",
  lt: "<",
  lte: "≤",
  gt: ">",
  gte: "≥",
  is_null: "is null",
  not_null: "is not null",
};

const comparisons = ["eq", "ne", "lt", "lte", "gt", "gte"] as const;
const nullable = ["is_null", "not_null"] as const;

/** The operators a column of `kind` offers, its default first. */
export function allowed(kind: Kind): ReadonlyArray<Operator> {
  if (kind === "text") {
    return ["contains", "eq", "ne", ...nullable];
  }
  if (kind === "boolean") {
    return ["eq", "ne", ...nullable];
  }
  return [...comparisons, ...nullable];
}

/** The filter a draft describes, or null while the value doesn't fit the column. */
export function drafted(
  column: number,
  op: Operator,
  literal: string,
  type: string,
): Relations.Filter | null {
  if (op === "is_null" || op === "not_null") {
    return { column, op };
  }
  const kind = columnKind(type);
  const value = kind === "text" ? literal : literal.trim();
  if (
    (op === "contains" && value.length === 0) ||
    (kind === "integer" && !/^[+-]?\d+$/.test(value)) ||
    ((kind === "decimal" || kind === "float") &&
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) ||
    (kind === "boolean" && value !== "true" && value !== "false") ||
    ((kind === "date" || kind === "time") && value.length === 0)
  ) {
    return null;
  }
  return { column, op, value };
}

const same = (a: Relations.Filter, b: Relations.Filter) =>
  a.column === b.column &&
  a.op === b.op &&
  ("value" in a ? a.value : null) === ("value" in b ? b.value : null);

/** `current` with the new `filters` appended, or `current` itself when none is new. */
export function added(
  current: ReadonlyArray<Relations.Filter>,
  filters: ReadonlyArray<Relations.Filter>,
) {
  const fresh = filters.filter((filter) => !current.some((item) => same(item, filter)));
  return fresh.length && current.length + fresh.length <= 32
    ? [...current, ...fresh]
    : current;
}

/** Whether every one of `filters` is already applied. */
export const applied = (
  current: ReadonlyArray<Relations.Filter>,
  filters: ReadonlyArray<Relations.Filter>,
) => filters.every((filter) => current.some((item) => same(item, filter)));

/** `current` without `filters`. */
export const removed = (
  current: ReadonlyArray<Relations.Filter>,
  filters: ReadonlyArray<Relations.Filter>,
) => current.filter((item) => !filters.some((filter) => same(item, filter)));

/**
 * The filters as chips, each with the indices it removes. A bar of a histogram adds
 * a lower and an upper bound together, and they read as one range.
 */
export function chips(
  filters: ReadonlyArray<Relations.Filter>,
  names: ReadonlyArray<string>,
) {
  const result: Array<{ label: string; indices: ReadonlyArray<number> }> = [];
  for (let index = 0; index < filters.length; index++) {
    const low = filters[index];
    const high = filters[index + 1];
    if (
      low.op === "gte" &&
      high !== undefined &&
      high.column === low.column &&
      (high.op === "lt" || high.op === "lte")
    ) {
      result.push({
        label: `${names[low.column]} ${low.value} – ${high.value}`,
        indices: [index, index + 1],
      });
      index++;
    } else {
      result.push({ label: filterLabel(low, names[low.column]), indices: [index] });
    }
  }
  return result;
}

/** A filter as people read it, such as `department = Apparel`. */
export function filterLabel(filter: Relations.Filter, name: string) {
  return (
    `${name} ${operators[filter.op]}` +
    ("value" in filter ? ` ${filter.value === "" ? '""' : filter.value}` : "")
  );
}
