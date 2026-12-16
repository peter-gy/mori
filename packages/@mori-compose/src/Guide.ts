/**
 * What an agent needs to know to work with composite notebooks. Each engine's own
 * declaration carries the guide for its cells.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";
import * as Engines from "./Engines.ts";

/** The markers a cell's first line may hold, as the guide lists them. */
const markers = [...Engines.engines.map((engine) => engine.kind), "md", "link"].map(
  (kind) => "`%%" + kind + "`",
);

/** The guide a composite host publishes as `mori.guide`. */
export const guide: Guide.Guide = {
  id: "mori.compose",
  layer: "host",
  project_id: null,
  languages: null,
  source: "@mori/compose",
  title: "Composite notebooks",
  body: `A composite notebook's cells run in different engines, and the first line of each cell names it: ${markers.slice(0, -1).join(", ")}, or ${markers.at(-1)}. Keep that line when you replace a cell. Every engine shares one graph of names, so a \`%%js\` cell reads a table a \`%%sql\` cell defines as an array of row objects, a \`%%r\` cell receives it as a data.frame, and a \`%%malloy\` cell reads a JavaScript number as \`$attending\`. A name that starts with \`_\` (or \`.\` in R) stays private to its cell.

A \`%%link\` cell binds names from a notebook on another host: \`%%link sql:../sql/research_graph.sqlite\` followed by lines such as \`papers = papers\`. Each line imports a name the source must bind, so read the source notebook to check it does. \`links\` in notebook_read shows each link's status and freshness, and a link resolves only for a source the host was granted. A link to another composite on this host runs the cells of it that bind the names, and waits for a run of it in progress, so running a cell downstream of a link is enough. Change a linked notebook on its own host, not here.

A run across engines returns \`engines\`, the engines its plan used in order, which answers which engines a change reran. notebook_render draws a frame or the whole canvas, every engine's results side by side as people see them. Bindings from any engine show under \`bindings\`, and a \`%%python\` cell that calls input() pauses its run until you answer with input_reply.

This host has no runtime_execute: explore with a new cell, run it, and delete it when you are done.`,
};
