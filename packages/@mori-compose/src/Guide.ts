/**
 * What an agent needs to know to work with composite notebooks, and with each engine's
 * cells in them.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";

/** The guide a composite host publishes as `mori.guide`. */
export const guide: Guide.Guide = {
  id: "mori.compose",
  layer: "host",
  project_id: null,
  languages: null,
  source: "@mori/compose",
  title: "Composite notebooks",
  body: `A composite notebook's cells run in different engines, and the first line of each cell names it: \`%%sql\`, \`%%python\`, \`%%js\`, \`%%lua\`, \`%%malloy\`, \`%%hurl\`, \`%%r\`, \`%%md\`, or \`%%link\`. Keep that line when you replace a cell. Every engine shares one graph of names, so a \`%%js\` cell reads a table a \`%%sql\` cell defines as an array of row objects, a \`%%r\` cell receives it as a data.frame, and a \`%%malloy\` cell reads a JavaScript number as \`$attending\`. A name that starts with \`_\` (or \`.\` in R) stays private to its cell.

A \`%%link\` cell binds names from a notebook on another host: \`%%link sql:../sql/research_graph.sqlite\` followed by lines such as \`papers = papers\`. Each line imports a name the source must bind, so read the source notebook to check it does. \`links\` in notebook_read shows each link's status and freshness, and a link resolves only for a source the host was granted. A link to another composite on this host runs the cells of it that bind the names, and waits for a run of it in progress, so running a cell downstream of a link is enough. Change a linked notebook on its own host, not here.

A run across engines returns \`engines\`, the engines its plan used in order, which answers which engines a change reran. notebook_render draws a frame or the whole canvas, every engine's results side by side as people see them. Bindings from any engine show under \`bindings\`, and a \`%%python\` cell that calls input() pauses its run until you answer with input_reply.

This host has no runtime_execute: explore with a new cell, run it, and delete it when you are done.`,
};

/** The guide for each engine's cells, published by a composite host that runs it. */
export const engines: Readonly<
  Record<"sql" | "js" | "lua" | "malloy" | "hurl" | "r" | "python", Guide.Guide>
> = {
  sql: {
    id: "mori.compose.sql",
    layer: "engine",
    project_id: null,
    languages: ["sql"],
    source: "@mori/compose",
    title: "%%sql cells",
    body: `\`%%sql\` cells run on an in-memory DuckDB. A cell whose body is a query binds its result to the cell's name, and \`name = mo.sql(f"""...""")\` binds it to \`name\`. \`{venue}\` interpolates a value any engine bound, and a linked table is a relation under its local name. \`since_year = 2021\` declares a source parameter.`,
  },
  js: {
    id: "mori.compose.js",
    layer: "engine",
    project_id: null,
    languages: ["javascript"],
    source: "@mori/compose",
    title: "%%js cells",
    body: `\`%%js\` cells are reactive JavaScript: a top-level \`const\` is a variable, tables from other engines arrive as arrays of row objects, and \`mori.live(value, { min, max, step })\` declares a runtime binding you change with binding_commit. \`md\` and \`html\` templates render the output.`,
  },
  lua: {
    id: "mori.compose.lua",
    layer: "engine",
    project_id: null,
    languages: ["lua"],
    source: "@mori/compose",
    title: "%%lua cells",
    body: `\`%%lua\` cells share one Lua state per run. A top-level \`local\` is a variable, tables from other engines arrive as arrays of row tables, \`mori.live\` declares a runtime binding, and \`draw.canvas\` draws SVG whose labels notebook_read shows as text and whose picture notebook_render shows.`,
  },
  malloy: {
    id: "mori.compose.malloy",
    layer: "engine",
    project_id: null,
    languages: ["malloy"],
    source: "@mori/compose",
    title: "%%malloy cells",
    body: `\`%%malloy\` cells define sources and queries over linked models, and read values from other engines as givens such as \`$attending\`. Givens declared in the notebook under \`##! experimental.givens\` are source parameters you change with notebook_edit set_parameter.`,
  },
  hurl: {
    id: "mori.compose.hurl",
    layer: "engine",
    project_id: null,
    languages: ["hurl"],
    source: "@mori/compose",
    title: "%%hurl cells",
    body: `\`%%hurl\` cells send HTTP requests written in Hurl. \`{{name}}\` reads a value any engine bound, a list or an object as its JSON text, and a capture such as \`rows: jsonpath "$"\` binds a value other engines read, so a JSON array of objects arrives in \`%%sql\` and \`%%malloy\` as a table. A GET or GraphQL query reruns when what it reads changes. A POST, PUT, PATCH, DELETE, or GraphQL mutation is manual: it runs only when runtime_run names it, never from notebook_edit with \`run: true\`. A cell that reads it while it is not current shows \`waits_for\` and keeps its result, and naming that cell skips it with reason \`manual\` until the manual cell ran. The host provides names such as \`{{github}}\` and secrets such as \`{{js_token}}\` whose values never show.`,
  },
  r: {
    id: "mori.compose.r",
    layer: "engine",
    project_id: null,
    languages: ["r"],
    source: "@mori/compose",
    title: "%%r cells",
    body: `\`%%r\` cells share one R process per runtime. A top-level \`<-\` binds a value other engines read, and a name that starts with \`.\` stays private. A table from another engine arrives as a data.frame, an object as a named list, and a data.frame leaves as a table. A call such as \`c()\` or \`n()\` keeps R's function even when another engine binds that name. Attach packages with \`library()\` in a setup cell, and style charts with \`theme_mori()\`, \`scale_colour_mori()\`, \`scale_fill_mori()\`, and colors from \`mori$theme\`, so they follow the reader's theme. \`mori$live\` declares a runtime binding.`,
  },
  python: {
    id: "mori.compose.python",
    layer: "engine",
    project_id: null,
    languages: ["python"],
    source: "@mori/compose",
    title: "%%python cells",
    body: `\`%%python\` cells run in a private marimo kernel. A top-level assignment binds a variable, tables from other engines arrive as lists of dicts, and \`input()\` asks a question that pauses the run until input_reply answers it.`,
  },
};
