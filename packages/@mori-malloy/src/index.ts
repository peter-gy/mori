/**
 * The Malloy engine: Malloy documents and models whose queries run on DuckDB.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may
 * import it. `@mori/malloy/host` holds the implementation.
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/malloy/host";

/** The Malloy engine. */
export const engine: Engine.Engine = {
  kind: "malloy",
  name: "Malloy",
  description: "Malloy documents and models whose queries run on DuckDB",
  language: "malloy",
  logos: ["malloy", "duckdb"],
  extensions: ["malloynb", "malloy"],
  guides: {
    host: {
      title: "Malloy notebooks and models",
      body: `A .malloynb notebook mixes Markdown cells, which start with \`>>>markdown\`, and Malloy cells. \`import "models/orders.malloy"\` brings in a model, and every .malloy model is a notebook of its own: change a source in its model so every notebook that imports it sees the change.

\`source:\` and \`query:\` cells define names later cells use, and \`run:\` cells show results. Givens are the parameters, declared under \`##! experimental.givens\` as \`given: region :: string is 'West'\` and read as \`$region\`. Change one with notebook_edit set_parameter and \`run: true\`, and the queries that read it rerun. notebook_render draws a query's result as the table people see.

Queries run on DuckDB and return tables. A result's \`table\` counts its rows and the output text shows only the first ones, so page the rest with data_query (\`table\`).`,
    },
    cells: `\`%%malloy\` cells define sources and queries over linked models, and read values from other engines as givens such as \`$attending\`. Givens declared in the notebook under \`##! experimental.givens\` are source parameters you change with notebook_edit set_parameter.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
