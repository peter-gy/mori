/** Static completion for SQL editors using the current database catalog. @module */
import type * as Sql from "@mori/protocol/Sql";
import {
  catalogQualifier,
  completionScope,
  reserved,
} from "./internal/completionScope.ts";
import { identifier, quote, tokenize } from "./internal/lexer.ts";

const keywords =
  "SELECT FROM WHERE JOIN ON GROUP BY ORDER BY HAVING LIMIT OFFSET AS DISTINCT WITH UNION ALL INSERT INTO UPDATE SET DELETE FROM CREATE TABLE CREATE VIEW ALTER TABLE DROP TABLE DROP VIEW IS NULL IS NOT NULL CASE WHEN THEN ELSE END".split(
    " ",
  );
const duckdb = ["QUALIFY", "PIVOT", "UNPIVOT", "SUMMARIZE", "DESCRIBE", "ILIKE"];
const sqlite = ["PRAGMA", "REPLACE", "GLOB", "EXPLAIN QUERY PLAN"];
const key = (name: string) => name.toLowerCase();
function countNames<T>(values: Iterable<T>, nameOf: (value: T) => string) {
  const counts = new Map<string, number>();
  for (const value of values) {
    const name = key(nameOf(value));
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}
const spell = (name: string) =>
  /^[a-z_][a-z_0-9]*$/i.test(name) && !reserved.has(name.toUpperCase())
    ? name
    : quote(name);

/** A labeled SQL object and the text to insert for it. */
export interface Completion {
  readonly label: string;
  readonly detail: string;
  readonly text: string;
}

/** Returns choices and their replacement span at a UTF-16 offset in SQL source. */
export function suggestions(
  sql: string,
  caret: number,
  catalog: Sql.Catalog | undefined,
  bindings: ReadonlyArray<string>,
  explicit: boolean,
) {
  if (caret < 0 || caret > sql.length) {
    return undefined;
  }

  const dialect = catalog?.dialect === "sqlite" ? "sqlite" : "duckdb";
  const { tokens, comments } = tokenize(sql, dialect);
  if (
    comments.some((token) => token.start < caret && caret <= token.end) ||
    tokens.some(
      (token) => token.kind === "string" && token.start < caret && caret <= token.end,
    )
  ) {
    return undefined;
  }

  const separator = (token: (typeof tokens)[number]) =>
    token.kind === "symbol" && token.value === ";";
  const start =
    tokens.findLastIndex((token) => separator(token) && token.end <= caret) + 1;
  const end = tokens.findIndex((token) => separator(token) && token.start >= caret);
  const statement = tokens.slice(start, end === -1 ? undefined : end);
  const current = statement.find(
    (token) => identifier(token) && token.start <= caret && caret <= token.end,
  );
  const from = current?.start ?? caret;
  const to = current?.end ?? caret;
  const prefixText = sql.slice(from, caret);
  const prefix = key(
    current?.kind === "identifier"
      ? (tokenize(prefixText, dialect).tokens[0]?.value ?? "")
      : prefixText,
  );
  const insertion = statement.findIndex((token) => token.end > from);
  const target = insertion === -1 ? statement.length : insertion;
  const qualifiers: Array<string> = [];
  let relationStart = target;
  while (
    statement[relationStart - 1]?.kind === "symbol" &&
    statement[relationStart - 1].value === "." &&
    identifier(statement[relationStart - 2])
  ) {
    qualifiers.unshift(key(statement[relationStart - 2].value));
    relationStart -= 2;
  }
  const qualifier = qualifiers.at(-1);

  if (!explicit && !prefixText && qualifier === undefined) {
    return undefined;
  }

  const relations = catalog?.relations ?? [];
  const scope = completionScope(statement, caret, relationStart, dialect, relations);
  const choices = new Map<string, Completion>();
  const insert = current?.kind === "identifier" ? quote : spell;
  const add = (label: string, detail: string, text = insert(label)) => {
    if (key(label).startsWith(prefix) && key(label) !== prefix && !choices.has(text)) {
      choices.set(text, { label, detail, text });
    }
  };

  if (scope.relationPosition) {
    const counts = countNames(relations, (item) => item.name);
    const temporary = new Set(
      relations.filter((item) => item.schema === "temp").map((item) => key(item.name)),
    );
    if (qualifier === undefined) {
      for (const cte of scope.ctes.values()) {
        const { kind, value } = cte.name;
        add(
          value,
          "Common table expression",
          kind === "identifier" ? quote(value) : insert(value),
        );
      }
    }
    for (const item of relations) {
      if (
        qualifier === undefined
          ? scope.ctes.has(key(item.name))
          : !catalogQualifier(item, qualifiers, dialect)
      ) {
        continue;
      }
      const sameName = (counts.get(key(item.name)) ?? 0) > 1;
      const reference =
        qualifier === undefined &&
        item.schema !== "temp" &&
        (item.schema !== "main" || sameName)
          ? item.reference
          : insert(item.name);
      add(item.name, `${item.schema} · ${item.kind}`, reference);
    }
    if (qualifier === undefined) {
      for (const name of catalog?.schemas ?? []) {
        add(name, "Schema", spell(name) + ".");
      }
      for (const name of bindings) {
        if (!scope.ctes.has(key(name)) && !temporary.has(key(name))) {
          add(name, "Notebook binding");
        }
      }
    }
  } else {
    const sources =
      qualifier === undefined
        ? scope.sources
        : scope.sources.filter((source) => key(source.alias) === qualifier);
    const columnsOf = (source: (typeof sources)[number]) =>
      source.projection.columns.filter((column) => column !== undefined);
    const counts = countNames(sources.flatMap(columnsOf), (column) => column.name);
    for (const source of sources) {
      const columns = columnsOf(source);
      const local = countNames(columns, (column) => column.name);
      for (const column of columns) {
        const name = key(column.name);
        if ((local.get(name) ?? 0) > 1) {
          continue;
        }
        const duplicate = (counts.get(name) ?? 0) > 1;
        if (duplicate && (qualifier !== undefined || source.alias === "")) {
          continue;
        }
        const text = column.quoted ? quote(column.name) : insert(column.name);
        add(
          column.name,
          column.type || source.alias || "Column",
          duplicate ? spell(source.alias) + "." + text : text,
        );
      }
    }
    if (qualifier === undefined && current?.kind !== "identifier") {
      for (const word of dialect === "sqlite"
        ? [...keywords, ...sqlite]
        : [...keywords, ...duckdb]) {
        add(word, "SQL keyword", word);
      }
    }
  }

  return { from, to, choices: [...choices.values()].slice(0, 10) };
}
