/**
 * What an agent needs to know to work with Malloy notebooks and models.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";

/** The guide a Malloy host publishes as `mori.guide`. */
export const guide: Guide.Guide = {
  id: "mori.malloy",
  layer: "host",
  project_id: null,
  languages: null,
  source: "@mori/malloy",
  title: "Malloy notebooks and models",
  body: `A .malloynb notebook mixes Markdown cells, which start with \`>>>markdown\`, and Malloy cells. \`import "models/orders.malloy"\` brings in a model, and every .malloy model is a notebook of its own: change a source in its model so every notebook that imports it sees the change.

\`source:\` and \`query:\` cells define names later cells use, and \`run:\` cells show results. Givens are the parameters, declared under \`##! experimental.givens\` as \`given: region :: string is 'West'\` and read as \`$region\`. Change one with notebook_edit set_parameter and \`run: true\`, and the queries that read it rerun. notebook_render draws a query's result as the table people see.

Queries run on DuckDB and return tables. A result's \`table\` counts its rows and the output text shows only the first ones, so page the rest with relation_query.`,
};
