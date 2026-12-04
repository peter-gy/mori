/**
 * What an agent needs to know to work with SQL notebooks, published by every SQL host.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";

/** The guide a SQL host publishes as `mori.guide`. */
export const guide: Guide.Guide = {
  id: "mori.sql",
  layer: "host",
  project_id: null,
  languages: null,
  source: "@mori/sql",
  title: "SQL notebooks on DuckDB and SQLite",
  body: `A SQL notebook belongs to one DuckDB or SQLite database, or to a scratch database. It opens with your query cells, then one cell per table and view, named like \`shop__orders\` for \`shop.orders\`.

Read the schema with sql_catalog before you write SQL. It lists every relation with its column names, and with \`relations\`, their column types, view definitions, and the reference and revision sql_catalog_query pages rows with. The dialect follows the file: DuckDB for .duckdb, SQLite for .sqlite. Try the exact code of a cell with sql_preview, which changes nothing and reads a parameter such as \`{since}\` from its cell.

Write a query cell in marimo's form, so later cells read its result by name, and give the cell the same name:

    top_customers = mo.sql(f"""SELECT name, count(*) AS orders FROM shop.orders WHERE placed_at >= {since}::DATE GROUP BY 1""")

\`{since}\` reads a parameter cell such as \`since = '2024-01-01'\`. Change a parameter with notebook_edit set_parameter and \`run: true\`, and every query that reads it reruns in the same run.

A result is a table. Its \`table\` names the columns and counts the rows, and the output text shows only the first rows, so page the rest with relation_query. notebook_render draws a result as people see it, with each column's distribution above its first rows.

The database opens read-only. notebook_save writes your cells to \`<database>.mori.json\` beside it and leaves the data as it is.`,
};
