/** Page or profile an immutable in-memory relation. @module */
import * as Decimal from "@mori/protocol/Decimal";
import * as Relations from "@mori/protocol/Relations";
import { Schema } from "effect";
import type { Snapshot } from "./Rows.ts";

type Row = Snapshot["data"][number];
type Compare = (a: string, b: string) => number;

const validQuery = Schema.is(Relations.Query);
const lexical: Compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const encoder = new TextEncoder();
const resultLimit = 4 * 1024 * 1024;
const numeric =
  /^(?:u?int(?:eger|8|16|32|64)?|bigint|smallint|tinyint|hugeint|number|float(?:16|32|64)?|double|real|decimal(?:\[.*\]|\(.*\))?)$/i;
const standardDecimal = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const typeOf = (type: string) =>
  type.startsWith("Dictionary<") ? type.slice(type.indexOf(", ") + 2, -1) : type;

/** A decimal's sign, its count of integer places, and its significant digits, which order it. */
function decimal(text: string) {
  const parsed = Decimal.parse(text);
  if (parsed === undefined) {
    return null;
  }
  if (parsed.coefficient === 0n) {
    return { sign: 0, places: 0n, digits: "" };
  }
  const negative = parsed.coefficient < 0n;
  const magnitude = String(negative ? -parsed.coefficient : parsed.coefficient);
  return {
    sign: negative ? -1 : 1,
    places: BigInt(magnitude.length) + parsed.exponent,
    digits: magnitude.replace(/0+$/, ""),
  };
}

function numericKey(text: string) {
  const trimmed = text.trim();
  if (trimmed === "-Infinity") {
    return { rank: 0 } as const;
  }
  if (trimmed === "Infinity" || trimmed === "+Infinity") {
    return { rank: 2 } as const;
  }
  if (trimmed === "NaN") {
    return { rank: 3 } as const;
  }
  const value = decimal(trimmed);
  return value ? ({ rank: 1, value } as const) : ({ rank: 4 } as const);
}

function numberCompare(a: string, b: string) {
  if (a === b) {
    return 0;
  }
  const approximationA = Number(a);
  const approximationB = Number(b);
  // Rounding preserves order unless two distinct decimals round to the same number.
  if (
    approximationA !== approximationB &&
    standardDecimal.test(a) &&
    standardDecimal.test(b)
  ) {
    return approximationA < approximationB ? -1 : 1;
  }
  const left = numericKey(a);
  const right = numericKey(b);
  if (left.rank !== right.rank) {
    return left.rank - right.rank;
  }
  if (left.rank !== 1 || right.rank !== 1) {
    return left.rank === 4 ? lexical(a, b) : 0;
  }
  const x = left.value;
  const y = right.value;
  if (x.sign !== y.sign) {
    return x.sign - y.sign;
  }
  if (x.places !== y.places) {
    return x.sign * (x.places < y.places ? -1 : 1);
  }
  return x.sign * lexical(x.digits, y.digits);
}

function test(filter: Relations.Filter, compare: Compare) {
  if (!("value" in filter)) {
    return filter.op === "is_null"
      ? (value: string | null) => value === null
      : (value: string | null) => value !== null;
  }
  if (filter.op === "contains") {
    const term = filter.value.toLowerCase();
    return (value: string | null) => value?.toLowerCase().includes(term) ?? false;
  }
  if (compare === numberCompare && numericKey(filter.value).rank === 4) {
    return () => false;
  }
  return (value: string | null) => {
    if (value === null) {
      return false;
    }
    const order = compare(value, filter.value);
    switch (filter.op) {
      case "eq":
        return order === 0;
      case "ne":
        return order !== 0;
      case "lt":
        return order < 0;
      case "lte":
        return order <= 0;
      case "gt":
        return order > 0;
      case "gte":
        return order >= 0;
      default:
        return false;
    }
  };
}

/**
 * An edge between two histogram bins at twelve significant digits, which keeps edges
 * apart and leaves out the rounding noise of the arithmetic, such as 40.129999999999995.
 */
const edge = (value: number) => String(Number(value.toPrecision(12)));

function profile(
  rows: ReadonlyArray<Row>,
  column: number,
  type: string,
  compare: Compare,
): Relations.Profile {
  const isNumeric = numeric.test(typeOf(type));
  const counts = new Map<string, { value: string; count: number }>();
  let nulls = 0;
  let min: string | null = null;
  let max: string | null = null;
  for (const row of rows) {
    const value = row[column];
    if (value === null) {
      nulls++;
      continue;
    }
    const exact = isNumeric ? decimal(value) : null;
    const key = exact ? `n${exact.sign}:${exact.places}:${exact.digits}` : `t${value}`;
    const group = counts.get(key);
    if (group === undefined) {
      counts.set(key, { value, count: 1 });
    } else {
      group.count++;
    }
    if (min === null || compare(value, min) < 0) {
      min = value;
    }
    if (max === null || compare(value, max) > 0) {
      max = value;
    }
  }

  const top: Array<{ value: string; count: number }> = [];
  for (const { value, count } of counts.values()) {
    const index = top.findIndex(
      (entry) =>
        count > entry.count ||
        (count === entry.count && compare(value, entry.value) < 0),
    );
    if (index === -1 && top.length === 10) {
      continue;
    }
    top.splice(index === -1 ? top.length : index, 0, { value, count });
    if (top.length > 10) {
      top.pop();
    }
  }

  const result = {
    kind: "profile" as const,
    column,
    total: rows.length,
    nulls,
    distinct: counts.size,
    min,
    max,
    top,
  };
  if (min === null || max === null || !isNumeric) {
    return result;
  }
  const low = Number(min);
  const high = Number(max);
  const step = (high - low) / 10;
  if (!Number.isFinite(step) || step <= 0) {
    return result;
  }
  const bins = Array.from({ length: 10 }, (_, i) => ({
    low: i === 0 ? String(low) : edge(low + step * i),
    high: i === 9 ? String(high) : edge(low + step * (i + 1)),
    count: 0,
  }));
  if (bins.some((bin) => bin.low === bin.high)) {
    return result;
  }
  for (const { value, count } of counts.values()) {
    const number = Number(value);
    if (!Number.isFinite(number) || compare(value, String(number)) !== 0) {
      return result;
    }
    // Compared with the edges as a filter compares them, so filtering by a bin selects
    // the rows it counts.
    const index = bins.findLastIndex((bin) => compare(value, bin.low) >= 0);
    bins[Math.max(0, index)].count += count;
  }
  return { ...result, bins };
}

function bounded(result: Relations.Profile): Relations.Profile {
  if (encoder.encode(JSON.stringify(result)).length > resultLimit) {
    throw new RangeError("The column summary exceeds the 4 MiB size limit");
  }
  return result;
}

/** Keeps the leading rows that fit the page byte budget. */
function fitted<R extends ReadonlyArray<string | null>>(rows: ReadonlyArray<R>) {
  const fits = Relations.pageBudget();
  const end = rows.findIndex((row) => !fits(row));
  return end === -1 ? rows : rows.slice(0, end);
}

/** Search and filter before counting, profiling or paging. Nulls sort last in both directions. */
export function query(table: Snapshot, request: Relations.Query): Relations.Result {
  if (!validQuery(request) || !Relations.admits(table.columns.length, request)) {
    throw new RangeError("Expected a bounded table query with valid column ordinals");
  }
  const compare = table.columns.map((column) =>
    numeric.test(typeOf(column.type)) ? numberCompare : lexical,
  );
  const term = request.search?.toLowerCase();
  const filters = (request.filters ?? []).map((filter) => ({
    column: filter.column,
    matches: test(filter, compare[filter.column]),
  }));
  const selected =
    !term && filters.length === 0
      ? table.data
      : table.data.filter(
          (row) =>
            (!term || row.some((value) => value?.toLowerCase().includes(term))) &&
            filters.every(({ column, matches }) => matches(row[column])),
        );
  if (request.kind === "profile") {
    return bounded(
      profile(
        selected,
        request.column,
        table.columns[request.column].type,
        compare[request.column],
      ),
    );
  }
  const keys = request.sort ?? [];
  const ordered =
    keys.length === 0
      ? selected
      : [...selected].sort((left, right) => {
          for (const key of keys) {
            const a = left[key.column];
            const b = right[key.column];
            if (a === b) {
              continue;
            }
            if (a === null) {
              return 1;
            }
            if (b === null) {
              return -1;
            }
            const direction = compare[key.column](a, b);
            if (direction !== 0) {
              return key.direction === "asc" ? direction : -direction;
            }
          }
          return 0;
        });
  const page = ordered.slice(request.offset, request.offset + request.limit);
  const projection = request.columns;
  if (request.encoding === "json") {
    if (!table.json) {
      throw new Error("This table does not provide JSON values");
    }
    const native =
      ordered === table.data
        ? undefined
        : new Map(table.data.map((row, index) => [row, index]));
    const tokens = table.json;
    const columns = projection ?? table.columns.map((_, i) => i);
    return {
      kind: "page",
      encoding: "json",
      offset: request.offset,
      total: ordered.length,
      rows: fitted(
        page.map((row, i) => {
          const index = native ? native.get(row) : request.offset + i;
          if (index === undefined) {
            throw new Error("Selected row is missing from the retained table");
          }
          return columns.map((column) => {
            const value = row[column];
            return (
              tokens[index][column] ?? (value === null ? null : JSON.stringify(value))
            );
          });
        }),
      ),
    };
  }
  return {
    kind: "page",
    offset: request.offset,
    total: ordered.length,
    rows: fitted(projection ? page.map((row) => projection.map((i) => row[i])) : page),
  };
}
