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
  "AS",
  "BETWEEN",
  "BY",
  "CASE",
  "CAST",
  "DISTINCT",
  "ELSE",
  "EXCEPT",
  "EXISTS",
  "FROM",
  "HAVING",
  "IN",
  "INTERSECT",
  "JOIN",
  "LIMIT",
  "NOT",
  "OFFSET",
  "ON",
  "OR",
  "SELECT",
  "THEN",
  "UNION",
  "USING",
  "VALUES",
  "WHEN",
  "WHERE",
]);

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

function readOnlySelect(sql: string, dialect: Dialect) {
  const [stmt, extra] = Analysis.splitStatements(sql, dialect);
  if (!stmt || extra || !["SELECT", "WITH"].includes(keyword(stmt.tokens[0]))) {
    return undefined;
  }
  const tokens = stmt.tokens;
  const { aliases, select } = ctes(tokens);
  if (keyword(tokens[select]) !== "SELECT") {
    return undefined;
  }
  // Unknown calls may be volatile, extension functions, or user-defined macros.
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
      identifier(token) &&
      symbol(tokens[i + 1], "(") &&
      (symbol(tokens[i - 1], ".") ||
        (!groupingWords.has(word) && !aliases.has(i) && !materialized))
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

export function liveSource(
  dialect: Dialect,
  source: Source,
  definitions: ReadonlyArray<Definition>,
) {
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
    const select = readOnlySelect(sql, dialect);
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
