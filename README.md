<h1 align="center">mori</h1>

<p align="center">custom marimo hosts and the clients that read them</p>

mori serves notebooks over the marimo [host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md), the HTTP and server-sent-events API through which clients list a host's notebooks, edit cells, run them, and follow executions, outputs, and variables. A host decides how cells are stored and evaluated. A client reads any host through the same catalog, documents, analysis, runs, and variables, so one set of views shows every engine. The code is **experimental and not for production use**.

`mori web` opens every host on the machine side by side, mori's own and marimo's:

| Host                             | Started with                   | A cell is                                                                    |
| -------------------------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| SQL                              | `mori serve sql <path>`        | a table, view, or query in a `.duckdb` or `.sqlite` file                     |
| JavaScript                       | `mori serve js <dir>`          | JavaScript evaluated reactively in a worker thread                           |
| Composite                        | `mori serve compose <dir>`     | a `%%sql`, `%%python`, or `%%js` cell, and all three engines share one graph |
| marimo                           | `marimo edit <dir> --headless` | a Python cell in stock marimo                                                |
| [Your own](#write-a-custom-host) | `serveHost(...)`               | whatever your backend evaluates, such as `total = price + tax`               |

The composite host is a host of hosts. Its backend evaluates each engine's cells in private notebooks on that engine's host: DuckDB through the SQL host, JavaScript through the JavaScript host, and Python through a `marimo edit` process it owns. Clients see one notebook with one document, analysis, and run history, and its link cells import variables from notebooks on other running hosts, stock marimo included. Each mori host passes marimo's own [conformance suite](#checks-tests-and-conformance).

## Getting started

Install [Bun](https://bun.sh/), which runs the workspace, and Git. The SQLite worker needs [Node.js 24.16 or later on the 24.x line, or Node.js 26 or newer](https://nodejs.org/download/release/v24.16.0/docs/api/sqlite.html#databaseserializedbname) on `PATH`.

```sh
git clone https://github.com/peter-gy/mori.git
cd mori
bun setup
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts demo --port 0 --print-launch-link
```

`bun setup` fetches the marimo revision named in the `marimo` field of [package.json](package.json) into `.cache/marimo/<revision>`, builds marimo's host protocol and client packages with marimo's pinned pnpm, and vendors them into [vendor](vendor/). `mori demo` writes example notebooks to `./mori-examples`, serves the SQL, JavaScript, and composite hosts, and prints a `web` link.

Open the `web` link, choose **pricing.js** under JavaScript, and select **Run stale**. The notebook shows a subscription forecast. Press **+** beside `growth`, and the chart, tables, and summary that read it run again while the Graph pane marks each cell outdated, then current.

`bun apps/@mori-cli/src/main.ts` is the `mori` command. The [CLI README](apps/@mori-cli/README.md) lists every command.

### Add Python

Install [uv](https://docs.astral.sh/uv/), the Python package manager the demo runs marimo with, and pass the checkout that setup fetched:

```sh
bun apps/@mori-cli/src/main.ts demo --port 0 --print-launch-link --marimo ".cache/marimo/$(bun -p 'require("./package.json").marimo.revision')"
```

The demo now also serves marimo's own host with `queueing.py` and `carbon_budget.py`, and the composite host gains a Python engine. Open **tier.mori** and run **threshold**: DuckDB holds the threshold, Python turns it into a plan, and JavaScript labels it. The [composite guide](packages/@mori-compose/README.md#linked-notebooks) explains **revenue.mori** and **outlook.mori**, which link notebooks across hosts.

Set `MARIMO_CHECKOUT` to build the vendored packages from a marimo checkout of your own. [AGENTS.md](AGENTS.md#local-marimo-checkout) describes that workflow.

## Write a custom host

A host is a layer that provides `Host.Service` from [@mori/core](packages/@mori-core/README.md). Core owns everything the protocol makes observable: the catalog, documents and etags, the run queue, executions, variables and their revisions, idempotent mutations, and the event streams. Each notebook gets a `Backend` that runs cells and reports what happened.

[examples/hosts/arithmetic.ts](examples/hosts/arithmetic.ts) is a complete host whose cells are `name = expression` lines, such as `tax = price * 0.25`. Its backend reports each cell's definitions and parents through the optional `analyze` hook, so clients draw the dependency graph and compute freshness. `runCells` runs the requested cells and every cell that reads from them, parents first:

```ts
const make: Backend.Make = ({ report }) =>
  Effect.sync(() => {
    const values = new Map<string, number>();

    return {
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.andThen(
          Effect.sync(() => values.clear()),
          report(Backend.Event.Running({ runtimeId })),
        ),
      stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
      analyze: (document) => Effect.succeed(analyze(document)),
      runCells: ({ runId, document, cellIds }) =>
        Effect.gen(function* () {
          // The requested cells and every cell that reads from them, parents first.
          const cells = [...document.cells.values()];
          const graph = analyze(document);
          const seen = new Set<Document.Cell>();
          const order: Array<Document.Cell> = [];
          const visit = (cell: Document.Cell) => {
            if (!seen.has(cell)) {
              seen.add(cell);
              cells
                .filter((c) => graph[c.id]?.parents?.includes(cell.id))
                .forEach(visit);
              order.unshift(cell);
            }
          };
          cells.filter((cell) => cellIds.includes(cell.id)).forEach(visit);

          const executions = order.map((cell) => ({
            id: Ids.execution(),
            cellId: cell.id,
            codeFingerprint: cell.code_fingerprint,
            code: cell.code,
          }));
          yield* report(Backend.Event.Planned({ runId, executions }));

          let failed = false;
          for (const { id: executionId, code } of executions) {
            yield* report(Backend.Event.Started({ executionId }));
            let outcome: Protocol.ExecutionOutcome = { kind: "succeeded" };
            try {
              const { name, value } = evaluate(code, values);
              const preview = String(value);
              values.set(name, value);
              const media = { mimetype: "text/plain", data: preview };
              yield* report(Backend.Event.OutputDisplayed({ executionId, media }));
              yield* report(
                Backend.Event.VariableBound({ executionId, name, preview }),
              );
            } catch (error) {
              failed = true;
              values.delete(parse(code).name);
              outcome = failure(error);
            }
            yield* report(Backend.Event.Completed({ executionId, outcome }));
          }
          const outcome = failed ? "failed" : "succeeded";
          yield* report(Backend.Event.RunDone({ runId, outcome }));
        }),
      cancel: () => Effect.void,
      interrupt: Effect.void,
      replyInput: (inputId) =>
        Effect.fail(new Problems.NotFoundProblem({ detail: `No input ${inputId}` })),
      forget: () => Effect.void,
    };
  });
```

The reports drive everything a client sees. `Planned` publishes the run's executions as queued and replaces each cell's previous result. `Started`, `OutputDisplayed`, `VariableBound`, and `Completed` move one execution through its lifecycle, and `RunDone` ends the run. A `Completed` report without `dependsOn` records the revisions of the names that `analyze` says the cell reads, so an edit to `price` marks `tax` and `total` outdated until they run again. The full file defines `parse`, `evaluate`, `analyze`, and `failure`, and registers an `Order` notebook in an in-memory project. [Backend.ts](packages/@mori-core/src/Backend.ts) documents every command and report.

### Serve it

`serveHost` from [Serve.ts](apps/@mori-cli/src/Serve.ts) answers the host API on loopback with a bearer token and publishes a discovery record in `$XDG_STATE_HOME/marimo/hosts-v1`, or `~/.local/state/marimo/hosts-v1`, until its scope closes. The example serves its `layer` when run directly:

```ts
if (import.meta.main) {
  const server = Effect.runFork(
    Effect.gen(function* () {
      const served = yield* serveHost({ host: layer, port: 0, name: "arithmetic" });
      process.stdout.write(`Serving ${served.api}\nRecord ${served.record}\n`);
      return yield* Effect.never;
    }).pipe(Effect.scoped),
  );
  process.once("SIGINT", () => Effect.runFork(Fiber.interrupt(server)));
}
```

Interrupting the fiber on Ctrl-C closes the scope, which stops the server and removes the record.

Run the example, and it prints its API URL and record path:

```sh
bun examples/hosts/arithmetic.ts
```

Every client that reads discovery records now finds it. `mori hosts` lists it as `arithmetic` with its `Order` notebook. `mori web --print-launch-link` shows it under **Other**, where the Notebook view runs it and the Graph view draws `price → tax → total`. Once its runtime is running, marimo's own pair client lists the notebook too:

```sh
cd <marimo checkout>
uv run marimo pair list
```

[arithmetic.test.ts](examples/hosts/arithmetic.test.ts) serves the example's `layer` with `serveHost` and drives it with marimo's stock `@marimo-team/client`. It edits `price`, runs it, and checks that `tax` and `total` run again in the same run with new outputs. The host passes marimo's conformance suite with the same results as the SQL host, through the [direct check](#checks-tests-and-conformance).

## Add a view

A view is an [Effect UI](https://github.com/Effect-TS/ui) component registered with `View.define` from [@mori/view](packages/@mori-view/README.md). It receives `View.Props`: the host's gateway id in `host`, the notebook's id in `notebook`, and the cell selected across panes in `selected`. It reads the notebook through the `Notebook.Live` query and changes the selection by emitting `View.Events.Selected`:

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

Add `staleCount` to the `views` list in [main.ts](apps/@mori-web/src/main.ts), and every pane's view picker offers it for notebooks on any host. The [web app README](apps/@mori-web/README.md) describes the built-in views.

## Workspaces

| Workspace                                  | Role                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| [@mori/protocol](packages/@mori-protocol/) | Host operation and stream schemas, mori's protocol features, the Effect client, and the OpenAPI document            |
| [@mori/core](packages/@mori-core/)         | The protocol engine every host shares. A host supplies a [Backend](packages/@mori-core/src/Backend.ts) per notebook |
| [@mori/sql](packages/@mori-sql/)           | Host for `.duckdb` and `.sqlite` files, with tables, views, and queries as cells                                    |
| [@mori/js](packages/@mori-js/)             | Host for JavaScript notebooks evaluated reactively in a worker thread                                               |
| [@mori/compose](packages/@mori-compose/)   | Host for composite notebooks whose cells run in DuckDB, JavaScript, and a marimo Python process the host owns       |
| [@mori/gateway](packages/@mori-gateway/)   | One browser origin for every host on the machine, holding host tokens on the server                                 |
| [@mori/clients](packages/@mori-clients/)   | Client sessions, freshness, the dependency graph, and the auditor agent                                             |
| [@mori/view](packages/@mori-view/)         | The custom view contract and the live notebook models views read                                                    |
| [@mori/design](packages/@mori-design/)     | Design tokens and styled primitives for views                                                                       |
| [@mori/web](apps/@mori-web/)               | The browser app: a launcher of hosts and side-by-side panes, each showing one notebook through a different view     |
| [@mori/cli](apps/@mori-cli/)               | The `mori` command                                                                                                  |
| [examples/hosts](examples/hosts/)          | The arithmetic host from [Write a custom host](#write-a-custom-host)                                                |

## Checks, tests, and conformance

```sh
bun run check   # format, lint, and types
bun run knip
bun run test
```

The tests that start marimo run when `MARIMO_CHECKOUT` names a marimo checkout and uv is on `PATH`.

[conformance.py](scripts/conformance.py) runs marimo's live conformance suite from `$MARIMO_CHECKOUT` against a disposable host:

```sh
python3 scripts/conformance.py sql       # 113 passed, 7 skipped
python3 scripts/conformance.py compose   # 113 passed, 7 skipped
python3 scripts/conformance.py js        # 120 passed
```

The skipped cases need `runtime.execute`, the optional scratch operation, which the SQL and composite hosts leave out. The JavaScript profile supplies JavaScript scratch programs for the queue and interrupt cases.

To check any running host, such as your own, pass its discovery record to the suite from the marimo checkout:

```sh
uv run --locked --project protocols/host/conformance pytest \
  -c protocols/host/conformance/pyproject.toml \
  protocols/host/conformance protocols/host/experimental \
  --record ~/.local/state/marimo/hosts-v1/<id>.json --slow
```

## License

Licensed under the [Apache License 2.0](LICENSE).
