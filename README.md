<h1 align="center">mori</h1>

<p align="center">custom marimo hosts and the clients that read them</p>

## About

mori builds custom hosts and custom clients on the marimo [host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md). A host decides how a computation graph is stored and evaluated: DuckDB and SQLite databases, JavaScript in a worker, Python in marimo itself, or one graph whose cells run in different engines. A client reads any host through the same catalog, document, analysis, runs, variables, and freshness, so one view renders every engine. The code is **experimental and not for production use**.

```sh
bun setup
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts demo --port 0 --print-launch-link
```

`mori demo` writes examples to `./mori-examples`. Each launch runs seed cells in the existing ecommerce and pricing notebooks and runs `queueing.py` when Python is enabled. Open the launch link, choose **pricing.js** on the JavaScript host, and select **Run stale**. The notebook shows a subscription forecast. Press **+** beside a parameter to recalculate its chart and summary.

## Workspaces

| Workspace                                  | Role                                                                                                                                                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [@mori/protocol](packages/@mori-protocol/) | Host operations and stream schemas, the Effect client, and the OpenAPI document                                                                                                                        |
| [@mori/core](packages/@mori-core/)         | The protocol engine every host shares: documents, the event log, idempotency, notebooks, the catalog, HTTP, and discovery records. A host implements its [Backend](packages/@mori-core/src/Backend.ts) |
| [@mori/sql](packages/@mori-sql/)           | Host for `.duckdb` and `.sqlite` files, with tables, views, and queries as cells and foreign keys and view reads as edges                                                                              |
| [@mori/js](packages/@mori-js/)             | Host for JavaScript notebooks evaluated reactively in a worker thread, with SVG charts and interruptible loops                                                                                         |
| [@mori/compose](packages/@mori-compose/)   | Host for composite notebooks, whose `%%sql` and `%%js` cells run in private DuckDB and JavaScript notebooks and form one reactive graph                                                                |
| [@mori/gateway](packages/@mori-gateway/)   | One browser origin for every host on the machine, holding host tokens on the server                                                                                                                    |
| [@mori/clients](packages/@mori-clients/)   | Client sessions, freshness, the dependency graph, and the auditor agent, over the mori Effect client                                                                                                   |
| [@mori/view](packages/@mori-view/)         | The contract for a custom view and the live notebook models views read                                                                                                                                 |
| [@mori/design](packages/@mori-design/)     | Design tokens and styled primitives for views built on [Effect UI](https://github.com/Effect-TS/ui)                                                                                                    |
| [@mori/web](apps/@mori-web/)               | The browser app: a launcher of hosts and side-by-side panes, each showing one notebook through a different view                                                                                        |
| [@mori/cli](apps/@mori-cli/)               | The `mori` command: `demo`, `web`, `serve`, `examples`, `hosts`, `inspect`, `watch`, `query`, `audit`                                                                                                  |

## Getting started

Use [Bun](https://bun.sh/) to run the workspace and Git to fetch the marimo source. The SQLite worker requires [Node.js 24.16 or later on the 24.x line, or Node.js 26 or newer](https://nodejs.org/download/release/v24.16.0/docs/api/sqlite.html#databaseserializedbname) on `PATH`. Install [uv](https://docs.astral.sh/uv/), the Python package manager, to include marimo's Python host.

```sh
bun setup
```

Setup fetches the marimo revision in the `marimo` field of [package.json](package.json), builds marimo's host protocol and client packages with marimo's pinned pnpm, and vendors them into [vendor](vendor/). Set `MARIMO_CHECKOUT` to build from an existing marimo checkout. Setup runs pnpm there and refreshes its built packages. Use a dedicated checkout for parallel work. Offline setup requires cached downloads for the pinned pnpm release and both workspaces' dependencies. The default setup keeps the pinned checkout under `.cache/marimo`.

To run the three-engine examples, install [uv](https://docs.astral.sh/uv/) and start the demo with that checkout after building the web app:

```sh
bun apps/@mori-cli/src/main.ts demo --port 0 --print-launch-link --marimo ".cache/marimo/$(bun -p 'require("./package.json").marimo.revision')"
```

Open **tier.mori** and run **threshold**. DuckDB supplies the threshold, Python builds the plan, and JavaScript displays its tier and discount. Run **greeting** separately to answer the Python prompt. **revenue.mori** also needs the running SQL and JavaScript source notebooks described in the [composite guide](packages/@mori-compose/README.md#linked-notebooks). After **revenue.mori** has run, **outlook.mori** links its forecast and samples the checkout queue from **queueing.py** on marimo's host.

Run hosts on their own with `mori serve sql <path>`, `mori serve js <dir>`, or `mori serve compose <dir>`, and open every host on the machine, including `marimo edit` sessions, with `mori web --print-launch-link`. The [CLI README](apps/@mori-cli/README.md) lists every command.

## Add a host or a view

A host is a package that depends on `@mori/core` and provides `Host.Service`, as `@mori/sql` and `@mori/js` do. The [echo backend](packages/@mori-core/README.md) shows a complete host. Serve it with `serveHost` from [Serve.ts](apps/@mori-cli/src/Serve.ts) and it appears in the web app, in `mori hosts`, and in moku.

A view is an Effect UI component registered with `View.define` from `@mori/view`. Its props are `View.Props`: the host's gateway id in `host`, the notebook's id in `notebook`, and the cell selected in every pane in `selected`. The view reads the notebook's state by declaring the `Notebook.Live` query for those props, and asks for a new selection by emitting `View.Events.Selected`:

```ts
import { Html } from "@effect/ui/html";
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

Add `staleCount` to the `views` list in the web app's [main.ts](apps/@mori-web/src/main.ts), and every pane's view picker offers it. The [@mori/view README](packages/@mori-view/README.md) describes the snapshot and the commands, and the [web app README](apps/@mori-web/README.md) shows the built-in views.

## Checks, tests, and conformance

```sh
bun run check   # format, lint with @cloudflare/oxlint-config, and types
bun run knip
bun run test
bun run test:coverage  # coverage/index.html
```

Set `MARIMO_CHECKOUT` to the pinned marimo checkout and run a live conformance profile against a disposable host.

```sh
python3 scripts/conformance.py sql
python3 scripts/conformance.py compose
python3 scripts/conformance.py js
```

Compose runs the suite’s Python cells with its Python engine. SQL and Compose skip the cases that require the optional scratch operation, `runtime.execute`. The JavaScript profile supplies JavaScript scratch programs for the upstream queue and interrupt assertions.

To check a running host directly, pass its discovery record to marimo’s suite.

```sh
cd ~/src/marimo
uv run --locked --project protocols/host/conformance pytest \
  -c protocols/host/conformance/pyproject.toml \
  protocols/host/conformance protocols/host/experimental \
  --record ~/.local/state/marimo/hosts-v1/<id>.json --slow
```

## License

Licensed under the [Apache License 2.0](LICENSE).
