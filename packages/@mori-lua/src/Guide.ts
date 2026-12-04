/**
 * What an agent needs to know to work with Lua notebooks.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";

/** The guide a Lua host publishes as `mori.guide`. */
export const guide: Guide.Guide = {
  id: "mori.lua",
  layer: "host",
  project_id: null,
  languages: null,
  source: "@mori/lua",
  title: "Lua notebooks with live inputs and drawings",
  body: `Each runtime keeps one Lua state. A top-level \`local\` is a variable later cells read, and a name that starts with \`_\` stays private to its cell.

\`local balls, restitution = 7, 0.86\` declares source parameters: change one with notebook_edit set_parameter. \`local gravity = mori.live(240, { min = 40, max = 800, step = 10 })\` declares a runtime binding, which shows under \`bindings\` while the runtime runs: change it with binding_commit, which starts the runtime when none runs, reruns the cells that read it, and keeps the source's starting value. A value outside the binding's range or off its step is refused, so read its \`control\` first. To change the starting value for everyone, rewrite the literal in the source instead.

\`draw.canvas\` cells draw SVG. notebook_read shows a drawing's title, labels, and legend as text, and notebook_render shows the drawing itself, so look at it there rather than following the stream frame by frame. \`mori.md\` renders Markdown. runtime_execute runs scratch Lua against the current state.`,
};
