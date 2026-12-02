/** Resolves the live source of a retained SQL result before generating a selection. @module */
import * as Analysis from "../SqlAnalysis.ts";
import {
  identifier,
  keyword,
  quote,
  readName,
  tokenize,
} from "@mori/sql-language/Lexer";
import type { Dialect, Token } from "@mori/sql-language/Lexer";

export interface Definition {
  readonly reference: ReadonlyArray<string>;
  readonly sql: string;
  readonly kind: "table" | "view";
}

/** Reads the catalog a selection replays against. */
export interface Catalog {
  readonly selectionSources: (
    signal: AbortSignal,
  ) => Promise<ReadonlyArray<Definition>>;
  /**
   * Answers which of the named functions the engine guarantees return the same
   * result for the same arguments. Lowercase names in, lowercase names out.
   */
  readonly stableFunctions?:
    | ((
        names: ReadonlyArray<string>,
        signal: AbortSignal,
      ) => Promise<ReadonlyArray<string>>)
    | undefined;
}

export type Source =
  | { readonly kind: "catalog"; readonly reference: ReadonlyArray<string> }
  | {
      readonly kind: "select";
      readonly sql: string;
      readonly binding?: string | undefined;
    };

const unsafeWords = new Set([
  "ATTACH",
  "CALL",
  "COPY",
  "CREATE",
  "DELETE",
  "DETACH",
  "DROP",
  "EXPORT",
  "IMPORT",
  "INSERT",
  "INSTALL",
  "INTO",
  "LOAD",
  "MERGE",
  "NEXT",
  "PRAGMA",
  "REPLACE",
  "RETURNING",
  "SAMPLE",
  "TABLESAMPLE",
  "UPDATE",
  "VACUUM",
  "CURRENT_CATALOG",
  "CURRENT_DATE",
  "CURRENT_ROLE",
  "CURRENT_SCHEMA",
  "CURRENT_TIME",
  "CURRENT_TIMESTAMP",
  "CURRENT_USER",
  "LOCALTIME",
  "LOCALTIMESTAMP",
  "SESSION_USER",
  "USER",
]);

const groupingWords = new Set([
  "ALL",
  "AND",
  "ANY",
  "AS",
  "BETWEEN",
  "BY",
  "CASE",
  "CAST",
  "DISTINCT",
  "ELSE",
  "EXCEPT",
  "EXISTS",
  "FILTER",
  "FROM",
  "GROUP",
  "HAVING",
  "IN",
  "INTERSECT",
  "JOIN",
  "LATERAL",
  "LIMIT",
  "NOT",
  "OFFSET",
  "ON",
  "OR",
  "OVER",
  "SELECT",
  "SOME",
  "THEN",
  "UNION",
  "USING",
  "VALUES",
  "WHEN",
  "WHERE",
]);

// SQLite marks its date and time functions deterministic, yet `'now'`, `'localtime'`
// and `'utc'` make a call read the clock or the time zone, as does a call without a
// time value. Each name maps to the arguments a call needs to carry one.
const sqliteClock = new Map([
  ["date", 1],
  ["datetime", 1],
  ["julianday", 1],
  ["strftime", 2],
  ["time", 1],
  ["timediff", 2],
  ["unixepoch", 1],
]);
const clockArgument = /^(?:now|localtime|utc)$/i;

const symbol = (token: Token | undefined, value: string) =>
  token?.kind === "symbol" && token.value === value;
const fold = (name: string) =>
  name.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());

function groups(tokens: ReadonlyArray<Token>) {
  const stack: Array<number> = [];
  const closes = new Map<number, number>();
  for (const [i, token] of tokens.entries()) {
    if (symbol(token, "(")) {
      stack.push(i);
    } else if (symbol(token, ")")) {
      const open = stack.pop();
      if (open !== undefined) {
        closes.set(open, i);
      }
    }
  }
  return closes;
}

const call = (tokens: ReadonlyArray<Token>, i: number) =>
  identifier(tokens[i]) &&
  symbol(tokens[i + 1], "(") &&
  !groupingWords.has(keyword(tokens[i]));

/** The names `sql` calls as functions, folded to lowercase. */
function calls(sql: string, dialect: Dialect) {
  const { tokens } = tokenize(sql, dialect);
  return tokens.flatMap((token, i) => (call(tokens, i) ? [fold(token.value)] : []));
}

function ctes(tokens: ReadonlyArray<Token>) {
  const closes = groups(tokens);
  const aliases = new Set<number>();
  let select = 0;
  for (const [i, token] of tokens.entries()) {
    if (keyword(token) !== "WITH") {
      continue;
    }
    let at = i + (keyword(tokens[i + 1]) === "RECURSIVE" ? 2 : 1);
    while (identifier(tokens[at])) {
      const alias = at++;
      const columns = closes.get(at);
      if (columns !== undefined) {
        at = columns + 1;
      }
      if (keyword(tokens[at++]) !== "AS") {
        break;
      }
      if (keyword(tokens[at]) === "NOT") {
        at += 1;
      }
      if (keyword(tokens[at]) === "MATERIALIZED") {
        at += 1;
      }
      const body = closes.get(at);
      if (body === undefined) {
        break;
      }
      aliases.add(alias);
      at = body + 1;
      if (!symbol(tokens[at], ",")) {
        break;
      }
      at += 1;
    }
    if (i === 0) {
      select = at;
    }
  }
  return { aliases, select };
}

function readOnlySelect(sql: string, dialect: Dialect, stable: ReadonlySet<string>) {
  const [stmt, extra] = Analysis.splitStatements(sql, dialect);
  if (!stmt || extra || !["SELECT", "WITH"].includes(keyword(stmt.tokens[0]))) {
    return undefined;
  }
  const tokens = stmt.tokens;
  const { aliases, select } = ctes(tokens);
  if (keyword(tokens[select]) !== "SELECT") {
    return undefined;
  }
  const closes = groups(tokens);
  // A call replays only when the engine vouches for it. Other calls may be volatile,
  // read the clock, or name a user's macro or an extension function.
  const replays = (i: number) => {
    const name = fold(tokens[i].value);
    if (!stable.has(name)) {
      return false;
    }
    const needs = dialect === "sqlite" ? sqliteClock.get(name) : undefined;
    if (needs === undefined) {
      return true;
    }
    const close = closes.get(i + 1) ?? i + 2;
    let count = close > i + 2 ? 1 : 0;
    for (let at = i + 2; at < close; at += 1) {
      const token = tokens[at];
      if (token.kind !== "word" && clockArgument.test(token.value)) {
        return false;
      }
      count += symbol(token, ",") ? 1 : 0;
      at = closes.get(at) ?? at;
    }
    return count >= needs;
  };
  for (const [i, token] of tokens.entries()) {
    const word = keyword(token);
    if (unsafeWords.has(word) || symbol(token, "?") || word.startsWith("$")) {
      return undefined;
    }
    const materialized =
      word === "MATERIALIZED" &&
      (keyword(tokens[i - 1]) === "AS" ||
        (keyword(tokens[i - 1]) === "NOT" && keyword(tokens[i - 2]) === "AS"));
    if (
      call(tokens, i) &&
      (symbol(tokens[i - 1], ".") || (!aliases.has(i) && !materialized && !replays(i)))
    ) {
      return undefined;
    }
    if (
      (word === "FROM" || word === "JOIN") &&
      !identifier(tokens[i + 1]) &&
      !symbol(tokens[i + 1], "(")
    ) {
      return undefined;
    }
  }
  const info = Analysis.analyzeCell(stmt.sql, dialect);
  return info.statementKind === "select" && info.diagnostics.length === 0
    ? { sql: stmt.sql, refs: info.refs }
    : undefined;
}

function matches(reference: ReadonlyArray<string>, name: ReadonlyArray<string>) {
  return (
    name.length <= reference.length &&
    name.every(
      (part, index) => fold(part) === fold(reference.at(index - name.length) ?? ""),
    )
  );
}

function resolve(definitions: ReadonlyArray<Definition>, name: ReadonlyArray<string>) {
  const candidates = definitions.filter((definition) =>
    matches(definition.reference, name),
  );
  if (candidates.length === 1) {
    return candidates[0];
  }
  if (name.length === 1) {
    // Both engines look in the temporary schema before the default persistent schema.
    const temporary = candidates.find((item) => item.reference[0] === "temp");
    const main = candidates.filter((item) => item.reference.at(-2) === "main");
    return temporary ?? (main.length === 1 ? main[0] : undefined);
  }
  return undefined;
}

/**
 * Resolves `source` against the current catalog, or answers undefined when Mori cannot
 * verify that replaying it reads the same relation.
 */
export async function liveSource(
  dialect: Dialect,
  source: Source,
  catalog: Catalog,
  signal: AbortSignal,
) {
  const definitions = await catalog.selectionSources(signal);
  const names = new Set(
    [
      source.kind === "select" ? source.sql : "",
      ...definitions.filter((item) => item.kind === "view").map((item) => item.sql),
    ].flatMap((sql) => calls(sql, dialect)),
  );
  const stable = new Set(
    names.size > 0 && catalog.stableFunctions
      ? await catalog.stableFunctions([...names], signal)
      : [],
  );
  const checked = new Map<Definition, boolean>();
  const isStable = (definition: Definition): boolean => {
    const known = checked.get(definition);
    if (known !== undefined) {
      return known;
    }
    checked.set(definition, false);
    const { tokens } = tokenize(definition.sql, dialect);
    const stable =
      definition.kind === "table"
        ? keyword(tokens[1]) !== "VIRTUAL" &&
          !tokens.some(
            (token, index) =>
              keyword(token) === "GENERATED" ||
              (keyword(token) === "AS" && symbol(tokens[index + 1], "(")),
          )
        : viewIsStable(definition.sql, tokens);
    checked.set(definition, stable);
    return stable;
  };
  const viewIsStable = (sql: string, tokens: ReadonlyArray<Token>) => {
    const afterAs = tokens.find((token) => keyword(token) === "AS")?.end;
    return afterAs !== undefined && query(sql.slice(afterAs)) !== undefined;
  };
  const query = (sql: string) => {
    const select = readOnlySelect(sql, dialect, stable);
    return select &&
      select.refs.every((ref) => {
        const name = readName(tokenize(ref, dialect).tokens, 0)?.parts;
        const candidates = name
          ? definitions.filter((item) => matches(item.reference, name))
          : [];
        return candidates.length > 0 && candidates.every(isStable);
      })
      ? select.sql
      : undefined;
  };

  const verified = (from: string) => ({
    from,
    identity: JSON.stringify(
      [...checked.keys()]
        .map(({ reference, sql }) => JSON.stringify([reference, sql]))
        .toSorted(),
    ),
  });

  if (source.kind === "catalog") {
    const relation = resolve(definitions, source.reference);
    return relation && isStable(relation)
      ? verified(source.reference.map(quote).join("."))
      : undefined;
  }
  const sql = query(source.sql);
  if (sql === undefined) {
    return undefined;
  }
  if (source.binding === undefined) {
    return verified(`(\n${sql}\n)`);
  }
  const relation = resolve(definitions, [source.binding]);
  return relation?.kind === "view" &&
    relation.reference[0] === "temp" &&
    isStable(relation)
    ? verified(quote(source.binding))
    : undefined;
}
