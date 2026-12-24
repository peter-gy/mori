/**
 * The R engine: reactive R documents with live bindings, tables, and ggplot2 charts,
 * each runtime a persistent `Rscript` process that holds its namespace.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may
 * import it. `@mori/r/host` holds the implementation.
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/r/host";

/** The R engine. */
export const engine: Engine.Engine = {
  kind: "r",
  name: "R",
  description: "R documents with live bindings, tables, and ggplot2 charts",
  language: "r",
  logos: ["r"],
  extensions: ["R"],
  guides: {
    host: {
      title: "R notebooks with live bindings and ggplot2 charts",
      body: `Each runtime keeps one R process. A top-level \`<-\`, \`=\`, or \`->\` assignment defines a variable other cells read, and a name that starts with \`.\` stays private to its cell. A cell depends on the cells that define the variables it reads and the functions it calls. Column names inside dplyr verbs and \`aes()\` count as reads, so give a value a name no column uses. Cells run in UTC.

Attach packages in a setup cell with \`library(dplyr, warn.conflicts = FALSE)\`: the runtime attaches every package the document's \`library()\` calls name when it starts. ggplot2, dplyr, tidyr, tibble, broom, and scales are installed.

A top-level literal assignment such as \`alpha <- 0.05\` is a source parameter: change it with notebook_edit set_parameter. \`span <- mori$live(0.5, min = 0.2, max = 1, step = 0.05)\` declares a runtime binding, which appears under \`bindings\` while the runtime runs: change it with notebook_interact (\`binding\`), which reruns the cells that read it and leaves the source default intact.

A cell's last visible value is its output: a data.frame shows as a table, a ggplot as SVG, and \`mori$md(...)\` as Markdown. Style every chart with \`theme_mori()\`, \`scale_colour_mori()\` or \`scale_fill_mori()\`, and colors from \`mori$theme\`, such as \`mori$theme$axis\`, so it follows the reader's light or dark theme, and give it \`labs(title = ..., alt = ...)\`. notebook_execute runs scratch R against the document's values.`,
    },
    cells: `\`%%r\` cells share one R process per runtime. A top-level \`<-\` binds a value other engines read, and a name that starts with \`.\` stays private. A table from another engine arrives as a data.frame, an object as a named list, and a data.frame leaves as a table. A call such as \`c()\` or \`n()\` keeps R's function even when another engine binds that name. Attach packages with \`library()\` in a setup cell, and style charts with \`theme_mori()\`, \`scale_colour_mori()\`, \`scale_fill_mori()\`, and colors from \`mori$theme\`, so they follow the reader's theme. \`mori$live\` declares a runtime binding.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then(
      (module: typeof Host) => module.implementation,
    ),
};
