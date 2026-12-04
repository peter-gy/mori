<h1 align="center">mori</h1>

<p align="center">custom marimo hosts and the clients that read them</p>

mori opens reactive notebooks in a browser, terminal, or agent through the [marimo host protocol](https://github.com/marimo-team/marimo/blob/49d0df8d0d8a258c262a2766ce7f9ec77a68a55c/protocols/host/spec.md). Open a notebook once and inspect its cells, dependencies, runs, and variables in linked views. Hosts can expose editing, execution, and inputs for their own runtimes. The project is experimental.

## Getting started

Install [Bun](https://bun.sh/), which runs the workspace, and Git. The SQLite worker needs [Node.js 24.16 or later on the 24.x line, or Node.js 26 or newer](https://nodejs.org/download/release/v24.16.0/docs/api/sqlite.html#databaseserializedbname) on `PATH`.

```sh
git clone https://github.com/peter-gy/mori.git
cd mori
bun setup
bun run --cwd apps/@mori-web build
demo_dir=$(mktemp -d)
bun apps/@mori-cli/src/main.ts demo "$demo_dir" --port 0 --no-discovery --print-launch-link
```

Open the printed `web` link. The demo writes its examples to the temporary directory and serves them on loopback. `--no-discovery` keeps other locally discovered hosts out of the launcher. Keep the launch link private because it grants access to the demo hosts.

Under **DuckDB + SQLite**, open **ecommerce_analytics.duckdb** and choose **Run notebook**. Its cells read three years of an online shop's orders, returns, and campaigns, and each query follows the parameters above it, such as `since` and `min_orders`. **city_bikes.duckdb** follows 100,000 bike-share trips through the day and the weather, and **research_graph.sqlite** ranks the topics, authors, and venues of an open research graph. Follow the [data workspace walkthrough](apps/@mori-web/README.md#query-the-demo-data) to add a query, filter and export its results, turn a filter into SQL, or start a scratch notebook. Use [Inputs](apps/@mori-web/README.md#use-inputs) to change the forecast in **pricing.js**, the orbit in **orbits.js**, and the rule in **automata.js** while they run. Under **Lua**, run **physics.lua** and drag `gravity` under **Inputs**: the balls replay their fall under the new gravity while the cell's source stays as it is. Under **Composite**, run **rides.mori** and drag `hour` and `rain`: DuckDB picks the matching day from the linked bike trips and Lua replays that hour's rides on a map. In **fireflies.mori**, JavaScript integrates coupled oscillators and Lua draws the meadow. Drag `coupling` past the value the sweep marks and the flashes lock together. Under **Malloy**, run **shop.malloynb**: it imports `models/orders.malloy`, which builds on `models/catalog.malloy`, and its queries follow the `region` and `min_orders` givens under **Inputs**. **coffee.mori** under **Composite** models a café's day in Malloy over a DuckDB menu and JavaScript orders, draws it in Lua, and links the shop's regulars.

`bun setup` fetches the marimo revision pinned in [package.json](package.json) and builds the protocol and client used by mori. `bun apps/@mori-cli/src/main.ts` runs the [mori CLI](apps/@mori-cli/README.md).

### Add Python

Install [uv](https://docs.astral.sh/uv/), the Python package manager the demo runs marimo with, and restart the demo with the checkout that setup fetched.

```sh
bun apps/@mori-cli/src/main.ts demo "$demo_dir" --port 0 --no-discovery --print-launch-link --marimo ".cache/marimo/$(bun -p 'require("./package.json").marimo.revision')"
```

The demo now also serves marimo's own host with `queueing.py`, `carbon_budget.py`, and `docstrings.py`, and the composite host gains a Python engine. Open **members.mori** and choose **Run notebook**: DuckDB picks the invited customers, Python simulates the membership, and Lua draws the outlook as you drag `fee`. Then run **checkout.mori**, which links `members.mori`, `queueing.py`, and the shop's orders. Its Python cell asks for the hourly cost of a till under **Inputs**, and dragging `tills` replays the busiest hour. Open **conference.mori** last. It asks what next year's conference costs if part of it moves online, with a cell in every engine and a link to a notebook on every host. DuckDB finds the community in `research_graph.sqlite`, Python weighs its flights against the budget in `carbon_budget.py`, Malloy orders coffee for the breaks from the shop's model, JavaScript adds up the bill, and Lua draws the journeys. Drag `in_person` under **Inputs** and the map, the coffee order, and the bill follow within a few hundred milliseconds. Without `--marimo`, the notebook runs everything except its Python cells and the marimo link. The [composite guide](packages/@mori-compose/README.md#linked-notebooks) explains the links and their grants.

Set `MARIMO_CHECKOUT` to build the vendored packages from a marimo checkout of your own. [AGENTS.md](AGENTS.md#local-marimo-checkout) describes that workflow.

## Connect an agent

`mori mcp` gives a coding agent the notebooks of every host on this machine as MCP tools over stdio. With the demo running, register it with your harness. For Claude Code, run this at the repository root:

```sh
claude mcp add mori -- bun "$PWD/apps/@mori-cli/src/main.ts" mcp --name claude
```

For Codex, add the server to `~/.codex/config.toml`:

```toml
[mcp_servers.mori]
command = "bun"
args = ["/path/to/mori/apps/@mori-cli/src/main.ts", "mcp", "--name", "codex"]
```

The server finds hosts through the same discovery records as `mori hosts`, so it reaches the demo's hosts and any `mori serve` or `marimo edit` you start later. At connect it sends a short orientation that lists the running hosts and points the agent to `catalog_read` and `guide_read`. Each protocol operation is a tool named after it, such as `runtime_run` for `runtime.run`, beside `catalog_read`, `guide_read`, `notebook_read`, and `notebook_follow`, which read the streams and guides. The agent appears on each notebook it opens as an attachment of kind `agent`, named by `--name`, so people looking at the same notebook see it. The server holds the host tokens and never returns one.

The same tools run from a shell. In the commands that follow, `mori` means `bun apps/@mori-cli/src/main.ts` run at the repository root. `mori agent` prints the instructions and the tools, `mori agent help <tool>` prints a tool's parameters, and `mori agent <tool> '<json>'` calls one and prints its JSON result. With the demo running, change the gravity of the Lua physics notebook:

```sh
mori agent binding_commit '{"host": "mori-lua", "notebook": "physics.lua", "binding": "gravity", "value": 120}'
```

The command starts the notebook's runtime when none runs. It prints the binding at revision 1 with value 120, and under `run` every cell that ran with the new value, each with outcome `succeeded` and its output, through `summary`, which counts each ball's bounces. The source of the `gravity` cell keeps its starting value of 240. A failed call prints the host's problem and a `next` step on stderr and exits with status 1. Shell calls with the same `--name` share what the agent read through a private file in `~/.local/state/mori`, or `$XDG_STATE_HOME/mori` when that is set, so an edit in one call is checked against the read in an earlier one.

`guide_read` returns the guide composed for a notebook: how to work with mori hosts, then the guide its host declares, the guides of the engines its cells use, its project's root `AGENTS.md`, and its own guidance in `app_config["mori.guide"]`, which `notebook_configure` sets. Without a notebook it returns the shared rules or one host's guides. `notebook_read` leads with the sections the agent has not read yet, so each section arrives once per MCP session or shell `--name`. `mori mcp` also serves the guides as resources and as a `mori-notebooks` skill, which `mori agent skill <dir>` writes to disk for harnesses that install skills from files. [How the toolkit works](packages/@mori-agent/README.md)

An agent arranges the Canvas with `notebook_configure`, and every browser open on the notebook shows the change at once:

```sh
mori agent notebook_configure '{"host": "mori-compose", "notebook": "conference.mori", "canvas": {"arrangement": "engines", "positions": {"frame:bill": {"right_of": "cells"}}, "frames": [{"id": "bill", "title": "What the conference costs", "layout": {"row": ["travel", {"column": ["journeys", "verdict"]}]}}]}}'
```

An agent sees what a person sees with `notebook_render`. It draws a cell's output, a frame, or the whole canvas as a PNG, which `mori mcp` returns as an image beside a line of metadata and `mori agent` writes to a file whose path it prints, for the harness to open:

```sh
mori agent notebook_render '{"host": "mori-compose", "notebook": "coffee.mori", "cell": "chart"}'
```

It prints the cell's freshness, the image's size, its alt text, notes on what the picture leaves out, and `path`, a PNG under `~/.cache/mori/renders`. Drawings in SVG, such as Lua scenes and JavaScript, Python and Altair charts, draw in the process with resvg. Tables, HTML, Markdown, frames and the canvas draw in a headless Chromium from the built web app, which the first such render installs into `~/.cache/mori/browsers`. Pass `"format": "html"` for the rendered markup instead, which needs no browser. `mori web` serves the same renderer at `POST /api/hosts/<id>/render`. [How rendering works](packages/@mori-render/README.md)

Through `mori mcp` or `mori agent`, an agent can edit and run code on every host it finds with your user's privileges, as a launch link can. Pass `--host <id>` once per host to limit it to those hosts.

## Choose an integration

| What you want to do                                                                           | Where it belongs                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Publish an interactive explanation that a reader can use offline                              | Put the calculation and controls in the page itself, for example with [vangle](https://koaning.github.io/vangle/docs/javascript.html) reactive HTML. A static page needs no host.                               |
| Show a running notebook in a different way                                                    | Register a [view](#add-a-view). The app supplies the same live notebook and selection to each pane.                                                                                                             |
| Let a coding agent work with the notebooks on this machine                                    | Run [`mori mcp`](#connect-an-agent), or `mori agent` from a shell. Each protocol operation is a tool, and `guide_read` returns the guide for each notebook.                                                     |
| Drive an existing notebook from your own program                                              | Use a [protocol client](packages/@mori-clients/README.md). It can follow state, submit an edit and run its accepted revision.                                                                                   |
| Let independent clients operate the same database, language runtime, or mixed-engine notebook | Provide a [host](#write-a-custom-host). Its backend evaluates or persists the notebook and the host publishes the accepted state. [@mori/lua](packages/@mori-lua/README.md) serves a language runtime this way. |

## Add a view

A view is an [Effect UI](https://github.com/Effect-TS/effect/tree/main/ai-docs/src/90_ui) component registered with `View.define` from [@mori/view](packages/@mori-view/README.md). It receives `View.Props`: the host's gateway id in `host`, the notebook's id in `notebook`, and the cell selected across panes in `selected`. It reads the notebook through the `Notebook.Live` query and changes the selection by emitting `View.Events.Selected`:

```ts
import { Html } from "effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";

const StaleCount = Html.component({
  name: "StaleCount",
  props: View.Props,
  model: Schema.Struct({}),
  message: Schema.Never,
  events: View.Events,
  queries: {
    notebook: { query: Notebook.Live, args: ({ props }) => View.target(props) },
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    AsyncResult.isSuccess(h.queries.notebook)
      ? h.p(`${Snapshot.stale(h.queries.notebook.value).length} cells need a run`)
      : h.p("Connecting…"),
});

export const staleCount = View.define({
  id: "stale-count",
  title: "Stale count",
  description: "How many cells need a run.",
  icon: "freshness",
  component: StaleCount,
});
```

Add `staleCount` to the `views` list in [main.ts](apps/@mori-web/src/main.ts), and every pane's view picker offers it for notebooks on any host. The [web app README](apps/@mori-web/README.md) describes the built-in views.

## Write a custom host

The [arithmetic example](examples/hosts/arithmetic.ts) serves an in-memory order. Run it in one terminal after setup.

```sh
bun examples/hosts/arithmetic.ts
```

Build and start the web app in another terminal so it discovers the running host.

```sh
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts web --port 0 --print-launch-link
```

Open the printed link and choose **Order** on the arithmetic host. The cells define `price = 120`, `tax = price * 0.25`, and `total = price + tax`. Change the price to 200 and run it. The graph shows which cells read the price, and the notebook reports a tax of 50 and a total of 250.

The host provides a catalog and registers the order with a backend. The backend’s `analyze` hook reports the names and parents of each cell, and its `syntax` hook declares `price = 120` as a source parameter that Inputs can change. Its `runCells` evaluates the requested cells and their dependents, then reports each result to [core](packages/@mori-core/README.md). For example, after evaluating a cell the arithmetic backend reports its output and the name it bound:

```ts
const preview = String(value);
const media = { mimetype: "text/plain", data: preview };
yield * report(Backend.Event.OutputDisplayed({ executionId, media }));
yield * report(Backend.Event.VariableBound({ executionId, name, preview }));
```

Core owns run ordering, cell versions and event streams. `serveHost` mounts the protocol on loopback and publishes a discovery record for the lifetime of the listener. The [arithmetic host test](examples/hosts/arithmetic.integration.test.ts) drives it with the stock marimo client.

### Available hosts

| Host                                      | Started with                   | A cell is                                                                                      |
| ----------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------- |
| SQL                                       | `mori serve sql <path>`        | a table, view, or query in a `.duckdb` or `.sqlite` file                                       |
| JavaScript                                | `mori serve js <dir>`          | JavaScript evaluated reactively in a worker thread                                             |
| [Lua](packages/@mori-lua/README.md)       | `mori serve lua <dir>`         | Lua evaluated reactively in a worker, with live inputs and animated drawings                   |
| [Malloy](packages/@mori-malloy/README.md) | `mori serve malloy <dir>`      | a Malloy cell in a `.malloynb` notebook or a statement of a `.malloy` model, queried on DuckDB |
| Composite                                 | `mori serve compose <dir>`     | a `%%sql`, `%%python`, `%%js`, `%%lua`, or `%%malloy` cell, and every engine shares one graph  |
| marimo                                    | `marimo edit <dir> --headless` | a Python cell in stock marimo                                                                  |
| [Your own](#write-a-custom-host)          | `serveHost(...)`               | whatever your backend evaluates, such as `total = price + tax`                                 |

The composite host coordinates one document and run history across SQL, JavaScript, Lua, Malloy, and Python. Use it when a cell in one engine depends on results from another. To inspect independent notebooks side by side, open their existing hosts in `mori web`. [Composite notebooks and links](packages/@mori-compose/README.md)

## Workspaces

| Workspace                                          | Role                                                                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| [@mori/protocol](packages/@mori-protocol/)         | Host operation and stream schemas, mori's protocol features, the Effect client, and the OpenAPI document                   |
| [@mori/core](packages/@mori-core/)                 | The protocol engine every host shares. A host supplies a [Backend](packages/@mori-core/src/Backend.ts) per notebook        |
| [@mori/relations](packages/@mori-relations/)       | In-memory table captures and the relation queries over them, for hosts and views without a database                        |
| [@mori/sql](packages/@mori-sql/)                   | Host for `.duckdb` and `.sqlite` files, with tables, views, and queries as cells                                           |
| [@mori/sql-language](packages/@mori-sql-language/) | The SQL tokenizer and editor completion that SQL hosts and browser clients share                                           |
| [@mori/js](packages/@mori-js/)                     | Host for JavaScript notebooks evaluated reactively in a worker thread                                                      |
| [@mori/lua](packages/@mori-lua/)                   | Host for Lua notebooks with live inputs and drawings, evaluated in one Lua state per runtime                               |
| [@mori/malloy](packages/@mori-malloy/)             | Host for Malloy notebooks and models, whose imports compose and whose queries run on DuckDB                                |
| [@mori/compose](packages/@mori-compose/)           | Host for composite notebooks whose cells run in DuckDB, JavaScript, Lua, Malloy, and a marimo Python process the host owns |
| [@mori/gateway](packages/@mori-gateway/)           | One browser origin for every host on the machine, holding host tokens on the server                                        |
| [@mori/clients](packages/@mori-clients/)           | Client sessions, freshness, the dependency graph, and the auditor agent                                                    |
| [@mori/agent](packages/@mori-agent/)               | The agent toolkit behind `mori mcp` and `mori agent`: one tool per protocol operation, stream reads, and guides            |
| [@mori/render](packages/@mori-render/)             | The output components the web and the renderer share, and renders of cells, frames and the canvas as images or markup      |
| [@mori/view](packages/@mori-view/)                 | The custom view contract and the live notebook models views read                                                           |
| [@mori/design](packages/@mori-design/)             | Design tokens and styled primitives for views                                                                              |
| [@mori/web](apps/@mori-web/)                       | The browser app: a launcher of hosts and side-by-side panes, each showing one notebook through a different view            |
| [@mori/cli](apps/@mori-cli/)                       | The `mori` command                                                                                                         |
| [examples/hosts](examples/hosts/)                  | The arithmetic host, a minimal custom backend                                                                              |

## Checks, tests, and conformance

```sh
bun run check   # format, lint, and types
bun run knip
bun run test
```

The tests that start marimo run when `MARIMO_CHECKOUT` names a marimo checkout and uv is on `PATH`.

[conformance.py](scripts/conformance.py) runs marimo's live conformance suite from `$MARIMO_CHECKOUT` against a disposable host:

```sh
python3 scripts/conformance.py sql       # 123 passed, 1 skipped
python3 scripts/conformance.py compose   # 117 passed, 7 skipped
python3 scripts/conformance.py js        # 124 passed
python3 scripts/conformance.py lua       # 124 passed
python3 scripts/conformance.py malloy    # 124 passed
```

The suite writes its scratch programs in Python. The JavaScript, Lua, SQL, and Malloy profiles require `runtime.execute` and replace those programs with their own language through pytest plugins next to the script: [js_workloads.py](scripts/js_workloads.py) and [lua_workloads.py](scripts/lua_workloads.py) for the queue and interrupt cases, [sql_workloads.py](scripts/sql_workloads.py) for the same cases plus the successful scratch run, whose text a SQL host reports as an output item, and [malloy_workloads.py](scripts/malloy_workloads.py) for the SQL profile's cases plus the cell case's `x = 1`, which Malloy writes as a given. Each plugin names the upstream cases it rewrites and stops the run when the pinned suite no longer has them.

The composite host leaves out `runtime.execute`, so its seven scratch cases skip. The SQL host's skipped case needs `notebook.save`, which its scratch notebook leaves out.

To check any running host, such as your own, pass its discovery record to the suite from the marimo checkout:

```sh
uv run --locked --project protocols/host/conformance pytest \
  -c protocols/host/conformance/pyproject.toml \
  protocols/host/conformance protocols/host/experimental \
  --record ~/.local/state/marimo/hosts-v1/<id>.json --slow
```

## License

Licensed under the [Apache License 2.0](LICENSE).
