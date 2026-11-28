# @mori/web

mori's browser app: every host on this machine in one launcher, and side-by-side panes that show one live notebook through different views.

```sh
bun setup
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts demo --port 0 --print-launch-link
```

Run the commands at the repository root. The build writes `apps/@mori-web/dist/index.html` and its assets. Open the printed launch link, choose **pricing.js** on the JavaScript host, and select **Run stale** to see the subscription forecast. Press **+** beside a parameter to recalculate the chart.

For **tier.mori** and **revenue.mori**, install [uv](https://docs.astral.sh/uv/) and run the demo with the pinned marimo checkout prepared by `bun setup`:

```sh
bun apps/@mori-cli/src/main.ts demo --port 0 --print-launch-link --marimo ".cache/marimo/$(bun -p 'require("./package.json").marimo.revision')"
```

Run **threshold** in **tier.mori** to pass a DuckDB value through Python to JavaScript. Use `mori web --print-launch-link` for hosts that are already running. [Setup requirements](../../README.md#getting-started)

The app reads the launch key from the link's fragment, trades it for a session token with the gateway, and removes it from the address bar. Every request sends the token as `Authorization: Bearer <token>`, and the tab keeps it in `sessionStorage`, so a reload keeps the session and a new tab needs the launch link. A tab without a session shows how to open the link.

## Pages

| Route                                                 | Shows                                                                                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                                   | Every host the gateway reaches, grouped by engine, with each notebook's runtime and attached clients. **Add host** registers a host by its API URL and token. |
| `/h/:host/n/:notebook?panes=notebook,graph&cell=<id>` | One notebook in one to three panes. `panes` lists each pane's view and `cell` is the selection every pane highlights.                                         |

The workspace header switches hosts and notebooks while keeping `panes`, so a Graph pane follows the swap from a DuckDB pipeline to a JavaScript model to a marimo notebook. The header says whether the document has reached storage and offers **Save** when the host permits `notebook.save`. The runtime menu starts, interrupts, restarts, and stops the runtime, and Interrupt is available whenever the runtime is ready. **Run stale** runs every outdated or unexecuted cell once the notebook's snapshot is live, and starts a runtime first when the notebook has none. Avatars list the attached browsers, CLIs, and agents, and the header shows the latest custom events once a client sends any.

The launcher shows the engines each composite notebook publishes in its catalog.

## Views

| Id          | View                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notebook`  | The notebook as a document, outputs first, with each cell's code highlighted by Shiki and edited in place. Prose, tables, charts, and images show their code while their cell is selected. A thin gutter carries each cell's state, and hovering a cell shows its run button and menu. ⌘↵ or ⇧↵ saves a draft and runs the cell, and Esc discards it. A cell that only binds numbers gets − and + controls, and a cell waiting at `input()` shows a field to answer it. |
| `graph`     | Cells in dependency layers, colored by state. Selecting a cell lights the cells it reads in navy and the cells that read it in seafoam.                                                                                                                                                                                                                                                                                                                                 |
| `flow`      | Cells in document order with dependencies as arcs.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `lineage`   | The variable revisions the selected cell read or wrote, with links to the cells that produced them. A read that crossed engines in a composite notebook names the bytes that carried it.                                                                                                                                                                                                                                                                                |
| `runs`      | Recent runs as timelines of their executions. A composite run shows one lane per engine segment the host reports, with the values each engine received and how long each took. Active runs can be cancelled.                                                                                                                                                                                                                                                            |
| `variables` | Bound names with types, previews, and revisions. Select the cell in Bound by to highlight it across panes. A row flashes when a run replaces its value.                                                                                                                                                                                                                                                                                                                 |
| `freshness` | Stale cells grouped by reason, each with the change that started it and the cells it passed through.                                                                                                                                                                                                                                                                                                                                                                    |

A view is a component built on [`@mori/view`](../../packages/@mori-view/README.md). [main.ts](src/main.ts) registers the views the panes offer:

```ts
const views = [notebook, graph, flow, lineage, runs, variables, freshness] as const;
const Web = App.make<View.Requirements<(typeof views)[number]>>(views);
```

Engines run cells in milliseconds, so a nudge waits 650 milliseconds between its edit and its run to let the outdated state show. The Notebook, Graph, and Flow views mark a cell with a short seafoam glow when it gets a new result, staggered by dependency layer. The Variables view flashes a row whose revision changed. The Runs view draws each run's executions as a timeline, and the Freshness view groups stale cells by reason as their state changes.

A cell whose first line names its engine, as the cells of a composite notebook do with `%%sql` and `%%js`, shows that engine's logo beside its name in the Notebook view, and its parameter nudges edit the literal below the marker.

A draft in the Notebook view keeps the etag of the cell it started from. If another client changes the cell first, the edit fails, the cell shows **changed elsewhere**, and running the draft again replaces their version. An accepted edit runs the revision it wrote and saves that document on hosts that permit `notebook.save`.

HTML outputs, including the HTML marimo sends for `mo.md`, render in an iframe whose sandbox gives the document an opaque origin, so it can't read the page or call the gateway as the tab. A content security policy lets only the frame's own sizing script run, and loads images and fonts only from `data:` and `blob:` URLs. Links in an output open in a new tab, and marimo's interactive elements show a placeholder. SVG and other images render as `<img>`.

In mori hosts, the Notebook view shows a preview of plain-text output above 16 KiB. Select **Download full text** to save the retained result.

## Develop

Build the app and start a gateway at a free loopback port. Allow the origin Vite will serve.

```sh
bun setup
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts web --port 0 --print-launch-link --public-origin http://localhost:5173
```

In a second terminal, set `MORI_GATEWAY_URL` to the printed `http://127.0.0.1` origin with its port. Use the address before `/#key=…`.

```sh
MORI_GATEWAY_URL="http://127.0.0.1:<gateway-port>" bun run --cwd apps/@mori-web dev --host localhost --port 5173 --strictPort
```

Vite prints the target it uses for `/api`. Open the printed launch link for `http://localhost:5173` to use the app with hot reload.
