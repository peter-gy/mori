# @mori/web

mori's browser app: every host on this machine in one launcher, and side-by-side panes that show one live notebook through different views.

```sh
bun apps/@mori-cli/src/main.ts demo --marimo ~/src/marimo
```

`mori demo` serves example SQL, JavaScript, and Python hosts and prints a launch link such as `http://127.0.0.1:2780/#key=…`. Open it, pick a notebook, and press **+** on the parameter the workspace offers. Its dependents turn orange in every pane, run, and settle back to navy. `mori web` opens the same app for hosts that are already running.

The app reads the launch key from the link's fragment, trades it for a session token with the gateway, and removes it from the address bar. Every request sends the token as `Authorization: Bearer <token>`, and the tab keeps it in `sessionStorage`, so a reload keeps the session and a new tab needs the launch link. A tab without a session shows how to open the link.

## Pages

| Route                                                 | Shows                                                                                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                                   | Every host the gateway reaches, grouped by engine, with each notebook's runtime and attached clients. **Add host** registers a host by its API URL and token. |
| `/h/:host/n/:notebook?panes=notebook,graph&cell=<id>` | One notebook in one to three panes. `panes` lists each pane's view and `cell` is the selection every pane highlights.                                         |

The workspace header switches hosts and notebooks while keeping `panes`, so a Graph pane follows the swap from a DuckDB pipeline to a JavaScript model to a marimo notebook. The header says whether the document has reached storage and offers **Save** when the host permits `notebook.save`. The runtime menu starts, interrupts, restarts, and stops the runtime, and Interrupt is available whenever the runtime is ready. **Run stale** runs every outdated or unexecuted cell once the notebook's snapshot is live, and starts a runtime first when the notebook has none. Avatars list the attached browsers, CLIs, and agents, and the header shows the latest custom events once a client sends any.

## Views

| Id          | View                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `notebook`  | The notebook as a document, outputs first, with each cell's code highlighted by Shiki and edited in place. Prose, tables, charts, and images show their code while their cell is selected. A thin gutter carries each cell's state, and hovering a cell shows its run button and menu. ⌘↵ or ⇧↵ saves a draft and runs the cell, and Esc discards it. A cell that only binds numbers gets − and + controls, and a cell waiting at `input()` shows a field to answer it. |
| `graph`     | Cells in dependency layers, colored by state. Selecting a cell lights the cells it reads in navy and the cells that read it in seafoam.                                                                                                                                                                                                                                                                                                                                 |
| `flow`      | Cells in document order with dependencies as arcs.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `runs`      | Recent runs as timelines of their executions. Active runs can be cancelled.                                                                                                                                                                                                                                                                                                                                                                                             |
| `variables` | Bound names with types, previews, and revisions. A row flashes when a run replaces its value.                                                                                                                                                                                                                                                                                                                                                                           |
| `freshness` | Stale cells grouped by reason, each with the change that started it and the cells it passed through.                                                                                                                                                                                                                                                                                                                                                                    |

A view is a component built on [`@mori/view`](../../packages/@mori-view/README.md). [main.ts](src/main.ts) registers the views the panes offer:

```ts
const views = [notebook, graph, flow, runs, variables, freshness] as const;
const Web = App.make<View.Requirements<(typeof views)[number]>>(views);
```

Engines run cells in milliseconds, so a nudge waits 650 milliseconds between its edit and its run to let the outdated state show. The Notebook, Graph, and Flow views mark a cell with a short seafoam glow when it gets a new result, staggered by dependency layer. The Variables view flashes a row whose revision changed. The Runs view draws each run's executions as a timeline, and the Freshness view groups stale cells by reason as their state changes.

A cell whose first line names its engine, as the cells of a composite notebook do with `%%sql` and `%%js`, shows that engine's logo beside its name in the Notebook view, and its parameter nudges edit the literal below the marker.

A draft in the Notebook view keeps the etag of the cell it started from. If another client changes the cell first, the edit fails, the cell shows **changed elsewhere**, and running the draft again replaces their version. An accepted edit runs the revision it wrote and saves that document on hosts that permit `notebook.save`.

HTML outputs, including the HTML marimo sends for `mo.md`, render in an iframe whose sandbox gives the document an opaque origin, so it can't read the page or call the gateway as the tab. A content security policy lets only the frame's own sizing script run, and loads images and fonts only from `data:` and `blob:` URLs. Links in an output open in a new tab, and marimo's interactive elements show a placeholder. SVG and other images render as `<img>`.

## Develop

```sh
bun apps/@mori-cli/src/main.ts web --key dev --public-origin http://localhost:5173
vp dev    # in apps/@mori-web
```

`vp dev` serves the app with hot reload on `http://localhost:5173` and proxies `/api` to the gateway on port 2780, which answers that origin only when `--public-origin` lists it. Open `http://localhost:5173/#key=dev`. `vp build` writes `dist`, which `mori web` serves.

The launcher reads each composite notebook’s engines from the host catalog. Opening the notebook follows its document, runs, and bindings through the mori Effect client.
