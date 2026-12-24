# @mori/r

Serve a directory of R documents to any marimo host client, with reactive execution in one `Rscript` process per runtime, live bindings, tables, and `ggplot2` charts in mori's light and dark chart theme. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md)

```ts
import * as FileHost from "@mori/core/FileHost";
import * as Http from "@mori/core/Http";
import { implementation } from "@mori/r/host";

await FileHost.examples("documents", implementation.examples);
const app = Http.toWebHandler(implementation.host({ root: "documents" }), {
  token: "secret",
});
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes, or run `pixi run mori serve r documents`. The catalog has one project for the root, with a document for each file the host finds there. `@mori/r` declares the engine, which [`@mori/compose/Engines`](../@mori-compose/README.md#engines) registers, and `@mori/r/host` runs it. `FileHost.examples` writes `fuel_economy.R`, a linear model of the `mtcars` road tests, and `ab_experiment.R`, a Bayesian A/B test of a checkout page, into an empty directory.

The host runs the `Rscript` on `PATH`. `pixi run` puts the R and packages that the repository's [pixi.lock](../../pixi.lock) pins on `PATH`: `jsonlite` and `svglite`, which the host needs, and `ggplot2`, `dplyr`, `tidyr`, `tibble`, `broom`, and `scales`, which the examples use.

## Document files

A document is a plain R file whose cells start at `# @cell` lines. A marker may name its cell and carry the cell's settings as JSON, and an optional `# @app` first line carries the document's app config.

```r
# @cell setup
library(dplyr, warn.conflicts = FALSE)

# @cell max_weight
max_weight <- mori$live(5.5, min = 3, max = 5.5, step = 0.25)

# @cell vehicles
vehicles <- mtcars |>
  filter(wt <= max_weight) |>
  arrange(desc(mpg))
vehicles
```

The host lists every file under the root whose first line is a cell or app marker, whatever its extension, and skips hidden and `node_modules` directories. A cell's id is its name, so reopening an unchanged file gives the same ids.

## Cells and the graph

A cell defines the names its top-level `<-`, `=`, `->`, and `<<-` assignments bind. Names that start with `.` stay private to the cell. The host reads free names the way [`codetools::findGlobals`](https://cran.r-project.org/package=codetools), the analysis behind `R CMD check`, reads a function body. A name in call position, such as `c` in `c(1, 2)`, is a function read, and every other free name is a variable read. Formulas, `quote()`, `substitute()`, and `bquote()` apart from its `.()` splices stay unevaluated, so `lm(mpg ~ wt, data = cars)` reads `cars` and not `mpg` or `wt`.

A cell's parents are the cells that define the variables it reads, and the cells that define the functions it calls. R skips values that are not functions when it looks up a call, so a call never depends on a live value or a value from another engine. R's base names and the `mori` prelude are left out of a cell's refs unless a cell defines them. Column names that `dplyr` verbs and `aes()` read are variable reads too, so a cell that names a value after a column it uses depends on that value's cell.

Two cells defining the same name, cells that read from each other, and code that does not parse get error diagnostics with source ranges, and such a cell fails without running. Running a cell also runs every cell that reads from it, and first runs any ancestor whose result is not current. Pass `onCellChange: "lazy"` to run only the requested cells and those ancestors.

`library()` and `require()` calls at the top of a cell attach their packages for every cell. When a runtime starts, its worker attaches every package the document's top-level `library()` and `require()` calls name, so a cell that runs alone after a restart finds them.

## Values and outputs

Each cell runs in its own environment, which holds the values it reads, and the values it defines are bound for the cells that read them. The cell's last visible value is its output. The R process runs with `TZ` set to `UTC`, so `as.POSIXct("2026-03-29 02:30:00")` is the same moment on every server.

- A `data.frame` or tibble opens in the document's table viewer, which pages, sorts, filters, and profiles the snapshot recorded when the cell ran. One past the [limits](../@mori-js/README.md#values-and-outputs) of a snapshot shows its first rows, with a line below that gives the reason.
- A `ggplot` object, or what base R graphics draw, renders through `svglite` as SVG. A chart's title, or the `alt` of `labs()`, becomes its accessible title.
- `mori$md(...)` displays Markdown and `mori$html(...)` displays HTML, joining their arguments with newlines.
- A single number, string, or logical displays as itself, and any other value as R prints it.

Output that a cell prints and messages it writes go to the execution's console while the cell runs, and an execution keeps the first 1 MiB in at most 10,000 entries. An error fails the execution with its message and the line of the cell it came from. Each execution binds the names it defines, with their class and a short preview.

## Charts

`theme_mori()` styles a `ggplot2` chart with mori's [chart theme](../@mori-design/README.md#charts), and `scale_colour_mori()` and `scale_fill_mori()` give discrete series the theme's eight colors in order. `mori$theme` holds the theme's colors by role, such as `mori$theme$axis` and `mori$theme$series[[1]]`, for marks a chart colors by hand. The host carries the theme's stylesheet in the SVG, so marks in these colors follow the reader's light or dark theme, and any other color stays as written.

```r
vehicles |>
  ggplot(aes(wt, mpg, colour = factor(cyl))) +
  geom_point() +
  geom_hline(yintercept = 20, colour = mori$theme$axis) +
  scale_colour_mori() +
  labs(title = "Heavier cars travel fewer miles per gallon", colour = "Cylinders") +
  theme_mori()
```

`mori$plot(chart, width = 7.5, height = 4.5, alt = "...")` sets a chart's size in inches and its accessible title.

## Live values

A cell of the form `name <- mori$live(value, ...)` declares a runtime binding that clients adjust while the runtime runs. The runtime declares every live value in the document when it starts, and running the cell binds the binding's current value.

```r
# @cell conf_level
conf_level <- mori$live(0.95, min = 0.8, max = 0.99, step = 0.01)
```

A number takes literal `min`, `max`, and `step` arguments, and a logical, a string, or another literal takes none. A commit through `mori.binding.commit` replaces the value in the R process and advances the variable's update, and under `autorun` the host runs the cells that read it.

A run that evaluates the name from code without `mori$live`, or deleting the cell, withdraws the binding, and a later commit to it answers `404`. A live value written while the runtime runs binds its source value, and clients can adjust it once the runtime restarts. Edits to a declaration, such as another range, also apply then, and the restart returns each live value to its source value.

The host publishes `mori.syntax` with language `r`. Each literal of a cell whose every statement assigns a number, string, or logical literal, such as `alpha <- 0.05`, is a source parameter that clients rewrite in the source. [Cell syntax](../@mori-protocol/extensions/syntax/spec.md)

## Other engines

A composite host supplies a spool for cross-engine values. The cell form `name <- mori$load("<handle>")` binds a staged value, and `mori$export(name)` captures one. A table from another engine arrives as a `data.frame`, a JSON object as a named list, an array as a vector or list, and `null` as `NA`. A `data.frame` leaves as an Arrow table, with dates and times as ISO 8601 text and factors as their labels, and other values leave as JSON. A function, an environment, a model object, or a non-finite number has no JSON form, so exporting it fails with the reason. [Composite documents](../@mori-compose/README.md)

Read a published variable with `GET /api/marimo/v1/extensions/mori.value/notebooks/{id}/value`, as for [@mori/js](../@mori-js/README.md#interrupting). A `data.frame` is served as Arrow IPC and other values as JSON, and a value with no JSON form answers 406.

## Interrupting

An interrupt stops the running execution and keeps the R process and its values. The host sends `SIGINT` to the worker and the commands its cells started, so a cell that waits in `system()` or reads from `pipe()` ends too, and R unwinds the cell. The cell completes `cancelled` and binds nothing. Code that holds off interrupts, such as a long call into native code or `suspendInterrupts()`, keeps the worker busy. When the execution has not ended 1.5 seconds after the interrupt, the host kills the worker and replaces the runtime as a restart does, with the reason as the ended runtime's failure, and the next run reruns ancestors as a cell needs them. A worker that exits on its own ends its runtime with the reason. When a runtime ends, or the process that hosts it is killed, its temporary files and the commands its cells left running end with it. Until then, text such a command prints appears in the console of the cell that runs at that moment. Cell code reads an empty stdin, so `input.reply` always finds no prompt.
