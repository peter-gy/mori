# @mori/lua

Serve a directory of Lua documents to any marimo host client, with reactive execution in one Lua 5.4 state per runtime and a small drawing API for interactive visuals. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md)

```ts
import * as FileHost from "@mori/core/FileHost";
import * as Http from "@mori/core/Http";
import { implementation } from "@mori/lua/host";

await FileHost.examples("notebooks", implementation.examples);
const app = Http.toWebHandler(implementation.host({ root: "notebooks" }), {
  token: "secret",
});
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes, or run `mori serve lua notebooks`. The catalog has one project for the root, with a document for each file the host finds there. `@mori/lua` declares the engine, which [`@mori/compose/Engines`](../@mori-compose/README.md#engines) registers, and `@mori/lua/host` runs it. `FileHost.examples` writes `physics.lua`, which bounces balls under a live gravity and radius, and `automata.lua`, which grows cellular automata from a live rule, into an empty directory.

## Notebook files

A document is a plain Lua file whose cells start at `-- @cell` lines. A marker may name its cell and carry the cell's settings as JSON, and an optional `-- @app` first line carries the document's app config.

```lua
-- @cell growth
local growth = 0.08

-- @cell forecast {"hide_code":true}
local forecast = {}
for year = 1, 3 do forecast[year] = 100 * (1 + growth) ^ year end

-- @cell
forecast[3]
```

The host lists every file under the root whose first line is a cell or app marker, whatever its extension, and skips hidden and `node_modules` directories, down to 16 levels and 10,000 files. A cell's id is its name, so reopening an unchanged file gives the same ids. Creating, renaming, moving, saving, and deleting documents behave as in [@mori/js](../@mori-js/README.md#notebook-files), with `--` in place of `//`.

## Cells and the graph

A cell defines the names its top-level `local` statements and `local function` declarations bind, and the globals it assigns outside any function, such as `total = 0` or `function area(r) end`. Names that start with `_` stay private to the cell. A cell refers to the free names it reads, except Lua's standard globals and the `mori` and `draw` helpers when no cell defines them, and the cells defining them are its parents. Two cells that define the same name, cells that read from each other, a function that assigns a global its cell does not define, and a cell that does not parse all get error diagnostics with their positions, and such a cell fails without running.

The host parses cells with [luaparse](https://github.com/fstirlitz/luaparse), a pure JavaScript Lua parser that reports ranges, so analysis runs in the host process without a Lua state. It reads Lua 5.3 syntax and the Lua 5.4 `<const>` and `<close>` attributes that [Wasmoon](https://github.com/ceifa/wasmoon), the Lua 5.4 build for WebAssembly that runs the cells, accepts.

Running a cell also runs every cell that reads from it, and first runs any ancestor whose result is not current. Pass `onCellChange: "lazy"` to run only the requested cells and those ancestors. A cell whose parent failed is skipped as `upstream-failed`, and a disabled cell and the cells below it as `disabled`.

## Values and outputs

The cell's last statement gives its output: a `return`, a function call, or an expression on its own lines, such as `total` or `a + b`. A `return` inside a top-level block, such as `if done then return "early" end`, ends the cell with that value as its output, and the names the cell defines bind `nil`. Strings, numbers, and booleans display as text, and other tables as JSON. `mori.md(text)` displays Markdown and `mori.html(text)` displays HTML. Each execution binds the names it defines, with their type, such as `integer`, `float`, or `table`, and a short preview.

A list of records, such as `{ { region = "north", units = 120 }, ... }`, opens in the document’s table viewer, which can page, sort, filter, and profile the snapshot recorded when the cell ran. Lua tables have no field order, so columns are sorted by name unless `mori.records(rows, { "region", "units" })` names their order. Records imported from another engine keep the order they arrived in. A table past the [limits](../@mori-js/README.md#values-and-outputs) of a snapshot shows its first rows, with a line below that gives the reason.

`print`, `io.write`, `io.stdout`, and `io.stderr` write to the execution's console, which shows text while the cell runs and keeps the first 1 MiB in at most 10,000 entries. An error fails the execution with its message, the line it came from, and a traceback of cell frames.

`runtime.execute` evaluates scratch code against the document's values. Its assignments stay local, and when the contents of a table it reads by name differ afterwards, as after `table.insert(list, 3)`, the variable's revision advances and the results that read it become outdated.

A composite host supplies a spool for cross-engine values. The cell form `local plan = mori.load("<handle>")` binds a fresh copy of a staged value, and the form `mori.export(plan)` captures its binding as JSON or, for a list of records, as an Arrow table. JSON `null` becomes `nil`, so it drops a field from a record. [Composite documents](../@mori-compose/README.md)

Read a published variable with `GET /api/marimo/v1/extensions/mori.value/notebooks/{id}/value`, as for [@mori/js](../@mori-js/README.md#interrupting). Records are served as Arrow IPC and other values as JSON. A function or a table with a metatable has no JSON form, so reading it answers 406 with the reason.

Document code runs with the Lua standard library. `os.exit`, `io.read`, and `debug.sethook` raise errors, because the runtime owns the process, has no input, and interrupts cells with a hook. `os.date` and `os.time` read clock times in UTC, and the host sets `TZ` to `UTC` for its whole process when the first runtime starts.

## Drawing

`draw.canvas(width, height, options)` makes a canvas that displays as SVG. Its methods draw in canvas units and return the canvas, so calls chain.

```lua
-- @cell orbit
local c = draw.canvas(320, 200, { title = "Orbit", fps = 30 })
c:rect(0, 180, 320, 20, { fill = draw.grid })
for t = 1, 60 do
  c:frame()
  local angle = t / 60 * 2 * math.pi
  c:circle(160 + 100 * math.cos(angle), 100 + 60 * math.sin(angle), 8,
    { fill = draw.series[1] })
end
c
```

`c:circle(x, y, r, style)`, `c:rect(x, y, w, h, style)`, `c:line(x1, y1, x2, y2, style)`, `c:path(points, style)`, and `c:text(x, y, text, style)` draw shapes. A style may set `fill`, `stroke`, `width` for the stroke width, `opacity`, `dash`, `radius` for rounded rectangles, `round` for round line ends, `close` to close a path, and `size`, `weight`, `anchor`, and `font` (`"sans"` or `"mono"`) for text. `options.title` and `options.description` label the image for screen readers and clients.

`c:frame()` starts the next animation frame. What the canvas drew before its first frame stays behind every frame, and the frames loop at `options.fps`, 30 by default. With reduced motion requested, the output shows the last frame.

`c:pixels(x, y, w, h, cols, rows, color)` draws a raster for fractals, heat maps, and cellular automata. `color(col, row)` answers each pixel as a number from 0 to 1 on `draw.ramp`, a `#rrggbb` string, red, green, and blue from 0 to 255, or nil for a transparent pixel, and the host embeds the raster as a PNG.

`draw.scale(d0, d1, r0, r1)` maps a domain onto canvas units, called as `s(value)`, with `s:ticks(count)` for round tick values. `c:axes(x, y, { x = "label", y = "label", grid = true })` draws a plot's axes from two scales. `draw.extent(rows, "field")` answers the smallest and largest values, `draw.label(n)` formats a tick, and `draw.rgb`, `draw.hsl`, and `draw.ramp` make colors.

`draw.ink`, `draw.text`, `draw.muted`, `draw.axis`, `draw.grid`, `draw.wash`, `draw.paper`, and the eight `draw.series` colors are mori's [chart theme](../@mori-design/README.md#charts). A canvas fills with `draw.paper` unless `options.background` says otherwise, and its SVG carries the theme's stylesheet, so marks in these colors follow the reader's light or dark theme while any other color stays as written. Give series their colors in order, `draw.series[1]` first.

## Live values

A cell of the form `local name = mori.live(value, control)` declares a runtime binding that clients adjust while the runtime runs. The runtime declares every live value in the document when it starts, and running the cell binds the binding's current value.

```lua
-- @cell gravity
local gravity = mori.live(240, { min = 40, max = 800, step = 10 })

-- @cell bounce
local bounce = math.sqrt(2 * gravity * 160)
```

A number takes `{ min = …, max = …, step = … }`, and a boolean, string, or other literal takes no control. A commit through `mori.binding.commit` replaces the value in the Lua state and advances the variable's update, and under `autorun` the host runs `bounce` and the other cells that read `gravity`. A numeric live value written as a float, such as `9.8` or `10.0`, or whose grid is fractional stays a Lua float, so committing `10` binds `10.0`.

A run that evaluates the name from code without `mori.live`, or deleting the cell, withdraws the binding, and a later commit to it answers `404`. A live value written while the runtime runs binds its source value, and clients can adjust it once the runtime restarts. Edits to a declaration, such as another range, also apply then, and the restart returns each live value to its source value.

The host publishes `mori.syntax` from its parser with language `lua`. Each literal of a cell whose every statement assigns a number, string, or boolean literal, such as `local floor = 160`, is a source parameter that clients rewrite in the source. [Cell syntax](../@mori-protocol/extensions/syntax/spec.md)

## Interrupting

An interrupt stops the running execution and keeps the namespace. A count hook checks for the interrupt while Lua code runs, so `while true do end` stops, and `pcall` and coroutines pass the interrupt on instead of catching it. Cancelling a run stops that run's execution in the same way. Work the hook cannot reach, such as one long call into `string.find`, keeps the worker busy. When the execution has not ended a second after the interrupt, the host terminates the worker and replaces the runtime as a restart does, with the reason as the ended runtime's failure, so every earlier result reads `ended`, no longer live, and the next run reruns ancestors as a cell needs them. Cells cannot ask for input, so `input.reply` always finds no prompt.
