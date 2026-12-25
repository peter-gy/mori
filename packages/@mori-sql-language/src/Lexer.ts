/**
 * Splits DuckDB and SQLite source into tokens that keep their UTF-16 positions in the
 * original source.
 *
 * @example
 * ```ts
 * import { readName, tokenize } from "@mori/sql-language/Lexer";
 *
 * const { tokens } = tokenize('SELECT * FROM "main".orders', "duckdb");
 * readName(tokens, 3)?.name; // "main.orders"
 * ```
 *
 * @module
 */

/** The SQL dialects the lexer reads. */
export type Dialect = "duckdb" | "sqlite";

/** A token and its `[start, end)` span in the source. */
export interface Token {
  kind: "word" | "identifier" | "string" | "symbol" | "number";
  value: string;
  start: number;
  end: number;
}

interface Issue {
  message: string;
  start: number;
  end: number;
}

/**
 * Splits `sql` into tokens, comment spans, and issues such as an unterminated string.
 *
 * The dialect decides which quotes delimit identifiers. Defaults to DuckDB.
 */
export function tokenize(sql: string, dialect?: Dialect) {
  const tokens: Array<Token> = [];
  const issues: Array<Issue> = [];
  const comments: Array<{ start: number; end: number }> = [];
  const word = /[\p{L}\p{N}_$]/u;
  let i = 0;

  while (i < sql.length) {
    const start = i;
    const c = sql[i++];

    if (/\s/.test(c)) {
      continue;
    }

    if (sql.startsWith("--", start)) {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end;
      comments.push({ start, end: i });
      continue;
    }

    if (sql.startsWith("/*", start)) {
      i++;
      let depth = 1;

      while (depth && i < sql.length) {
        if (sql.startsWith("*/", i)) {
          depth--;
          i += 2;
        } else if (dialect !== "sqlite" && sql.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else {
          i++;
        }
      }

      if (depth) {
        issues.push({ message: "Unterminated block comment", start, end: i });
      }
      comments.push({ start, end: i });
      continue;
    }

    let kind: Token["kind"] = "symbol";
    let value = c;

    const dollar =
      c === "$" &&
      dialect !== "sqlite" &&
      /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(start))?.[0];

    if (dollar) {
      const close = sql.indexOf(dollar, start + dollar.length);
      i = close < 0 ? sql.length : close + dollar.length;

      if (close < 0) {
        issues.push({ message: "Unterminated dollar string", start, end: i });
      }
      kind = "string";
      value = sql.slice(start, i);
    } else if (dialect !== "sqlite" && (c === "E" || c === "e") && sql[i] === "'") {
      i++;
      let closed = false;

      while (i < sql.length) {
        const ch = sql[i++];

        if (ch === "\\") {
          i = Math.min(sql.length, i + 1);
        } else if (ch === "'") {
          if (sql[i] === "'") {
            i++;
          } else {
            closed = true;
            break;
          }
        }
      }

      if (!closed) {
        issues.push({ message: "Unterminated escape string", start, end: i });
      }
      kind = "string";
      value = sql.slice(start, i);
    } else if (
      c === "'" ||
      c === '"' ||
      c === "`" ||
      (c === "[" && dialect === "sqlite")
    ) {
      const delimiter = c === "[" ? "]" : c;
      let closed = false;
      value = "";

      while (i < sql.length) {
        const char = sql[i++];

        if (char === delimiter) {
          if (c !== "[" && sql[i] === delimiter) {
            i++;
          } else {
            closed = true;
            break;
          }
        }

        value += char;
      }

      if (!closed) {
        issues.push({ message: "Unterminated quoted token", start, end: i });
      }
      kind = c === "'" ? "string" : "identifier";
    } else if (word.test(c)) {
      while (i < sql.length && word.test(sql[i])) {
        i++;
      }
      value = sql.slice(start, i);
      kind = /^\d/.test(c) ? "number" : "word";
    } else if (
      [
        "->>",
        "->",
        "::",
        "||",
        "<=",
        ">=",
        "<>",
        "!=",
        ":=",
        "==",
        "<<",
        ">>",
        "//",
        "**",
      ].some((op) => sql.startsWith(op, start))
    ) {
      i += sql.startsWith("->>", start) ? 2 : 1;
      value = sql.slice(start, i);
    }

    tokens.push({ kind, value, start, end: i });
  }

  return { tokens, issues, comments };
}

/** The token in upper case when it is a bare word, or an empty string otherwise. */
export const keyword = (t: Token | undefined) =>
  t?.kind === "word" ? t.value.toUpperCase() : "";

/** Whether the token can name an object, as a bare word or a quoted identifier. */
export const identifier = (t: Token | undefined) =>
  t?.kind === "word" || t?.kind === "identifier";

/** Quotes a name as a SQL identifier. */
export const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';

/** Requotes components containing dots so qualified names stay unambiguous. */
export const qualified = (parts: ReadonlyArray<string>) =>
  parts.map((p) => (/^[\p{L}_][\p{L}\p{N}_$]*$/u.test(p) ? p : quote(p))).join(".");

/**
 * Reads a dotted name that starts at token `i`, and answers its parts, its
 * {@link qualified} spelling, and the index after it. Answers undefined when token `i`
 * cannot start a name.
 */
export function readName(tokens: ReadonlyArray<Token>, i: number) {
  if (!identifier(tokens[i])) {
    return;
  }
  const parts = [tokens[i++].value];

  while (
    tokens[i]?.kind === "symbol" &&
    tokens[i].value === "." &&
    identifier(tokens[i + 1])
  ) {
    parts.push(tokens[i + 1].value);
    i += 2;
  }

  return { parts, name: qualified(parts), end: i };
}

/** A name as engines compare it, with its ASCII letters in lowercase. */
export const fold = (name: string) =>
  name.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
