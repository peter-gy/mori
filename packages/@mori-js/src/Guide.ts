/**
 * What an agent needs to know to work with JavaScript notebooks.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";

/** The guide a JavaScript host publishes as `mori.guide`. */
export const guide: Guide.Guide = {
  id: "mori.js",
  layer: "host",
  project_id: null,
  languages: null,
  source: "@mori/js",
  title: "JavaScript notebooks",
  body: `Cells are JavaScript that runs reactively in a worker. A top-level \`const\` or \`let\` is a variable other cells read, and each name is defined by one cell. A name that starts with \`_\` stays private to its cell. A cell's last expression is its output: \`md\`, \`html\`, and \`svg\` templates render text and markup, and \`chart.line\`, \`chart.bar\`, and \`chart.scatter\` draw rows of objects as SVG charts, which notebook_render shows as images.

A literal declaration such as \`const growth = 0.06;\` is a source parameter: change it with notebook_edit set_parameter. \`mori.live(0.03, { min: 0, max: 0.12, step: 0.0025 })\` declares a runtime binding, which shows under \`bindings\` while the runtime runs: change it with binding_commit, which reruns its readers and leaves the source as written.

runtime_execute runs scratch JavaScript against the current values, and value_read returns a variable as JSON, with an array of row objects as a page of rows. notebook_save writes the .js file with each cell under a \`// @cell <name>\` line.`,
};
