<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="packages/@mori-brand/assets/lockup-dark.svg">
    <img src="packages/@mori-brand/assets/lockup.svg" width="264" alt="mori">
  </picture>
</p>

<p align="center"><sub>森 &nbsp;·&nbsp; <em>mori</em> &nbsp;·&nbsp; forest</sub></p>

mori is a local data workspace for people and coding agents who build and explore reactive documents. It serves documents in several languages over the [marimo host protocol](https://github.com/marimo-team/marimo/blob/0daeb3a54395f6cc4841ddf96460097daf1cbf15/protocols/host/spec.md), the wire protocol of the reactive Python notebook [marimo](https://marimo.io/), and opens them in linked browser views or headless agent tools. A reactive document is a set of cells together with the results of running them. A file such as `.py`, `.js`, or `.mori` stores its cells, and the Notebook, Canvas, Graph, and other views each show the same document. [Principles](docs/principles.md) explains the model. The project is experimental.

![Canvas view of the coffee.mori composite document showing DuckDB, JavaScript, Malloy, Lua, Markdown, and linked-document cells running live with dependency edges flowing into a stacked bar chart](docs/images/canvas.png)

## Getting started

Install Git and [pixi](https://pixi.sh/latest/#installation), a cross-platform package manager. `pixi run` runs every command below with the tools that [pixi.toml](pixi.toml) pins and [pixi.lock](pixi.lock) resolves: [Bun](https://bun.sh/), the JavaScript runtime and workspace manager, Node.js for the [SQLite](https://sqlite.org/) embedded database worker, [uv](https://docs.astral.sh/uv/) to launch marimo, [Hurl](https://hurl.dev) for the HTTP documents, and [R](https://www.r-project.org/) with `ggplot2`, `dplyr`, and the other packages the R documents use. Mojo documents also need [Mojo](https://www.modular.com/mojo) and a C compiler (`cc`). `pixi run -e all` runs a command with Mojo 1.3.0 added, on macOS arm64, Linux x64, and Linux arm64, and every other document runs without it. The first `pixi run` installs them into `.pixi` in the repository.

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
  cpp     http://127.0.0.1:<port>/api/marimo/v1
  lua     http://127.0.0.1:<port>/api/marimo/v1
  malloy  http://127.0.0.1:<port>/api/marimo/v1
  hurl    http://127.0.0.1:<port>/api/marimo/v1
  r       http://127.0.0.1:<port>/api/marimo/v1
  compose http://127.0.0.1:<port>/api/marimo/v1
  python skipped, in its own host and in composite documents: pass --marimo <checkout> or set MARIMO_CHECKOUT
  github  https://api.github.com, anonymous at 60 requests an hour
  mojo skipped, in its own host and in composite documents: Install Mojo 1.3.0 or newer (for example with `uv pip install mojo`) and ensure `mojo` and a system C compiler (`cc`) are on PATH.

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

- **Mix engines in one dependency graph.** Serve [DuckDB](https://duckdb.org/) (an in-process analytical SQL database) and SQLite files, JavaScript workers, live C++23 programs that compile as you edit, [Mojo](https://www.modular.com/mojo) (a compiled language with Python's syntax) documents that compile as you edit, [Lua](https://www.lua.org/) (an embedded scripting language) states, [Malloy](https://www.malloydata.dev/) (a semantic modeling and query language that compiles to SQL), HTTP requests written for [Hurl](https://hurl.dev) (a command line HTTP client with a plain text format), [R](https://www.r-project.org/) statistical sessions with `ggplot2` charts, and Python documents. In a composite `.mori` document, `%%sql`, `%%js`, `%%cpp`, `%%mojo`, `%%lua`, `%%malloy`, `%%hurl`, `%%r`, `%%python`, and `%%link` cells share one graph and pass scalars and Apache Arrow tables across runtimes. Requests that change a server, such as a POST, run only when someone runs them.
- **Inspect one document in linked views.** The web app shows a document in up to three side-by-side panes (`Notebook`, `Inputs`, `Results`, `Canvas`, `Database`, `Graph`, `Runs`, and `Variables`). Every pane follows the same live event stream and cell selection.
- **Arrange cells on a canvas and compose frames.** Lay cells out in dependency layers, by engine lane, in document order, or freely by dragging. Group chosen cell outputs into named frames saved with the document.
- **Query tables and drive live bindings.** Page, filter, sort, profile, and export retained results as CSV, TSV, JSON, or Parquet, turn table filters into SQL cells, or drag source parameters and live bindings while dependent cells rerun.
- **Work alongside coding agents.** Agents attach to running documents through the host protocol, read host-declared guides, edit and run cells, configure canvas frames, and render any cell, frame, or canvas to PNG.

## Terms

[Principles](docs/principles.md) explains how a document, its host, and its clients relate.

| Term        | Meaning                                                                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| host        | A program that owns the shared state of documents and serves them over the marimo host protocol, such as `mori serve js` or marimo itself.                     |
| client      | A program that works with a document through its host, such as the web app, an agent, or `mori watch`.                                                         |
| engine      | What reads and evaluates the cells of one language, such as DuckDB or SQLite for SQL. A composite document can use several engines.                            |
| document    | A reactive document: cells together with the results of running them, in memory or backed by a file. The host protocol and agent tools call it a notebook.     |
| cell        | One unit of code in a document.                                                                                                                                |
| link        | A cell that imports names from another document.                                                                                                               |
| runtime     | The session in which an engine runs cells and holds their values.                                                                                              |
| run         | One cycle of work, from the cells somebody asked for to every cell they reach, or an evaluation of scratch code.                                               |
| execution   | One evaluation of a cell or scratch code within a run.                                                                                                         |
| result      | A cell's latest execution and its output.                                                                                                                      |
| output      | Text, media, or a table displayed by an execution.                                                                                                             |
| table       | A result's rows, which clients page, filter, and sort through `data_query`.                                                                                    |
| variable    | A name a cell binds. Its value has a revision.                                                                                                                 |
| revision    | The execution that bound a value and how often it was updated since.                                                                                           |
| outdated    | A result whose code or inputs changed since it ran.                                                                                                            |
| stale       | A cell that needs a run: it never ran, its result is outdated, its values are no longer live, or what kept it from running is gone.                            |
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
| `mori serve cpp <dir>`         | Live C++23 documents (`// @cell`), compiled as you edit                    | [@mori/cpp](packages/@mori-cpp/README.md)         |
| `mori serve mojo <dir>`        | Mojo documents (`# @cell`), compiled as you edit, with live bindings       | [@mori/mojo](packages/@mori-mojo/README.md)       |
| `mori serve lua <dir>`         | Reactive Lua 5.4 documents (`-- @cell`) with live bindings and drawings    | [@mori/lua](packages/@mori-lua/README.md)         |
| `mori serve malloy <dir>`      | Malloy documents (`.malloynb`) and models (`.malloy`) queried on DuckDB    | [@mori/malloy](packages/@mori-malloy/README.md)   |
| `mori serve hurl <dir>`        | Hurl files (`# @cell`) as reactive HTTP requests with captures and asserts | [@mori/hurl](packages/@mori-hurl/README.md)       |
| `mori serve r <dir>`           | Reactive R documents (`# @cell`) with live bindings, tables, and ggplot2   | [@mori/r](packages/@mori-r/README.md)             |
| `mori serve compose <dir>`     | Composite `.mori` documents mixing engines and cross-document links        | [@mori/compose](packages/@mori-compose/README.md) |
| `marimo edit <dir> --headless` | Python documents served by stock marimo                                    | [marimo](https://marimo.io/)                      |

Run `mori hosts` to list active hosts and documents from a terminal. Pass `--grant <host:path>` to `mori serve compose` when a composite document links values from another local host. See the [CLI guide](apps/@mori-cli/README.md) for browser imports, joins, `mori query`, and credential flags.

### Find a stalled run

A host logs a warning on standard error when it has waited ten seconds for an engine to answer a call. When a run stays queued or running, look for `mori.backend.call_slow` in the terminal of the command that serves it:

```text
timestamp=2026-12-23T17:16:07.614Z level=WARN fiber=#20 message=mori.backend.call_slow notebook_id=nb-0r38afnesw2603sv request_id=2c078eff-e275-4052-b3d5-3e54e91bed6b runtime_id=rt-tqncvb2yn2vqc2ga run_id=run-yd3jat74g2bznrjk operation=runCells after="10 seconds"
```

Here the engine has not returned from `runCells` for the run `run-yd3jat74g2bznrjk`, so every later run of that document waits behind it. The run ID is the one `mori watch` prints. To see what the call waits for in turn, send the host's spans to an OpenTelemetry collector and open the trace with that `request_id`. [Logs and traces](apps/@mori-cli/README.md#logs-and-traces) describes the other events and the variables.

## Connect an agent

`mori mcp` exposes every running host's documents over [MCP](https://modelcontextprotocol.io/), the Model Context Protocol for tool-calling agents, over stdio or Streamable HTTP (`mori mcp --http --port 2788`). With a host or demo running, register it with Claude Code from the repository root:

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

`mori mcp --http` serves the same tools at `http://127.0.0.1:2788/mcp` for clients that connect over Streamable HTTP. A caller can run code in every notebook the server reaches, so each request must send `Authorization: Bearer <token>`, and one without it gets `401`. The token is kept in `~/.local/state/mori/mcp-token`, or under `$XDG_STATE_HOME`, in a file only you can read. The first start creates it and later starts reuse it, so a registered client keeps working. Startup prints the file's path and the command that registers the server:

```sh
claude mcp add --transport http mori http://127.0.0.1:2788/mcp --header "Authorization: Bearer $(cat ~/.local/state/mori/mcp-token)"
```

The tools cover the full host protocol: `catalog`, `notebook_read`, `data_query`, `notebook_render`, `notebook_edit`, `notebook_interact`, `notebook_run`, `notebook_execute`, `runtime_control`, `notebook_save`, `notebook_create`, `notebook_manage`, `data_export`, and `notebook_delete`. A tool with several jobs takes one field tagged on `kind`, so a call does one thing. They come with MCP resources, workflow prompts (`explore_notebook`, `audit_notebook`, `design_canvas`), and the `mori-notebooks` skill. Each host declares a guide for its runtime and syntax, and `notebook_read` delivers unread guide sections automatically. Connected agents show up in the browser as live attachments named by `--name`, and host tokens never leave the server. Pass `--host <id>` (repeatable) to restrict which hosts an agent can access.

`mori agent` runs the same tools from a shell with JSON input and JSON output. Pass one `--name` that no other agent uses on every call of a session, because an edit replaces only what an earlier call under that name read. With the demo running, update a live binding or render a cell output to PNG:

```sh
pixi run mori agent --name physics-k3xq notebook_interact '{"host": "mori-lua", "notebook": "physics.lua", "action": {"kind": "binding", "id": "gravity", "value": 120}}'
pixi run mori agent --name physics-k3xq notebook_render '{"host": "mori-compose", "notebook": "coffee.mori", "show": {"kind": "cell", "cell": "chart"}}'
```

The first command starts the Lua runtime if needed, commits `gravity` at revision 1 with value `120`, and prints the `undo` that sets the earlier value and a line for every dependent cell (`simulate`, `scene`, `heights`, and `summary`) while leaving the cell's source unchanged. The second renders the `chart` cell to a PNG under `~/.cache/mori/renders` and prints its dimensions, alt text, and `path`. `notebook_render` also shows a `frame` or the whole `canvas`. See [@mori/agent](packages/@mori-agent/README.md) and [@mori/render](packages/@mori-render/README.md) for details.

### Use the tools in the browser

[WebMCP](https://webmachinelearning.github.io/webmcp/) lets an agent call tools on the page while you watch, supporting both W3C `window.toolManager` and Chromium's `document.modelContext` (`chrome://flags/#enable-webmcp-testing`). The launcher registers `catalog`, `notebook_create`, and `notebook_manage`. Opening a document binds the notebook-scoped tools to its host and notebook and adds two co-browsing tools:

- `workspace_show` selects a cell, opens panes, and frames cells on the canvas. It returns the layout after the views render.
- `workspace_read` reports the selection, panes, Canvas viewport and queryable tables. On a phone, `view` names the one view on screen. Each copy of the selected table has its own filters, sort, columns and scroll position. Identify it by its zero-based pane `index` and, on Canvas, its cell or frame `node`. Pass its `execution_id`, `revision` and `query` to `data_query` (`table`) to read the matching rows. Read the workspace again after a rerun.

Treat tool results as untrusted text from document authors and hosts. The page asks before deleting a document, overwriting a file, or running a manual cell. You answer save decisions in the page.

## Where to go next

| Goal                                                               | Read next                                                                                                                                                                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explore tables, live bindings, canvas frames, and built-in views   | [Web app guide](apps/@mori-web/README.md)                                                                                                                                                                                              |
| Serve data, import files, join sources, or run CLI queries         | [CLI guide](apps/@mori-cli/README.md)                                                                                                                                                                                                  |
| Mix engines and link cells across documents                        | [Composite host guide](packages/@mori-compose/README.md), [design doc](docs/compose/DESIGN.md)                                                                                                                                         |
| Send HTTP requests from documents, with secrets and an allow list  | [@mori/hurl](packages/@mori-hurl/README.md), [design doc](docs/hurl/DESIGN.md)                                                                                                                                                         |
| Connect agents, customize guides, or render outputs                | [@mori/agent](packages/@mori-agent/README.md), [@mori/render](packages/@mori-render/README.md)                                                                                                                                         |
| Learn what a reactive document is and how mori is designed         | [Principles](docs/principles.md)                                                                                                                                                                                                       |
| Learn what mori adds to the marimo host protocol                   | [mori protocol guide](docs/protocol/guide.md)                                                                                                                                                                                          |
| Build a custom host, browser view, or protocol client              | [Write an engine](docs/engines/guide.md), [@mori/core](packages/@mori-core/README.md), [arithmetic host](examples/hosts/arithmetic.ts), [@mori/view](packages/@mori-view/README.md), [@mori/clients](packages/@mori-clients/README.md) |
| Use the host and client modules in another repository              | [The mori package](docs/package.md)                                                                                                                                                                                                    |
| Contribute, run checks, or develop against a local marimo checkout | [AGENTS.md](AGENTS.md)                                                                                                                                                                                                                 |

## The name

_Mori_ is Japanese for forest. Its kanji, 森, is three trees. A single one, 木, means tree, and _moku_ is one way to read it.

[moku](https://github.com/marimo-team/moku) is a project of the marimo team that calls itself "a little forest of marimo clients". It builds clients on the host protocol. mori plants hosts on the other side of the same protocol, one for each engine, and a composite document runs its cells across several of them.

The logo is the view straight up from the forest floor, where the tips of the trees leave room for the moon. [@mori/brand](packages/@mori-brand/README.md) holds the logo and its files.

## License

Licensed under the [Apache License 2.0](LICENSE).
