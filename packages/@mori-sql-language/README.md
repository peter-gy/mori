# @mori/sql-language

`@mori/sql-language` tokenizes DuckDB and SQLite source and completes table, column, and binding names in a SQL editor, without a database engine, so browser clients and SQL hosts share one reading of SQL.

```ts
import * as Completion from "@mori/sql-language/Completion";

const sql = "SELECT  FROM orders";
const options = Completion.suggestions(sql, 7, catalog, ["totals"], true);
// options?.choices starts with the columns of `orders`, then keywords.
// options?.from and options?.to give the span the chosen text replaces.
```

`catalog` is the `mori.sql.catalog` reply of the notebook, or undefined before it arrives. Its `dialect` picks the identifier quoting, and DuckDB is the default. `bindings` are the result names other cells define, such as `totals`, which a query reads like tables. Pass `explicit: true` when the user asked for completion. Without it, completion waits for a prefix or a qualifier such as `o.` and answers undefined at an empty caret.

Completion reads the statement around the caret. It resolves aliases, common table expressions, and subqueries in that statement, and expands `*` when the catalog knows the columns. A caret inside a string or a comment answers undefined.

`@mori/sql-language/Lexer` exposes the tokenizer that `@mori/sql` uses to analyze and render cells. Each token keeps its UTF-16 span in the source, so an editor can map a token back to the text it came from.
