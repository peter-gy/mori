/**
 * The JavaScript engine: reactive JavaScript documents evaluated in a worker thread per
 * runtime.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may
 * import it. `@mori/js/host` holds the implementation.
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/js/host";

/** The JavaScript engine. */
export const engine: Engine.Engine = {
  kind: "js",
  name: "JavaScript",
  description: "JavaScript documents evaluated in a worker",
  language: "javascript",
  logos: ["javascript"],
  extensions: ["js", "mjs", "cjs"],
  guides: {
    host: {
      title: "JavaScript notebooks",
      body: `Cells are JavaScript that runs reactively in a worker. A top-level \`const\` or \`let\` is a variable other cells read, and each name is defined by one cell. A name that starts with \`_\` stays private to its cell. A cell's last expression is its output: \`md\`, \`html\`, and \`svg\` templates render text and markup, and \`chart.line\`, \`chart.bar\`, and \`chart.scatter\` draw rows of objects as SVG charts, which notebook_render shows as images. Cells run in UTC.

A literal declaration such as \`const growth = 0.06;\` is a source parameter: change it with notebook_edit set_parameter. \`mori.live(0.03, { min: 0, max: 0.12, step: 0.0025 })\` declares a runtime binding, which shows under \`bindings\` while the runtime runs: change it with notebook_interact (\`binding\`), which reruns its readers and leaves the source as written.

notebook_execute runs scratch JavaScript against the current values, and data_query (\`variable\`) returns a variable as JSON, with an array of row objects as a page of rows. notebook_save writes the .js file with each cell under a \`// @cell <name>\` line.`,
    },
    cells: `\`%%js\` cells are reactive JavaScript: a top-level \`const\` is a variable, tables from other engines arrive as arrays of row objects, and \`mori.live(value, { min, max, step })\` declares a runtime binding you change with notebook_interact (\`binding\`). \`md\` and \`html\` templates render the output.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
