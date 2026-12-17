/**
 * What an agent needs to know to work with composite notebooks. Each engine's own
 * declaration carries the guide for its cells.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";
import type { Engine } from "./internal/engines.ts";

/** Lists the markers the host can run with its installed engines. */
export function guide(engines: ReadonlyArray<Engine>): Guide.Guide {
  const markers = [...engines.map((engine) => engine.kind), "md", "link"].map(
    (kind) => "`%%" + kind + "`",
  );
  return {
    id: "mori.compose",
    layer: "host",
    project_id: null,
    languages: null,
    source: "@mori/compose",
    title: "Composite notebooks",
    body: `A composite notebook's cells run in different engines, and the first line of each cell names it: ${markers.slice(0, -1).join(", ")}, or ${markers.at(-1)}. Keep that line when you replace a cell. Cells share one graph of names. A cell can read the values another engine defines. Each engine's guide describes its syntax and how it represents values.

A \`%%link\` cell binds names from a notebook on another host: \`%%link sql:../sql/research_graph.sqlite\` followed by lines such as \`papers = papers\`. Each line imports a name the source must bind, so read the source notebook to check it does. \`links\` in notebook_read shows each link's status and freshness, and a link resolves only for a source the host was granted. A link to another composite on this host runs the cells of it that bind the names, and waits for a run of it in progress, so running a cell downstream of a link is enough. Change a linked notebook on its own host, not here.

A run across engines returns \`engines\`, the engines its plan used in order, which answers which engines a change reran. notebook_render draws a frame or the whole canvas, every engine's results side by side as people see them. Use \`bindings\` to inspect live inputs and notebook_interact (\`input\`) to answer a pending prompt.

This host does not evaluate scratch \`code\` in notebook_run: explore with a new cell, run it, and delete it when you are done.`,
  };
}
