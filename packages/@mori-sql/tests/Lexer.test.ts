/** Tokens of finished and unfinished SQL. */
import { expect, it } from "vite-plus/test";
import { tokenize } from "@mori/sql-language/Lexer";

const parts = [
  "a",
  "1",
  " ",
  "\n",
  "'",
  '"',
  "`",
  "[",
  "]",
  "--",
  "/*",
  "*/",
  "$$",
  "E'",
  "\\",
  ";",
];

it("covers every character once, whatever is left open", () => {
  const wrong: Array<unknown> = [];

  for (const a of parts) {
    for (const b of parts) {
      for (const c of parts) {
        for (const d of parts) {
          const sql = a + b + c + d;

          for (const dialect of ["duckdb", "sqlite"] as const) {
            const { tokens, comments } = tokenize(sql, dialect);
            const spans = [...tokens, ...comments].toSorted(
              (x, y) => x.start - y.start,
            );
            let at = 0;
            const isCovered = spans.every(({ start, end }) => {
              const gap = sql.slice(at, start);
              const holds = start >= at && end > start && gap.trim() === "";
              at = end;
              return holds;
            });

            if (!isCovered || at > sql.length || sql.slice(at).trim() !== "") {
              wrong.push([sql, dialect]);
            }
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

const kinds = (dialect?: "duckdb" | "sqlite") =>
  tokenize("[a]", dialect).tokens.map((token) => token.kind);

it("reads brackets as a list, as DuckDB does, unless the dialect is SQLite", () => {
  expect(kinds()).toEqual(["symbol", "word", "symbol"]);
  expect(kinds("duckdb")).toEqual(kinds());
  expect(kinds("sqlite")).toEqual(["identifier"]);
});
