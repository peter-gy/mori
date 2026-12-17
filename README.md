# mori

mori is a local data workspace for people and coding agents who build and explore reactive documents. It serves multiple runtimes as hosts over the [marimo host protocol](https://github.com/marimo-team/marimo/blob/748136961df0b38703f1306b815d152c49d29582/protocols/host/spec.md), the wire protocol of the reactive Python notebook [marimo](https://marimo.io/), and opens their documents in linked browser views or headless agent tools. A document is what one notebook file holds, such as a `.py`, `.mori`, or `.sql` file, and the Notebook, Canvas, Graph, and other views each show the same document. The project is experimental.

![Canvas view of the coffee.mori composite document showing DuckDB, JavaScript, Malloy, Lua, Markdown, and linked-document cells running live with dependency edges flowing into a stacked bar chart](docs/images/canvas.png)

## Getting started

Install Git and [pixi](https://pixi.sh/latest/#installation), a cross-platform package manager. `pixi run` runs every command below with the tools that [pixi.toml](pixi.toml) pins and [pixi.lock](pixi.lock) resolves: [Bun](https://bun.sh/), the JavaScript runtime and workspace manager, Node.js for the [SQLite](https://sqlite.org/) embedded database worker, [uv](https://docs.astral.sh/uv/) to launch marimo, [Hurl](https://hurl.dev) for the HTTP documents, and [R](https://www.r-project.org/) with `ggplot2`, `dplyr`, and the other packages the R documents use. The first `pixi run` installs them into `.pixi` in the repository.

Clone the repository, fetch the pinned marimo protocol packages, and build the web app:

```sh
git clone https://github.com/peter-gy/mori.git
cd mori
pixi run setup
pixi run build-web
```

Start the local demo in a temporary directory:

```sh
pixi run demo "$(mktemp -d)" --port 0 --no-discovery --print-launch-link
```

The command seeds example databases and documents, starts local hosts on loopback, and prints their addresses with a private `web` launch link:

```text
mori demo

  sql     http://127.0.0.1:<port>/api/marimo/v1
  js      http://127.0.0.1:<port>/api/marimo/v1
  lua     http://127.0.0.1:<port>/api/marimo/v1
  malloy  http://127.0.0.1:<port>/api/marimo/v1
  hurl    http://127.0.0.1:<port>/api/marimo/v1
  r       http://127.0.0.1:<port>/api/marimo/v1
  compose http://127.0.0.1:<port>/api/marimo/v1
  python skipped, in its own host and in composite documents: pass --marimo <checkout> or set MARIMO_CHECKOUT
  github  https://api.github.com, anonymous at 60 requests an hour

  web    http://127.0.0.1:<port>/#key=<launch-key>

Ctrl-C to stop
```

Open the printed `web` link in a browser to see the host launcher with the example documents. Open **coffee.mori** under **Composite**, choose **Run stale**, and switch the view picker to **Canvas** to inspect every cell's live output and cross-engine dependencies. Keep the launch link private because it grants access to the running hosts with your user privileges.

### Add Python

Pass the marimo checkout that setup fetched to the demo, which launches marimo through uv:

```sh
pixi run demo "$(mktemp -d)" --port 0 --no-discovery --print-launch-link --marimo ".cache/marimo/$(pixi run bun -p 'require("./package.json").marimo.revision')"
```

The demo now also starts marimo's Python host and enables Python cells and links to Python documents in composite documents. Open **marimo.mori** under **Composite** and choose **Run document**: it fetches marimo's releases and the commits to its host protocol from GitHub, forecasts the next protocol change across DuckDB, Malloy, Python, JavaScript, and Lua, and links a document on every other host. The GitHub documents spend a few of the 60 requests an hour GitHub answers without a token, and set `GITHUB_TOKEN` before you start the demo to send a token instead, as the [CLI README](apps/@mori-cli/README.md#embedding) explains.

## What you can do

- **Mix engines in one dependency graph.** Serve [DuckDB](https://duckdb.org/) (an in-process analytical SQL database) and SQLite files, JavaScript workers, [Lua](https://www.lua.org/) (an embedded scripting language) states, [Malloy](https://www.malloydata.dev/) (a semantic modeling and query language that compiles to SQL), HTTP requests written for [Hurl](https://hurl.dev) (a command line HTTP client with a plain text format), [R](https://www.r-project.org/) statistical sessions with `ggplot2` charts, and Python documents. In a composite `.mori` document, `%%sql`, `%%js`, `%%lua`, `%%malloy`, `%%hurl`, `%%r`, `%%python`, and `%%link` cells share one graph and pass scalars and Apache Arrow tables across runtimes. Requests that change a server, such as a POST, run only when someone runs them.
- **Inspect one document in linked views.** The web app shows a document in up to three side-by-side panes (`Notebook`, `Inputs`, `Results`, `Canvas`, `Database`, `Graph`, `Runs`, and `Variables`). Every pane follows the same live event stream and cell selection.
- **Arrange cells on a canvas and compose frames.** Lay cells out in dependency layers, by engine lane, in document order, or freely by dragging. Group chosen cell outputs into named frames saved with the document.
- **Query tables and drive live bindings.** Page, filter, sort, profile, and export retained results as CSV, TSV, JSON, or Parquet, turn table filters into SQL cells, or drag source parameters and live bindings while dependent cells rerun.
- **Work alongside coding agents.** Agents attach to running documents through the host protocol, read host-declared guides, edit and run cells, configure canvas frames, and render any cell, frame, or canvas to PNG.

## Terms

These are the words the docs, the web app, and the CLI use.

| Term        | Meaning                                                                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| host        | A program that serves documents over the marimo host protocol, such as `mori serve js` or marimo itself.                                                       |
| engine      | The language a cell runs in. A composite document mixes engines in one dependency graph.                                                                       |
| document    | One file of cells a host serves. The host protocol and the agent tools call it a notebook.                                                                     |
| cell        | One unit of code in a document.                                                                                                                                |
| link        | A cell that imports names from another document.                                                                                                               |
| runtime     | The live process that runs a document's cells.                                                                                                                 |
| run         | A request to evaluate cells.                                                                                                                                   |
| execution   | One cell's evaluation within a run.                                                                                                                            |
| result      | A cell's latest execution and its output.                                                                                                                      |
| output      | What an execution displays: text, media, or a table.                                                                                                           |
| table       | A result's rows, which clients page, filter, and sort through `relation_query`.                                                                                |
| variable    | A name a cell binds. Its value has a revision.                                                                                                                 |
| revision    | The execution that bound a value and how often it was updated since.                                                                                           |
| outdated    | A result whose code or inputs changed since it ran.                                                                                                            |
| stale       | A cell that needs a run: it never ran, its result is outdated, or the runtime that held its values ended. **Run stale** runs these.                            |
| manual cell | A cell that changes something outside the document, such as an HTTP POST. It runs only when someone names it, and Run stale leaves out the cells that read it. |
| transfer    | A value one engine read from another, with its size and encoding.                                                                                              |
| parameter   | A literal in a cell's code that a client can change.                                                                                                           |
| binding     | A live value a running engine lets a client set.                                                                                                               |
| prompt      | A waiting `input()` request.                                                                                                                                   |
| workspace   | The web page that shows one document in up to three panes. Each pane shows a view.                                                                             |

## Run your own documents

Start a host for your own files in one terminal, then open the web app in another. For example, serve the bundled composite examples:

```sh
pixi run mori serve compose examples/compose --port 0
```

```text
mori serving the compose host

  api    http://127.0.0.1:<port>/api/marimo/v1
  record ~/.local/state/marimo/hosts-v1/<id>.json

Open it with `mori web`. Ctrl-C to stop.
```

Then start the web gateway to discover running local hosts, including stock `marimo edit` sessions, and print a launch link:

```sh
pixi run mori web --port 0 --print-launch-link
```

```text
mori web

  web    http://127.0.0.1:<port>/#key=<launch-key>

Ctrl-C to stop
```

In the table below, `mori` stands for `pixi run mori` at the repository root.

| Command                        | Serves                                                                     | Guide                                             |
| ------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------- |
| `mori serve sql <path>`        | DuckDB or SQLite databases, CSV, JSON, Parquet, or directories of sources  | [@mori/sql](packages/@mori-sql/README.md)         |
| `mori serve js <dir>`          | Reactive JavaScript documents (`// @cell`) in a worker thread              | [@mori/js](packages/@mori-js/README.md)           |
| `mori serve lua <dir>`         | Reactive Lua 5.4 documents (`-- @cell`) with live bindings and drawings    | [@mori/lua](packages/@mori-lua/README.md)         |
| `mori serve malloy <dir>`      | Malloy documents (`.malloynb`) and models (`.malloy`) queried on DuckDB    | [@mori/malloy](packages/@mori-malloy/README.md)   |
| `mori serve hurl <dir>`        | Hurl files (`# @cell`) as reactive HTTP requests with captures and asserts | [@mori/hurl](packages/@mori-hurl/README.md)       |
| `mori serve r <dir>`           | Reactive R documents (`# @cell`) with live bindings, tables, and ggplot2   | [@mori/r](packages/@mori-r/README.md)             |
| `mori serve compose <dir>`     | Composite `.mori` documents mixing engines and cross-document links        | [@mori/compose](packages/@mori-compose/README.md) |
| `marimo edit <dir> --headless` | Python documents served by stock marimo                                    | [marimo](https://marimo.io/)                      |

Run `mori hosts` to list active hosts and documents from a terminal. Pass `--grant <host:path>` to `mori serve compose` when a composite document links values from another local host. See the [CLI guide](apps/@mori-cli/README.md) for browser imports, joins, `mori query`, and credential flags.

## Connect an agent

`mori mcp` exposes every running host's documents over [MCP](https://modelcontextprotocol.io/), the Model Context Protocol for tool-calling agents over stdio. With a host or demo running, register it with Claude Code from the repository root:

```sh
claude mcp add mori -- pixi run --manifest-path "$PWD/pixi.toml" mori mcp --name claude
```

For Codex, add the server to `~/.codex/config.toml`:

```toml
[mcp_servers.mori]
command = "pixi"
args = [
  "run",
  "--manifest-path",
  "/path/to/mori/pixi.toml",
  "mori",
  "mcp",
  "--name",
  "codex",
]
```

Every host protocol operation appears as a tool (such as `runtime_run` and `notebook_edit`), beside `catalog_read`, `guide_read`, `notebook_read`, `notebook_follow`, `notebook_render`, and `canvas_edit`, which the toolkit defines. Each host declares a guide for its runtime and syntax, and `notebook_read` delivers unread guide sections automatically. Connected agents show up in the browser as live attachments named by `--name`, and host tokens never leave the server. Pass `--host <id>` (repeatable) to restrict which hosts an agent can access.

`mori agent` runs the same tools from a shell with JSON input and JSON output. With the demo running, update a live binding or render a cell output to PNG:

```sh
pixi run mori agent binding_commit '{"host": "mori-lua", "notebook": "physics.lua", "id": "gravity", "value": 120}'
pixi run mori agent notebook_render '{"host": "mori-compose", "notebook": "coffee.mori", "cell": "chart"}'
```

The first command starts the Lua runtime if needed, commits `gravity` at revision 1 with value `120`, and prints the JSON run results for every dependent cell (`simulate`, `scene`, `heights`, and `summary`) while leaving the cell's source unchanged. The second renders the `chart` cell to a PNG under `~/.cache/mori/renders` and prints its dimensions, alt text, and `path`. `notebook_render` also accepts a `frame` id or `"canvas": true`. See [@mori/agent](packages/@mori-agent/README.md) and [@mori/render](packages/@mori-render/README.md) for details.

The web app also serves the tools to an agent built into the browser through [WebMCP](https://webmachinelearning.github.io/webmcp/), a draft API that lets a page register tools on `document.modelContext` for the browser's agent to call while the person watches. The launcher registers `catalog_read`, `guide_read`, and the tools the hosts' catalogs back, such as `notebook_create` and `notebook_open`, which also moves the tab to the document it names. A workspace registers the tools its document's operations back, with `host` and `notebook` filled in, and two tools of its own. Both follow the operations the page reads, so adding a host or reconnecting to a document registers the tools it brings. `workspace_read` reports the selected cell, the open panes, the cells in view on the Canvas pane, and the search, filters, sort and columns of each table the person has open for the selected cell, in the parameters `relation_query` takes, and `workspace_show` selects a cell, opens panes, and frames cells on the canvas, answering once the camera rests on them. Reads carry `readOnlyHint`, every tool carries `untrustedContentHint` because its result holds text that document authors and hosts wrote, `notebook_delete` and `notebook_save` carry `consequentialHint` and wait for the person in the page before they delete a document or overwrite its file, and `runtime_run` carries it too and waits for the person before it runs a manual cell, such as an HTTP POST. The person picks how a save that needs a decision ends, so the browser's `notebook_save` takes no `decisions`. Every view marks the cells a call named or ran. To try it, enable `chrome://flags/#enable-webmcp-testing` and open the launch link. Chrome 149.0.7827.55, which exposes the model context on `navigator`, and Chrome 158.0.8127.108 run the tools with that flag. A gateway on a public origin can use the WebMCP origin trial instead.

## Where to go next

| Goal                                                               | Read next                                                                                                                                                                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explore tables, live bindings, canvas frames, and built-in views   | [Web app guide](apps/@mori-web/README.md)                                                                                                                                                                                              |
| Serve data, import files, join sources, or run CLI queries         | [CLI guide](apps/@mori-cli/README.md)                                                                                                                                                                                                  |
| Mix engines and link cells across documents                        | [Composite host guide](packages/@mori-compose/README.md), [design doc](docs/compose/DESIGN.md)                                                                                                                                         |
| Send HTTP requests from documents, with secrets and an allow list  | [@mori/hurl](packages/@mori-hurl/README.md), [design doc](docs/hurl/DESIGN.md)                                                                                                                                                         |
| Connect agents, customize guides, or render outputs                | [@mori/agent](packages/@mori-agent/README.md), [@mori/render](packages/@mori-render/README.md)                                                                                                                                         |
| Learn what mori adds to the marimo host protocol                   | [mori protocol guide](docs/protocol/guide.md)                                                                                                                                                                                          |
| Build a custom host, browser view, or protocol client              | [Write an engine](docs/engines/guide.md), [@mori/core](packages/@mori-core/README.md), [arithmetic host](examples/hosts/arithmetic.ts), [@mori/view](packages/@mori-view/README.md), [@mori/clients](packages/@mori-clients/README.md) |
| Contribute, run checks, or develop against a local marimo checkout | [AGENTS.md](AGENTS.md)                                                                                                                                                                                                                 |

## License

Licensed under the [Apache License 2.0](LICENSE).
