/**
 * The SQL engine: DuckDB and SQLite databases, and tabular files, as reactive
 * documents whose tables, views, and queries form the graph.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may
 * import it. `@mori/sql/host` holds the implementation.
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/sql/host";

/** How a SQL host opens its databases and writes its cells. */
export interface Settings {
  /** Permit persistent changes in file-backed databases. Defaults to false. */
  readonly readWrite?: boolean | undefined;
  /** Accepts browser uploads into the project's directory. Defaults to false. */
  readonly allowImport?: boolean | undefined;
  /** Engine for new scratch documents, each with its own database. Defaults to DuckDB. */
  readonly scratchEngine?: "duckdb" | "sqlite" | undefined;
  /** Engine that serves tabular files. Defaults to the scratch engine. */
  readonly dataEngine?: "duckdb" | "sqlite" | undefined;
  /** How generated SQL cells are written. Defaults to `mo-sql`. */
  readonly cellFormat?: "mo-sql" | "raw" | undefined;
}

/** The SQL engine with `settings`. */
export const make = (settings: Settings = {}): Engine.Engine => ({
  kind: "sql",
  name: "DuckDB + SQLite",
  description: "SQL databases and tabular data as reactive computation graphs",
  language: "sql",
  logos: ["duckdb", "sqlite"],
  extensions: ["duckdb", "sqlite", "sqlite3", "db"],
  // A composite's cells run on a database in memory that may open no file.
  contained: true,
  guides: {
    host: {
      title: "SQL notebooks on DuckDB and SQLite",
      body: `A SQL notebook belongs to one DuckDB or SQLite database, or to a scratch database. It opens with your query cells, then one cell per table and view, named like \`shop__orders\` for \`shop.orders\`.

Read the schema with data_query (\`schema\`) before you write SQL. It lists every relation with its column names, and with \`relations\`, their column types, view definitions, and the reference and revision data_query (\`relation\`) pages rows with. The dialect follows the file: DuckDB for .duckdb, SQLite for .sqlite. Try the exact code of a cell with data_query (\`draft\`), which changes nothing and reads a parameter such as \`{since}\` from its cell.

Write a query cell in marimo's form, so later cells read its result by name, and give the cell the same name:

    top_customers = mo.sql(f"""SELECT name, count(*) AS orders FROM shop.orders WHERE placed_at >= {since}::DATE GROUP BY 1""")

\`{since}\` reads a parameter cell such as \`since = '2024-01-01'\`. Change a parameter with notebook_edit set_parameter and \`run: true\`, and every query that reads it reruns in the same run.

A result is a table. Its \`table\` names the columns and counts the rows, and the output text shows only the first rows, so page the rest with data_query (\`table\`). notebook_render draws a result as people see it, with each column's distribution above its first rows.

The database opens read-only. notebook_save writes your cells to \`<database>.mori.json\` beside it and leaves the data as it is.`,
    },
    cells: `\`%%sql\` cells run on an in-memory DuckDB. A cell whose body is a query binds its result to the cell's name, and \`name = mo.sql(f"""...""")\` binds it to \`name\`. \`{venue}\` interpolates a value any engine bound, and a linked table is a relation under its local name. \`since_year = 2021\` declares a source parameter.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then((module: typeof Host) =>
      module.make(settings),
    ),
});

/** The SQL engine with its default settings. */
export const engine: Engine.Engine = make();
