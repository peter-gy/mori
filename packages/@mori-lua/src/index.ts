/**
 * The Lua engine: reactive Lua documents with live bindings and drawings, each runtime a
 * worker thread that holds one Lua state.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may
 * import it. `@mori/lua/host` holds the implementation.
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/lua/host";

/** The Lua engine. */
export const engine: Engine.Engine = {
  kind: "lua",
  name: "Lua",
  description: "Lua documents with live bindings and drawings, evaluated in a worker",
  language: "lua",
  logos: ["lua"],
  extensions: ["lua"],
  // The Lua state lives in WebAssembly, whose file system is empty and its own.
  contained: true,
  guides: {
    host: {
      title: "Lua notebooks with live bindings and drawings",
      body: `Each runtime keeps one Lua state. A top-level \`local\` is a variable later cells read, and a name that starts with \`_\` stays private to its cell. Cells run in UTC.

\`local balls, restitution = 7, 0.86\` declares source parameters: change one with notebook_edit set_parameter. \`local gravity = mori.live(240, { min = 40, max = 800, step = 10 })\` declares a runtime binding, which shows under \`bindings\` while the runtime runs: change it with notebook_interact (\`binding\`), which starts the runtime when none runs, reruns the cells that read it, and keeps the source's starting value. A value outside the binding's range or off its step is refused, so read its \`control\` first. To change the starting value for everyone, rewrite the literal in the source instead.

\`draw.canvas\` cells draw SVG. notebook_read shows a drawing's title, labels, and legend as text, and notebook_render shows the drawing itself, so look at it there rather than following the stream frame by frame. \`mori.md\` renders Markdown. notebook_execute runs scratch Lua against the current state.`,
    },
    cells: `\`%%lua\` cells share one Lua state per run. A top-level \`local\` is a variable, tables from other engines arrive as arrays of row tables, \`mori.live\` declares a runtime binding, and \`draw.canvas\` draws SVG whose labels notebook_read shows as text and whose picture notebook_render shows.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
