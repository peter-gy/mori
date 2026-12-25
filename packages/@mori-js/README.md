# @mori/js

Serve a directory of JavaScript documents to any marimo host client, with reactive execution in a worker thread per document. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md)

```ts
import * as FileHost from "@mori/core/FileHost";
import * as Http from "@mori/core/Http";
import { implementation } from "@mori/js/host";

await FileHost.examples("notebooks", implementation.examples);
const app = Http.toWebHandler(implementation.host({ root: "notebooks" }), {
  token: "secret",
});
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes, or run `mori serve js notebooks`. The catalog has one project for the root, with a document for each file the host finds there. `@mori/js` declares the engine, which [`@mori/compose/Engines`](../@mori-compose/README.md#engines) registers, and `@mori/js/host` runs it. `FileHost.examples` creates the directory and, while it holds no files, writes `pricing.js`, `orbits.js`, and `automata.js`, which forecast a subscription business under live assumptions, integrate a planet's orbit with three numerical methods, and survey the 256 elementary cellular automata.

## Notebook files

A document is a plain JavaScript file whose cells start at `// @cell` lines. A marker may name its cell and carry the cell's settings as JSON, and an optional `// @app` first line carries the document's app config.

```js
// @cell growth
const growth = 0.08;

// @cell forecast {"hide_code":true}
const forecast = [1, 2, 3].map((year) => 100 * (1 + growth) ** year);

// @cell
chart.line(
  forecast.map((value, year) => ({ year, value })),
  { x: "year", y: "value" },
);
```

The host lists every file under the root whose first line is a cell or app marker, whatever its extension, and skips hidden and `node_modules` directories, down to 16 levels and 10,000 files. A cell's id is its name, so reopening an unchanged file gives the same ids. `notebook.create` writes a new file at the requested path and refuses one that exists. Renaming a document changes its name, and moving it renames the file without replacing another. Saving writes the document back in the same form, so a file the host wrote reads back to the same cells. A code line that looks like a marker, such as one inside a template literal, is saved with a backslash before its `@` and reads back without it, and a document without cells is saved as its `// @app` line. When the file changed or was deleted since the host read or wrote it, a save asks the client to reload it or overwrite it. `CellFile.make("//")` from `@mori/core/CellFile` reads and writes these files on its own.

Serve roots whose parent directories and contents you and trusted local processes control. The host changes notebook files one request at a time. Each save, move, and delete resolves the file's path again, refuses a path whose directory now leads outside the root, and refuses to write or move through a symbolic link.

## Cells and the graph

A cell defines its top-level `const`, `let`, `var`, `function`, and `class` declarations, and names it assigns at the top level without declaring them. Names that start with `_` stay private to the cell. A cell refers to the free names it reads, except JavaScript globals and the helpers below that no cell defines, and the cells defining them are its parents in the published analysis. A result records every name it refers to, with `null` for a name no cell had bound, so it is outdated once that name is bound. Two cells that define the same name, cells that read from each other, a cell that assigns an undeclared name inside a function, and a cell that does not parse all get error diagnostics, and such a cell fails without running.

Running a cell also runs every cell that reads from it, and first runs any ancestor whose result is not current, such as after a restart or an edit, or because it reads from a cell the same run evaluates. Pass `onCellChange: "lazy"` to run only the requested cells and those ancestors, which leaves the readers' results outdated. A run that ends early, such as when it is cancelled, leaves the cells it did not reach without a result, so the next run that needs them runs them. A cell whose parent failed is skipped as `upstream-failed`, and a disabled cell and the cells below it as `disabled`.

## Values and outputs

Each execution receives the values of the names it reads and binds the names it defines, with their type and a short preview. Top-level `await` works, and a final expression that is a promise shows its resolved value. Strings and other primitives display as plain text. Plain objects and arrays display as JSON unless the result is an array of records.

Cells evaluate in UTC. `new Date("2026-03-29 02:30:00")`, which reads the text of a SQL `TIMESTAMP`, is therefore the same moment on every server. Threads share the time zone of their process, so the host sets `TZ` to `UTC` for its whole process when the first runtime starts.

A result containing records or an Apache Arrow table opens in the document’s table viewer. The viewer can page, sort, filter, and profile the snapshot recorded when the cell ran. Plain records infer types across all rows. Apache Arrow stores column types with the data. The `Arrow` global exposes its [JavaScript API](https://arrow.apache.org/js/main/).

```js
Arrow.tableFromArrays({ quantity: new BigInt64Array([9007199254740993n, 2n]) });
```

The viewer keeps exact integer text when it sorts and filters these rows. A snapshot can hold up to one million rows, 2,048 columns, and 128 MiB, where a number takes 8 bytes and a text 8 bytes and its characters, and the snapshots of one document up to 256 MiB together. A result past either limit shows its first rows, with a line below that gives the reason.

Every cell can use `md`, `html`, and `svg` template tags, which render as HTML and nest inside each other. Each tag shows interpolated values as text, so only the template's own Markdown or markup renders, and values made by the tags and `chart` render as markup. `chart.bar`, `chart.line`, and `chart.scatter` take rows and `{ x, y, title }` and draw an SVG chart, where `y` may name several columns. Charts draw in mori's [chart theme](../@mori-design/README.md#charts) and follow the reader's light or dark theme. `chart.colors` holds the theme's colors, such as `chart.colors.ink` and `chart.colors.series[0]`, and an `svg` template whose markup is an `<svg>` element carries the theme's stylesheet, so a hand-drawn SVG in those colors follows the theme too. `console` and `print` write to the console of the execution whose code calls them, so a function one cell defines logs to the cell that calls it, and work an execution leaves running, such as a timer, keeps writing to that execution. Text appears while the cell runs, joined into one entry per 10 milliseconds or 16 KiB, and an execution keeps its first 1 MiB in at most 10,000 entries. A thrown error fails the execution with its name, message, the line it came from, and a traceback of cell frames, and an error thrown later by background work appears on its execution's console.

`runtime.execute` evaluates scratch code against the document's values. Its declarations and assignments stay local, so it binds nothing, and an assigned name starts from the document's value, so `a += 1` reads `a`. Scratch code shares the objects cells hold. When the contents of a value it reads by name differ afterwards, as after `list.push(1)`, the variable's revision advances and the results that read it become outdated. Changes cells make to the values they read, and changes made through closures or by background work, are not tracked.

A composite host supplies a spool for cross-engine values. The cell form `const plan = await mori.load("<handle>");` binds a fresh copy of a staged value. The form `mori.export(plan);` captures its binding as JSON or, for an array of plain records, as an Arrow table. Both forms require a spool. [Composite documents](../@mori-compose/README.md)

Document code runs in the worker with the privileges of the user running the host, so serve only documents you trust.

## Live values

A cell of the form `const name = mori.live(value, control)` declares a runtime binding that clients adjust while the runtime runs. The runtime declares every live value in the document when it starts, and running the cell binds the binding's current value.

```js
// @cell churn
const churn = mori.live(0.025, { min: 0, max: 0.2, step: 0.005 });

// @cell retained
const retained = Math.round(1200 * (1 - churn) ** 12);
```

A number takes `{ min, max, step }`, and a boolean, string, or other JSON literal takes no control. A commit through `mori.binding.commit` replaces the value in the worker and advances the variable's update, and under `autorun` the host runs `retained` and the other cells that read `churn`. The `churn` cell keeps its execution.

A run that evaluates the name from code without `mori.live`, or deleting the cell, withdraws the binding, and a later commit to it answers `404`. A live value written while the runtime runs binds its source value, and clients can adjust it once the runtime restarts. Edits to a declaration, such as another range, also apply then, and the restart returns each live value to its source value.

The host publishes `mori.syntax` from its own parser. Each literal of a cell whose every statement assigns a number, string, or boolean literal, such as `const growth = 0.08;`, is a source parameter that clients rewrite in the source. [Cell syntax](../@mori-protocol/extensions/syntax/spec.md)

## Interrupting

An interrupt stops the running execution and the work earlier executions left running, and keeps the namespace. Every loop iteration and function call in cell code checks for an interrupt, so even `while (true) {}` stops, and an execution that is awaiting is abandoned. Work that starts after the interrupt is unaffected. Cancelling a run stops that run's executions and the work they left running in the same way. Code those checks cannot reach, such as a loop built with `new Function`, keeps the worker busy. When the execution has not ended a second after the interrupt, the host terminates the worker, and since the namespace ends with it, the runtime ends `failed` with the reason and a replacement starts, as after a restart. The stuck run fails with the same reason, every earlier result reads `ended`, no longer live, and the next run reruns ancestors as a cell needs them. Live values start again from their source. Stopping or restarting the runtime ends the worker and its namespace. Cells cannot ask for input, so `input.reply` always finds no prompt.

Read a published variable with `GET /api/marimo/v1/extensions/mori.value/notebooks/{id}/value`.
Send its `name`, `execution_id`, and `update` as query parameters and the host
token as a bearer credential. The worker samples JSON values up to 16 MiB and
encodes arrays of plain records as Arrow IPC. A 412
response includes the current binding so a reader can request its revision.
