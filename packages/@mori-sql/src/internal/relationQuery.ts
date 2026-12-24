/** Runs pages, profiles, and selections over SQL relation column ordinals. @module */
import * as Decimal from "@mori/protocol/Decimal";
import * as Relations from "@mori/protocol/Relations";
import * as Render from "../Render.ts";
import { quote, tokenize } from "@mori/sql-language/Lexer";

export type Parameter = string | number | bigint;
/**
 * Runs one statement. With `fits`, the reader stops before the first row of text cells
 * that `fits` rejects. A SQLite reader answers every cell as text.
 */
export type Read = (
  sql: string,
  parameters: Array<Parameter>,
  encoding?: "json",
  fits?: (row: ReadonlyArray<string | null>) => boolean,
) => Promise<ReadonlyArray<ReadonlyArray<unknown>>>;

type Engine = "duckdb" | "sqlite";
type Columns = Pick<Relations.Descriptor, "columns">;
type Source = Columns & Partial<Pick<Relations.Descriptor, "rows">>;
type Comparison = "eq" | "ne" | "lt" | "lte" | "gt" | "gte";
type Predicate = { sql: string; values: Array<Parameter> };

const operators = { eq: "=", ne: "<>", lt: "<", lte: "<=", gt: ">", gte: ">=" };

export const field = (ordinal: number) => `c${ordinal}`;

const hexadecimal = (value: string) => `('0x' || lower(hex(${value})))`;

/**
 * A double's shortest text without DuckDB's `.0`, `nan`, and padded exponents, and with an
 * exponent only below 1e-6 and from 1e21.
 */
function digits(value: string) {
  const text = `CAST(${value} AS VARCHAR)`;
  const exponent = `CAST(split_part(${text}, 'e', 2) AS INTEGER)`;
  const written = `replace(split_part(ltrim(${text}, '-'), 'e', 1), '.', '')`;
  const sign = `CASE WHEN ${value} < 0 THEN '-' ELSE '' END`;
  return `CASE WHEN isnan(${value}) THEN 'NaN'
    WHEN isinf(${value}) THEN ${sign} || 'Infinity'
    WHEN ${text} NOT LIKE '%e%' THEN regexp_replace(${text}, '\\.0$', '')
    WHEN ${exponent} BETWEEN -6 AND -1 THEN ${sign} || '0.' || repeat('0', -1 - ${exponent}) || ${written}
    WHEN ${exponent} BETWEEN 0 AND 20 THEN ${sign} || rpad(${written}, ${exponent} + 1, '0')
    ELSE regexp_replace(${text}, 'e([+-])0*', 'e\\1') END`;
}

/** An instant in UTC, whatever the session's zone. */
const instant = (value: string) =>
  `CASE WHEN isfinite(${value}) THEN regexp_replace(CAST(make_timestamp(epoch_us(${value})) AS VARCHAR), ' ([^ ]*)$', 'T\\1') || 'Z' ELSE CAST(${value} AS VARCHAR) END`;

/**
 * Spells a value as `@mori/relations/Text` does. DuckDB's own text for the other types
 * follows that rule. The SQLite reader spells values itself, by storage class.
 */
function display(engine: Engine, type: string, value: string) {
  if (engine === "sqlite") {
    return value;
  }
  switch (type) {
    case "BLOB":
      return hexadecimal(value);
    case "FLOAT":
    case "DOUBLE":
      return digits(value);
    case "TIMESTAMP WITH TIME ZONE":
      return instant(value);
    default:
      return `CAST(${value} AS VARCHAR)`;
  }
}

function contains(engine: Engine, type: string, value: string) {
  return engine === "duckdb"
    ? `contains(lower(${display(engine, type, value)}), lower(?))`
    : `mori_contains(${value}, ?)`;
}

function fixedScale(type: string) {
  const decimal = /^DECIMAL\(\d+,\s*(\d+)\)$/.exec(type);
  if (decimal) {
    return Number(decimal[1]);
  }
  if (/^(?:U?(?:TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)|BIGNUM)$/.test(type)) {
    return 0;
  }
  return undefined;
}

function scaled(value: string, scale: number) {
  const parsed = Decimal.parse(value);
  if (!parsed) {
    return undefined;
  }
  const exponent = Number(parsed.exponent) + scale;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 8192) {
    return undefined;
  }
  const { coefficient } = parsed;
  if (exponent >= 0) {
    return { whole: coefficient * 10n ** BigInt(exponent), exact: true };
  }
  const divisor = 10n ** BigInt(-exponent);
  const rest = coefficient % divisor;
  return { whole: coefficient / divisor + (rest > 0n ? 1n : 0n), exact: rest === 0n };
}

function decimal(value: bigint, scale: number) {
  if (scale === 0) {
    return String(value);
  }
  const sign = value < 0n ? "-" : "";
  const digits = String(value < 0n ? -value : value).padStart(scale + 1, "0");
  return sign + digits.slice(0, -scale) + "." + digits.slice(-scale);
}

function fixedComparison(
  engine: Engine,
  type: string,
  name: string,
  op: Comparison,
  value: string,
  scale: number,
): Predicate {
  const number = scaled(value, scale);
  if (!number) {
    return { sql: "FALSE", values: [] };
  }
  const { whole, exact } = number;
  // A fractional threshold falls between two adjacent values of a fixed-point column.
  if (!exact && (op === "eq" || op === "ne")) {
    return { sql: op === "eq" ? "FALSE" : `${name} IS NOT NULL`, values: [] };
  }
  const operator = exact ? operators[op] : op === "lt" || op === "lte" ? "<" : ">=";
  const outside =
    op === "ne" || (whole < 0n ? operator.startsWith(">") : operator.startsWith("<"));
  if (engine === "sqlite") {
    if (whole >= -(1n << 63n) && whole < 1n << 63n) {
      return { sql: `${name} ${operator} ?`, values: [whole] };
    }
    return { sql: outside ? `${name} IS NOT NULL` : "FALSE", values: [] };
  }
  const comparison = `${name} ${operator} TRY_CAST(? AS ${type})`;
  return {
    sql: outside ? `coalesce(${comparison}, ${name} IS NOT NULL)` : comparison,
    values: [decimal(whole, scale)],
  };
}

function compare(
  engine: Engine,
  type: string,
  name: string,
  op: Comparison,
  value: string,
): Predicate {
  if (engine === "sqlite") {
    const integer = fixedComparison(engine, "INTEGER", name, op, value, 0);
    const real =
      /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(value) ||
      /^[+-]?Infinity$/.test(value);
    return {
      sql: `CASE typeof(${name}) WHEN 'integer' THEN ${integer.sql} WHEN 'real' THEN ${real ? `${name} ${operators[op]} ?` : "FALSE"} WHEN 'blob' THEN ${hexadecimal(name)} ${operators[op]} ? ELSE ${name} ${operators[op]} ? END`,
      values: [...integer.values, ...(real ? [Number(value)] : []), value, value],
    };
  }
  const scale = fixedScale(type);
  if (scale !== undefined) {
    return fixedComparison(engine, type, name, op, value, scale);
  }
  const typed =
    /^(?:FLOAT|DOUBLE|BOOLEAN|DATE|UUID|TIME(?:_NS| WITH TIME ZONE)?|TIMESTAMP(?:_[NMS]S?| WITH TIME ZONE)?)$/.test(
      type,
    );
  return {
    sql: typed
      ? `${name} ${operators[op]} TRY_CAST(? AS ${type})`
      : `${display(engine, type, name)} ${operators[op]} ?`,
    values: [value],
  };
}

function selection(
  engine: Engine,
  columns: ReadonlyArray<Relations.Column>,
  request: Relations.ExportSelection,
) {
  const predicates: Array<Predicate> = [];
  const term = request.search;
  if (term) {
    const terms = columns.map(({ type }, i) => contains(engine, type, field(i)));
    const groups: Array<string> = [];
    // Group the disjunction to fit SQLite's SQL expression depth for wide tables.
    for (let i = 0; i < terms.length; i += 32) {
      groups.push(`(${terms.slice(i, i + 32).join(" OR ")})`);
    }
    predicates.push({
      sql: `(${groups.join(" OR ")})`,
      values: columns.map(() => term),
    });
  }
  for (const filter of request.filters ?? []) {
    const name = field(filter.column);
    const { type } = columns[filter.column];
    if (!("value" in filter)) {
      predicates.push({
        sql: `${name} IS ${filter.op === "is_null" ? "" : "NOT "}NULL`,
        values: [],
      });
    } else if (filter.op === "contains") {
      predicates.push({ sql: contains(engine, type, name), values: [filter.value] });
    } else {
      predicates.push(compare(engine, type, name, filter.op, filter.value));
    }
  }
  return {
    sql: predicates.length
      ? " WHERE " + predicates.map((predicate) => predicate.sql).join(" AND ")
      : "",
    values: predicates.flatMap((predicate) => predicate.values),
  };
}

export function selectRows(
  engine: Engine,
  relation: Columns,
  request: Relations.ExportSelection,
) {
  const { sql: where, values } = selection(engine, relation.columns, request);
  const columns = request.columns ?? relation.columns.map((_, i) => i);
  const keys = (request.sort ?? []).map(
    ({ column, direction }) => `data.${field(column)} ${direction} NULLS LAST`,
  );
  return { columns, where, values, order: [...keys, "data.rowid"].join(", ") };
}

function normalizedColumns(engine: Engine, columns: ReadonlyArray<Relations.Column>) {
  return columns.map(({ name, type }, i) => {
    const value = "source." + quote(name);
    // SQLite captures storage classes without column affinity or custom collation.
    const expression =
      engine === "sqlite"
        ? `+${value} COLLATE BINARY`
        : type === "VARCHAR"
          ? `${value} COLLATE "binary"`
          : value;
    return `${expression} AS ${field(i)}`;
  });
}

function literal(engine: Engine, value: Parameter) {
  if (typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "number") {
    const number = Number.isFinite(value)
      ? String(value)
      : value < 0
        ? "-1e999"
        : "1e999";
    return `CAST(${number} AS ${engine === "sqlite" ? "REAL" : "DOUBLE"})`;
  }
  if (value.includes("\0")) {
    const hex = Buffer.from(value, "utf8").toString("hex");
    return engine === "duckdb"
      ? `decode(from_hex('${hex}'))`
      : `CAST(X'${hex}' AS TEXT)`;
  }
  return "'" + value.replaceAll("'", "''") + "'";
}

/** Uses the retained-table predicates and ordering on an explicitly live SQL source. */
export function selectionSql(
  engine: Engine,
  relation: Relations.Descriptor,
  request: Relations.ExportSelection,
  from: string,
) {
  const { columns, where, values, order } = selectRows(engine, relation, request);
  const names = new Set(
    tokenize(from, engine).tokens.map((token) => token.value.toLowerCase()),
  );
  let selected = "__mori_selection";
  while (names.has(selected)) {
    selected += "_";
  }
  const normalize = normalizedColumns(engine, relation.columns);
  const project = columns.map(
    (i) => `data.${field(i)} AS ${quote(relation.columns[i].name)}`,
  );
  let parameter = 0;
  const predicates = where.replaceAll("?", () => literal(engine, values[parameter++]));
  return `WITH ${selected} AS MATERIALIZED (
  SELECT ${normalize.join(", ")},
         row_number() OVER () AS rowid
  FROM ${from} AS source
)
SELECT ${project.join(", ")}
FROM ${selected} AS data${predicates ? "\n" + predicates.trimStart() : ""}
ORDER BY ${order};`;
}

function cell(value: unknown): string | null {
  if (value === null || typeof value === "string") {
    return value;
  }
  throw new Error("Expected SQL result text");
}

async function page(
  engine: Engine,
  relation: Source,
  request: Extract<Relations.Query, { kind: "page" }>,
  read: Read,
): Promise<Relations.Page> {
  const { columns, where, values, order } = selectRows(engine, relation, request);
  const live = relation.rows === undefined;
  const total =
    where || live
      ? Number((await read("SELECT count(*) FROM data" + where, values))[0][0])
      : relation.rows;
  const { offset, limit, encoding } = request;
  const result = {
    kind: "page" as const,
    total,
    offset,
    ...(encoding && { encoding }),
  };
  if (offset >= total) {
    return { ...result, rows: [] };
  }

  const projection = columns
    .map((i) =>
      encoding ? field(i) : display(engine, relation.columns[i].type, field(i)),
    )
    .join(", ");
  const fits = Relations.pageBudget();
  const rows = live
    ? await read(
        `SELECT ${projection} FROM data${where}${request.sort?.length ? " ORDER BY " + order : ""} LIMIT ? OFFSET ?`,
        [...values, limit, offset],
        encoding,
        fits,
      )
    : where || request.sort?.length
      ? await read(
          `SELECT ${projection} FROM data${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
          [...values, limit, offset],
          encoding,
          fits,
        )
      : await read(
          `SELECT ${projection} FROM data WHERE rowid ${engine === "duckdb" ? ">=" : ">"} ? ORDER BY rowid LIMIT ?`,
          [offset, limit],
          encoding,
          fits,
        );
  return { ...result, rows: rows.map((row) => row.map(cell)) };
}

const binCount = 10;

/**
 * An edge between two histogram bins at twelve significant digits, which keeps edges
 * apart and leaves out the rounding noise of the arithmetic, such as 40.129999999999995.
 */
const edge = (value: number) => String(Number(value.toPrecision(12)));

function intervals(min: string, max: string, scale: number | undefined) {
  if (scale !== undefined) {
    const low = scaled(min, scale)?.whole;
    const high = scaled(max, scale)?.whole;
    if (low === undefined || high === undefined || low >= high) {
      return [];
    }
    return [
      ...new Set(
        Array.from({ length: binCount + 1 }, (_, i) =>
          decimal(low + ((high - low) * BigInt(i)) / BigInt(binCount), scale),
        ),
      ),
    ];
  }
  const low = Number(min);
  const high = Number(max);
  if (!Number.isFinite(low) || !Number.isFinite(high) || low >= high) {
    return [];
  }
  return [
    ...new Set([
      min,
      ...Array.from({ length: binCount - 1 }, (_, i) => {
        const ratio = (i + 1) / binCount;
        return edge(low * (1 - ratio) + high * ratio);
      }),
      max,
    ]),
  ];
}

async function profile(
  engine: Engine,
  relation: Columns,
  request: Extract<Relations.Query, { kind: "profile" }>,
  read: Read,
): Promise<Relations.Profile> {
  const { column } = request;
  const name = field(column);
  const { type } = relation.columns[column];
  const { sql, values } = selection(engine, relation.columns, request);
  const columnText = display(engine, type, name);
  const minText = display(engine, type, `min(${name})`);
  const maxText = display(engine, type, `max(${name})`);
  const typeCounts =
    engine === "sqlite"
      ? `, count(CASE WHEN typeof(${name}) IN ('integer','real') THEN 1 END), count(CASE WHEN typeof(${name}) = 'integer' THEN 1 END)`
      : "";
  const [[minimum, maximum, ...counts]] = await read(
    `SELECT ${minText}, ${maxText}, count(*), count(${name}), count(DISTINCT ${name})${typeCounts} FROM data${sql}`,
    values,
  );
  const [total, nonnull, distinct, numeric, integers] = counts.map(Number);
  const present = sql ? " AND " : " WHERE ";
  const filtered = sql + present + `${name} IS NOT NULL`;
  const top =
    distinct === 0
      ? []
      : await read(
          `SELECT ${columnText}, count(*) AS frequency FROM data${filtered} GROUP BY ${name} ORDER BY frequency DESC, ${name} LIMIT 10`,
          values,
        );
  const min = cell(minimum);
  const max = cell(maximum);
  const result: Relations.Profile = {
    kind: "profile",
    column,
    total,
    distinct,
    nulls: total - nonnull,
    min,
    max,
    top: top.map(([value, count]) => ({ value: String(value), count: Number(count) })),
  };
  const scale =
    engine === "sqlite" ? (nonnull === integers ? 0 : undefined) : fixedScale(type);
  const canBin =
    engine === "sqlite"
      ? nonnull === numeric
      : scale !== undefined || type === "FLOAT" || type === "DOUBLE";
  if (!canBin || min === null || max === null) {
    return result;
  }

  const edges = intervals(min, max, scale);
  if (edges.length < 2) {
    return result;
  }
  const bounds = edges.slice(0, -1).map((low, i) => ({ low, high: edges[i + 1] }));
  const binPredicates = bounds.map(({ low, high }, i) => {
    const from = compare(engine, type, name, "gte", low);
    const to = compare(
      engine,
      type,
      name,
      i === bounds.length - 1 ? "lte" : "lt",
      high,
    );
    return {
      sql: `count(CASE WHEN (${from.sql}) AND (${to.sql}) THEN 1 END)`,
      values: [...from.values, ...to.values],
    };
  });
  const [frequencies] = await read(
    `SELECT ${binPredicates.map((bin) => bin.sql).join(", ")} FROM data${filtered}`,
    [...binPredicates.flatMap((bin) => bin.values), ...values],
  );
  return {
    ...result,
    bins: bounds.map((bin, i) => ({ ...bin, count: Number(frequencies[i]) })),
  };
}

export function query(
  engine: Engine,
  relation: Source,
  request: Relations.Query,
  read: Read,
): Promise<Relations.Result> {
  return request.kind === "page"
    ? page(engine, relation, request, read)
    : profile(engine, relation, request, read);
}

/** Applies the retained-relation predicates to catalog columns on a live connection. */
export function queryCatalog(
  engine: Engine,
  relation: Render.CatalogRelation,
  request: Relations.Query,
  read: Read,
): Promise<Relations.Result> {
  const reference = Render.reference(relation).map(quote).join(".");
  const columns = normalizedColumns(engine, relation.columns);
  const rowid =
    request.kind === "page" && request.sort?.length
      ? ", row_number() OVER () AS rowid"
      : "";
  const prefix = `WITH data AS (SELECT ${columns.join(", ")}${rowid} FROM ${reference} AS source) `;
  return query(engine, relation, request, (sql, parameters, encoding, fits) =>
    read(prefix + sql, parameters, encoding, fits),
  );
}
