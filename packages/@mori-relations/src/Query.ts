/**
 * Page or profile an immutable in-memory relation.
 *
 * A query first selects row numbers, so filters and sorts move no values, and a column of
 * numbers is compared as numbers. The last selection of a table stays, since a reader
 * pages through one selection.
 *
 * @module
 */
import * as Decimal from "@mori/protocol/Decimal";
import * as Relations from "@mori/protocol/Relations";
import { Schema } from "effect";
import * as Rows from "./Rows.ts";
import type { Snapshot, Values } from "./Rows.ts";
import * as Text from "./Text.ts";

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

/** Orders numbers as {@link numberCompare} orders their text, NaN last. */
const floatCompare = (a: number, b: number) =>
  a < b
    ? -1
    : a > b
      ? 1
      : a === b
        ? 0
        : Number(Number.isNaN(a)) - Number(Number.isNaN(b));

const holds: Record<
  Exclude<Relations.Filter["op"], "contains" | "is_null" | "not_null">,
  (order: number) => boolean
> = {
  eq: (order) => order === 0,
  ne: (order) => order !== 0,
  lt: (order) => order < 0,
  lte: (order) => order <= 0,
  gt: (order) => order > 0,
  gte: (order) => order >= 0,
};

/** Whether the text of any number can contain `term`, which is in lowercase. */
const spellsNumber = (term: string) => /^(?:[-+.\de]*|[-infty]+|[na]+)$/.test(term);

/** Answers whether a column's display text contains `term`, which is in lowercase. */
function containing(column: Values, term: string): (row: number) => boolean {
  if (column.kind === "numbers" && !spellsNumber(term)) {
    return () => false;
  }
  return (row) => Rows.textAt(column, row)?.toLowerCase().includes(term) ?? false;
}

function test(
  column: Values,
  compare: Compare,
  filter: Relations.Filter,
): (row: number) => boolean {
  if (!("value" in filter)) {
    const isNull =
      column.kind === "numbers"
        ? (row: number) => column.missing?.[row] === 1
        : (row: number) => column.values[row] === null;

    return filter.op === "is_null" ? isNull : (row) => !isNull(row);
  }
  if (filter.op === "contains") {
    return containing(column, filter.value.toLowerCase());
  }
  const isNumeric = compare === numberCompare;
  if (isNumeric && numericKey(filter.value).rank === 4) {
    return () => false;
  }
  const accepts = holds[filter.op];
  if (isNumeric && column.kind === "numbers") {
    const { values, missing } = column;
    const literal = Number(filter.value);

    return (row) => {
      if (missing?.[row] === 1) {
        return false;
      }
      const value = values[row];

      // A literal can hold more digits than the number it rounds to.
      return accepts(
        value === literal
          ? numberCompare(Text.number(value), filter.value)
          : floatCompare(value, literal),
      );
    };
  }
  return (row) => {
    const value = Rows.textAt(column, row);

    return value !== null && accepts(compare(value, filter.value));
  };
}

/** Orders two rows by one column, nulls last in both directions. */
function ordering(
  column: Values,
  compare: Compare,
  direction: Relations.Sort["direction"],
): (a: number, b: number) => number {
  if (compare === numberCompare && column.kind === "numbers") {
    const { values, missing } = column;
    const sign = direction === "asc" ? 1 : -1;

    return (a, b) =>
      missing !== null && (missing[a] === 1 || missing[b] === 1)
        ? missing[a] - missing[b]
        : sign * floatCompare(values[a], values[b]);
  }
  const ranks = ranked(column, compare, direction);

  return (a, b) => ranks[a] - ranks[b];
}

/**
 * The place of each row's text among the distinct texts of its column. Texts repeat and
 * take long to compare, so each pair is compared once.
 */
function ranked(
  column: Values,
  compare: Compare,
  direction: Relations.Sort["direction"],
): Uint32Array {
  const length = column.values.length;
  const places = new Map<string, number>();
  const ranks = new Uint32Array(length);

  for (let row = 0; row < length; row++) {
    const text = Rows.textAt(column, row);

    if (text !== null) {
      places.set(text, 0);
    }
  }
  let place = 0;
  let before: string | undefined;

  for (const text of [...places.keys()].sort(compare)) {
    if (before !== undefined && compare(before, text) !== 0) {
      place++;
    }
    places.set(text, place);
    before = text;
  }
  for (let row = 0; row < length; row++) {
    const text = Rows.textAt(column, row);
    const found = text === null ? undefined : places.get(text);

    ranks[row] =
      found === undefined ? place + 1 : direction === "asc" ? found : place - found;
  }
  return ranks;
}

/** Sorts rows by one column of texts, as numbers that hold a rank and then a row. */
function sortByRank(rows: Uint32Array, ranks: Uint32Array) {
  const keys = Float64Array.from(rows, (row) => ranks[row] * 2 ** 21 + row).sort();

  for (const [i, key] of keys.entries()) {
    rows[i] = key % 2 ** 21;
  }
}

/**
 * An edge between two histogram bins at twelve significant digits, which keeps edges
 * apart and leaves out the rounding noise of the arithmetic, such as 40.129999999999995.
 */
const edge = (value: number) => String(Number(value.toPrecision(12)));

/** What a column holds in some rows. */
interface Tally<A> {
  readonly nulls: number;
  /** Each distinct value and how often it occurs, from the least to the greatest. */
  readonly groups: ReadonlyArray<{ readonly value: A; readonly count: number }>;
  readonly spell: (value: A) => string;
  /** Orders a value against a number that a text spells. */
  readonly against: (literal: string) => (value: A) => number;
}

/** Counts numbers by sorting them, which brings equal ones together. */
function tallyNumbers(
  { values, missing }: Rows.Numbers,
  rows: Uint32Array,
): Tally<number> {
  const present = new Float64Array(rows.length);
  let count = 0;
  for (const row of rows) {
    if (missing?.[row] !== 1) {
      present[count++] = values[row];
    }
  }
  const sorted = present.subarray(0, count).sort();
  const groups: Array<{ value: number; count: number }> = [];
  for (let start = 0; start < count;) {
    const value = sorted[start];
    let end = start + 1;
    while (end < count && floatCompare(sorted[end], value) === 0) {
      end++;
    }
    // Zeros sort as -0 before 0, and one with both is 0.
    groups.push({ value: sorted[end - 1], count: end - start });
    start = end;
  }
  return {
    nulls: rows.length - count,
    groups,
    spell: Text.number,
    against: (literal) => {
      const number = Number(literal);
      return (value) => floatCompare(value, number);
    },
  };
}

/** Counts texts, of which the spellings of one decimal are one value in a numeric column. */
function tallyTexts(
  cells: ReadonlyArray<string | null>,
  rows: Uint32Array,
  compare: Compare,
): Tally<string> {
  const counts = new Map<string, { value: string; count: number }>();
  let nulls = 0;
  for (const row of rows) {
    const value = cells[row];
    if (value === null) {
      nulls++;
      continue;
    }
    const exact = compare === numberCompare ? decimal(value) : null;
    const key = exact ? `n${exact.sign}:${exact.places}:${exact.digits}` : `t${value}`;
    const group = counts.get(key);
    if (group === undefined) {
      counts.set(key, { value, count: 1 });
    } else {
      group.count++;
    }
  }
  return {
    nulls,
    groups: [...counts.values()].sort((a, b) => compare(a.value, b.value)),
    spell: (value) => value,
    against: (literal) => (value) => compare(value, literal),
  };
}

function profile<A extends string | number>(
  { nulls, groups, spell, against }: Tally<A>,
  total: number,
  column: number,
  isNumeric: boolean,
): Relations.Profile {
  const [least, greatest] = [groups[0], groups.at(-1)];
  const min = least ? spell(least.value) : null;
  const max = greatest ? spell(greatest.value) : null;

  const top: Array<(typeof groups)[number]> = [];
  for (const group of groups) {
    // The groups come in order, so the lesser of two values as frequent stays ahead.
    const index = top.findIndex(({ count }) => group.count > count);
    if (index === -1 && top.length === 10) {
      continue;
    }
    top.splice(index === -1 ? top.length : index, 0, group);
    if (top.length > 10) {
      top.pop();
    }
  }

  const result = {
    kind: "profile" as const,
    column,
    total,
    nulls,
    distinct: groups.length,
    min,
    max,
    top: top.map(({ value, count }) => ({ value: spell(value), count })),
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
  // Compared with the edges as a filter compares them, so filtering by a bin selects the
  // rows it counts.
  const edges = bins.map((bin) => against(bin.low));
  let index = 0;
  for (const { value, count } of groups) {
    const number = Number(value);
    if (
      !Number.isFinite(number) ||
      (typeof value === "string" && against(String(number))(value) !== 0)
    ) {
      return result;
    }
    while (index < 9 && edges[index + 1](value) >= 0) {
      index++;
    }
    bins[index].count += count;
  }
  return { ...result, bins };
}

function bounded(result: Relations.Profile): Relations.Profile {
  if (encoder.encode(JSON.stringify(result)).length > resultLimit) {
    throw new RangeError("The column summary exceeds the 4 MiB size limit");
  }
  return result;
}

/** The numbers of the rows that `request` selects, in its order. */
function select(
  table: Snapshot,
  compare: ReadonlyArray<Compare>,
  { search, filters = [], sort = [] }: Selection,
): Uint32Array {
  const term = search?.toLowerCase();
  const tests = filters.map((filter) =>
    test(table.values[filter.column], compare[filter.column], filter),
  );
  if (term) {
    const found = table.values.map((column) => containing(column, term));
    tests.push((row) => found.some((contains) => contains(row)));
  }
  let rows = new Uint32Array(table.rows);
  let count = 0;
  for (let row = 0; row < table.rows; row++) {
    if (tests.every((matches) => matches(row))) {
      rows[count++] = row;
    }
  }
  rows = rows.subarray(0, count);
  const [only, ...others] = sort;
  if (
    only &&
    others.length === 0 &&
    (table.values[only.column].kind !== "numbers" ||
      compare[only.column] !== numberCompare)
  ) {
    sortByRank(
      rows,
      ranked(table.values[only.column], compare[only.column], only.direction),
    );
  } else if (sort.length > 0) {
    const orders = sort.map(({ column, direction }) =>
      ordering(table.values[column], compare[column], direction),
    );
    rows.sort((a, b) => {
      for (const order of orders) {
        const found = order(a, b);
        if (found !== 0) {
          return found;
        }
      }
      return a - b;
    });
  }
  return rows;
}

/** What decides which rows a query reads and in which order. */
interface Selection {
  readonly search?: string | undefined;
  readonly filters?: ReadonlyArray<Relations.Filter> | undefined;
  readonly sort?: ReadonlyArray<Relations.Sort> | undefined;
}

/** The last selection made of each table, which the next page of it reads again. */
const selections = new WeakMap<
  Snapshot,
  { readonly key: string; readonly rows: Uint32Array }
>();

/** Search and filter before counting, profiling or paging. Nulls sort last in both directions. */
export function query(table: Snapshot, request: Relations.Query): Relations.Result {
  if (!validQuery(request) || !Relations.admits(table.columns.length, request)) {
    throw new RangeError("Expected a bounded table query with valid column ordinals");
  }
  const compare = table.columns.map((column) =>
    numeric.test(typeOf(column.type)) ? numberCompare : lexical,
  );
  const { search, filters } = request;
  const selection: Selection = {
    search,
    filters,
    sort: request.kind === "page" ? request.sort : undefined,
  };
  const isWhole = !search && !filters?.length && !selection.sort?.length;
  const key = JSON.stringify([search, filters, selection.sort]);
  let rows = selections.get(table);
  if ((!isWhole || request.kind === "profile") && rows?.key !== key) {
    rows = { key, rows: select(table, compare, selection) };
    selections.set(table, rows);
  }
  if (request.kind === "profile") {
    const { column } = request;
    const values = table.values[column];
    const selected = rows?.rows ?? new Uint32Array();
    const isNumeric = compare[column] === numberCompare;

    return bounded(
      values.kind === "numbers" && isNumeric
        ? profile(tallyNumbers(values, selected), selected.length, column, isNumeric)
        : profile(
            tallyTexts(
              values.kind === "numbers"
                ? Array.from(values.values, (_, row) => Rows.textAt(values, row))
                : values.values,
              selected,
              compare[column],
            ),
            selected.length,
            column,
            isNumeric,
          ),
    );
  }
  const total = isWhole ? table.rows : (rows?.rows.length ?? 0);
  const end = Math.min(total, request.offset + request.limit);
  const columns = (request.columns ?? table.columns.map((_, i) => i)).map(
    (i) => table.values[i],
  );
  const read = request.encoding === "json" ? Rows.jsonAt : Rows.textAt;
  const fits = Relations.pageBudget();
  const page: Array<Array<string | null>> = [];
  for (let at = request.offset; at < end; at++) {
    const row = isWhole ? at : (rows?.rows[at] ?? 0);
    const cells = columns.map((column) => read(column, row));
    if (!fits(cells)) {
      break;
    }
    page.push(cells);
  }
  return {
    kind: "page",
    ...(request.encoding === "json" && { encoding: "json" as const }),
    offset: request.offset,
    total,
    rows: page,
  };
}
