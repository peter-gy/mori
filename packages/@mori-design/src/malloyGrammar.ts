/**
 * Malloy's TextMate grammar from `@malloydata/syntax-highlight`, as a Shiki language.
 *
 * The grammar colors the SQL in `duckdb.sql("""…""")` with Shiki's SQL grammar, which
 * the highlighter loads beside it.
 *
 * @module
 */
import type { LanguageRegistration } from "shiki/core";
import grammar from "@malloydata/syntax-highlight/grammars/malloy/malloy.tmGrammar.json" with { type: "json" };

const malloy: Array<LanguageRegistration> = [
  { ...grammar, name: "malloy", embeddedLangsLazy: ["sql"] },
];

export default malloy;
