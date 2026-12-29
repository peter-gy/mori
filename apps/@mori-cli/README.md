# @mori/cli

The `mori` command runs hosts, opens them in the browser, and works with the documents of any host on this machine.

Start with the [local demo](../../README.md#getting-started), then follow the [data workspace walkthrough](../@mori-web/README.md#query-the-demo-data). In this guide, `mori` means `pixi run mori` at the repository root, which runs the CLI with the Bun, Hurl, and R that the repository's pixi.lock pins.

`mori demo [dir]` builds its example data under the given directory, which defaults to `./mori-examples`. It preserves populated example directories and runs the source cells needed by the linked examples. Use a fresh directory for a new demo. Set `MARIMO_CHECKOUT` or pass `--marimo <checkout>` to add the Python host and the composite host's Python engine.

## Commands

| Command                        | What it does                                                                                                                                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mori mcp`                     | An MCP server on stdio or Streamable HTTP (`--http`, `--port`, `--mcp-token-file`, `--print-token`) that exposes every host's documents as tools, resources, prompts, and a skill. `--host <id>` (repeatable), `--name <name>`, `--url`, `--token-file`                       |
| `mori agent [tool] [json]`     | The same tools from a shell, JSON in and JSON out. `mori agent help <tool>` and `mori agent skill <dir>`. Takes the `mcp` flags                                                                                                                                               |
| `mori demo [dir]`              | Example hosts in the web app. Takes the `web` flags, the HTTP flags of `mori serve hurl`, and `--marimo <checkout>`                                                                                                                                                           |
| `mori web`                     | The web app for every host that published a discovery record: `--port` (2780), `--key-file <path>`, `--print-launch-link`, `--public-origin`, `--sign-in <path>`, `--no-discovery`, `--web <dir>`                                                                             |
| `mori serve sql <path>`        | A SQL database, tabular file, or directory of sources as a host. `--read-write`, `--cell-format <mo-sql\|raw>`, `--scratch-engine <duckdb\|sqlite>`, `--data-engine <duckdb\|sqlite>`, `--allow-import`                                                                       |
| `mori serve js <dir>`          | A directory of JavaScript documents as a host                                                                                                                                                                                                                                 |
| `mori serve cpp <dir>`         | A directory of C++ documents, compiled as you edit, with sliders and charts, as a host                                                                                                                                                                                        |
| `mori serve mojo <dir>`        | A directory of Mojo documents, compiled as you edit, with live bindings and tables, as a host. Needs `mojo` and `cc` on `PATH`                                                                                                                                                |
| `mori serve lua <dir>`         | A directory of Lua documents, with live bindings and drawings, as a host                                                                                                                                                                                                      |
| `mori serve malloy <dir>`      | A directory of Malloy documents (`.malloynb`) and models (`.malloy`), queried on DuckDB, as a host                                                                                                                                                                            |
| `mori serve hurl <dir>`        | A directory of Hurl files as HTTP documents, whose captures feed later requests, as a host. `--variable <name=value>`, `--secret <ENV_NAME>`, `--allow <url-prefix>`, `--host-files`, `--timeout <seconds>`                                                                   |
| `mori serve r <dir>`           | A directory of R documents, with live bindings, tables, and `ggplot2` charts, as a host                                                                                                                                                                                       |
| `mori serve compose <dir>`     | A directory of composite documents, whose `%%sql`, `%%python`, `%%js`, `%%cpp`, `%%mojo`, `%%lua`, `%%malloy`, `%%hurl`, and `%%r` cells form one graph, as a host. `--on-cell-change <autorun\|lazy>`, `--python <marimo checkout>`, and the HTTP flags of `mori serve hurl` |
| `mori examples [dir]`          | Writes the example databases and documents without serving them                                                                                                                                                                                                               |
| `mori hosts`                   | Lists running hosts and their documents                                                                                                                                                                                                                                       |
| `mori inspect [document]`      | Prints the computation graph, freshness, and variables                                                                                                                                                                                                                        |
| `mori watch [document]`        | Streams attachments, edits, runs, and custom events                                                                                                                                                                                                                           |
| `mori query <document> <code>` | Runs code in a document and prints the result                                                                                                                                                                                                                                 |
| `mori audit [document]`        | Runs the auditor agent and prints its report                                                                                                                                                                                                                                  |

Every command accepts `--help` (`-h`), `--version` (`-v`), `--log-level`, and `--completions <bash|zsh|fish|powershell|sh|pwsh>` from Effect's CLI runtime.

## Connect an agent

`mori mcp` serves the agent toolkit over MCP on stdio for a harness to launch (or over Streamable HTTP with `--http --port 2788`), and `mori agent` runs the same tools from a shell. Both find hosts through local discovery, or connect to one host with `--url` and `--token-file`. `--host <id>` limits them to the hosts you name, and `--name` sets the name people see on the agent's attachment, which defaults to `MORI_AGENT_NAME` or `agent`. Give `mori agent` one name that no other agent uses for a whole session, because it keeps what the agent read under that name and refuses to replace anything it did not read.

With `--http`, a client sends the server's token as `Authorization: Bearer <token>`. `mori mcp` keeps the token in `mori/mcp-token` under `$XDG_STATE_HOME`, or `~/.local/state`, creates it on the first start, and reuses it after a restart, because an MCP client's configuration holds it. Delete the file and restart the server to replace the token. `--mcp-token-file <path>` reads it from a private file of your own instead, and `--print-token` prints it at startup.

```sh
mori agent --name rates-k3xq catalog '{"host": "mori-sql"}'
```

prints the SQL host's projects and documents, each with its runtime and who is attached, and the guides the host declares. `notebook_read` lists the jobs a notebook goes `without`. `mori agent notebook_render` writes what a person sees of a cell, a frame, or the canvas to a PNG in `~/.cache/mori/renders` and prints its path, drawing in a headless Chromium it installs on first use when the output needs a browser. [Connecting an agent](../../README.md#connect-an-agent) shows how to register `mori mcp` with a harness.

## Open data

Run `mori serve sql <path>` with an existing database, tabular file, or project directory. In another terminal run `mori web --port 0 --print-launch-link` and open the link. Select the data document to query its tables and views. Database files open read-only by default. The host writes document edits beside the data file in a `.mori.json` sidecar. Pass `--read-write` when SQL should change the underlying database. [Data source formats](../../packages/@mori-sql/README.md#data-sources)

A `.duckdb` or `.sqlite` file uses its own engine and SQL dialect. Tabular files such as CSV and Parquet open as a table named `data`. For tabular files, `--data-engine` defaults to the scratch engine. The scratch engine defaults to DuckDB. Set `--scratch-engine sqlite` to give new documents independent in-memory SQLite databases. For a [rooted project](../@mori-web/README.md#manage-documents), the document is saved at the path you choose.

### Enable browser imports

Pass `--allow-import` when serving an existing project directory where the host may store uploaded files. A regular local project can open files already on disk with the default settings.

```sh
pixi run mori serve sql ./datasets --allow-import
```

With `mori web` running, choose **Import data** on the SQL host. Choose a local file or enter a file URL the browser can read. URL servers must allow cross-origin reads from the web app. Imports accept up to 16 MiB and store the original in `datasets/.mori-imports`. Use a new filename for each file. A URL import opens a file as local data. To connect to a running host, use its host-protocol URL and token in **Add host** on the gateway's loopback page. [Browser imports](../@mori-web/README.md#manage-documents)

### Join project data

Choose **Join data** on the SQL host in the workbench. Pick two data documents from the same project, then choose **Open join document**. The selected sources must use the same engine. The workbench opens a scratch document beside its Database pane, where you can browse tables, columns, and qualified names. Run the `joined` cell, then edit its join condition for your data.

For example, put `orders.csv` and `inventory.csv` in `./datasets` with an `id` column in each. Run `mori serve sql ./datasets` and select orders before inventory. The joined DuckDB document can run this query.

```sql
SELECT *
FROM "source_1"."main"."data"
JOIN "source_2"."main"."data" USING ("id")
LIMIT 100;
```

Set `--data-engine sqlite` for SQLite tabular snapshots and use `"source_1"."data"` and `"source_2"."data"`. Native database sources use their original engine. [Attachment and snapshot lifetimes](../../packages/@mori-sql/README.md#join-data)

### Run a query

With the demo running, use `mori hosts` to find the workspace ID on the `research_graph.sqlite` row for the demo SQL host. Set `document_id` to that ID. The query runs as a scratch execution, which leaves the document unchanged, and prints 24 rows.

```sh
pixi run mori query "$document_id" \
  'SELECT name, papers, mean_citations FROM venue_impact ORDER BY name'
```

`mori query` uses scratch execution when the host offers `runtime.execute`. Otherwise it writes a cell named `mori_query`. Pass `--cell <id>` to write to a specific cell. With `--no-start`, the command stops before writing or running anything if the document has no running runtime.

On stock marimo and hosts that declare Python syntax, the CLI wraps SQL in a call to `marimo.sql`. The cell imports marimo under a private name. A host that provides neither syntax nor a marimo configuration record receives the text as typed.

When another client changes the query cell while `mori query` writes it, the host refuses the edit. The command prints the cell as the host now has it and exits with status 1. Run the query again to replace that version.

`mori inspect` lists each live runtime input with its control type, accepted value and revision. `mori watch` prints committed input changes and reports when the runtime releases an input.

On a composite document, identified by its composite catalog record, `mori query` keeps the query in `mori_query`, with SQL under a `%%sql` marker and any other text as Python. Start the text with a marker line to pick the engine yourself:

```sh
mori query <document> $'%%js\nfee * 12'
```

### Audit a document

`mori audit <document>` prints the report and runs stale cells when the runtime is ready. Use `--no-run` to inspect existing results. Add `--patch` to create or replace the `mori_audit` summary in a marimo, Python, SQL or composite document. If someone changes that cell during the audit, their edit stays in place and the report still prints. If they only change the order, the audit tries the insertion again. A document that permits `notebook.emit` also gets the report as a `mori.audit.completed` event, which every attached client receives.

### Connect to a host

`mori web` and `mori demo` serve the build in `apps/@mori-web/dist`. Pass `--web <dir>` to serve a different build.

`mori serve` takes `--port` and `--cors-origin`. It publishes a discovery record named `mori-<engine>`, such as `mori-compose`. Pass `--no-discovery` to suppress that record. On `mori web` and `mori demo`, the flag disables the gateway’s scan for local hosts. The demo’s managed hosts still publish their records and appear in the launcher. Client commands read credentials from those records. For a direct connection, pass `--url` and `--token-file <path>`. A bare origin means the API at `/api/marimo/v1`.

`mori serve` accepts `--token-file <path>` to use a chosen bearer token. `mori web` and `mori demo` accept `--key-file <path>` to use a chosen launch key. Store one nonempty line in a regular file owned by your user. Use mode `0600` to keep it private. The server generates a credential when you omit the flag. Startup prints addresses. Pass `--print-token` on `serve` or `--print-launch-link` on `web` and `demo` when you need the credential in the terminal.

## Logs and traces

Every command writes warnings and errors to standard error, one line of `key=value` pairs each. Standard output keeps what the command promises, such as the protocol of `mori mcp`. Set the least severe level with `--log-level` or `MORI_LOG_LEVEL`, which takes `all`, `trace`, `debug`, `info`, `warn`, `error`, `fatal`, or `none` and defaults to `warn`. The flag wins over the variable.

A line names its event in `message` and says whom the work was for in `notebook_id`, `runtime_id`, `run_id`, and `request_id`, the `Idempotency-Key` of the request behind it. A failure adds its `cause` with the stack. These events explain a stalled run, a failed request, and a file that stays after its document was deleted:

| Event                           | What happened                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `mori.backend.call_slow`        | An engine has not returned from `operation` after ten seconds. It is logged once for each call                |
| `mori.backend.call_failed`      | An engine's `operation` failed, as an error when it threw or died                                             |
| `mori.run.died`                 | The work of a run threw, which ended the run `failed`                                                         |
| `mori.http.failed`              | The host API answered 500 or broke off a response                                                             |
| `mori.gateway.failed`           | The gateway answered 500                                                                                      |
| `mori.gateway.host_unreachable` | The gateway could not reach the host a request named                                                          |
| `mori.stream.reader_behind`     | An event stream closed because its client read too slowly. The client resumes from its last event             |
| `mori.store.delete_refused`     | A document's file could not be deleted. The host tries again for about a quarter of an hour                   |
| `mori.store.delete_abandoned`   | The host stopped trying, and the file stays                                                                   |
| `mori.python.retired`           | A composite host ended its Python process, for the `reason` given. The next run that needs one starts it anew |

Set `OTEL_EXPORTER_OTLP_ENDPOINT` to send spans and logs to an OpenTelemetry collector over OTLP/HTTP as the service `mori`. Without it, nothing is exported. The other standard variables apply too, such as `OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_SERVICE_NAME`.

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 mori serve compose ./notebooks
```

A trace begins with a request and holds the calls made for it: `runtime.run` for the mutation, `Backend.runCells` for the engine, and in a composite document `Child.run` for each engine's part and `Source.wait` for a link that waits for its source. Spans carry IDs and never a token, a cell's code, or a value. A span is exported when it ends, so a call that is still out shows only as `mori.backend.call_slow`.

## Serving the web app on another origin

Configure a reverse proxy to point at the gateway's loopback address and pass the proxy's browser-facing origin with `--public-origin`. With `--print-launch-link`, the gateway prints a launch link for each origin. Anyone who opens one can edit and run code on every listed host with your user's privileges. Share it only with people you would give a shell on this machine. Register hosts from the loopback page. [What a launch link grants](../../packages/@mori-gateway/README.md#what-a-launch-link-grants)

A proxy that knows its visitors can sign them in. Serve an entry on the public origin that answers the people you trust with a redirect to the launch link, and name its path with `--sign-in /open`. A browser without a session then goes to `/open?to=<address>`, where `to` is the path and query it asked for, and the entry redirects it to that address with the launch key as `#key=<key>`. The entry has to check that `to` starts with a single `/`, so nobody can send the key to another site. A tab goes there by itself once per session. When the session of an open document ends, the page keeps its unsent work and shows **Sign in**.

## Embedding

`serveHost` in [Serve.ts](src/Serve.ts) serves any layer that provides `Host.Service`. [main.ts](src/main.ts) declares every command with its flags and loads nothing else, so `mori --help` and an agent's calls start fast. Each command imports the module that does its work, such as [Serving.ts](src/Serving.ts) for `mori serve` and [Agents.ts](src/Agents.ts) for `mori agent`. [Web.ts](src/Web.ts) runs the web app with managed hosts.

`mori serve compose ./notebooks --grant mori-js:pricing.js` permits value reads from `pricing.js` on the local JavaScript host. Use the exact project-relative path shown in the host catalog. Repeat `--grant` for each additional document. Custom hosts can participate by advertising `mori.value.read` on the document. The CLI uses the discovery name with a leading `mori-` stripped as the link qualifier, so `--grant mori-lua:physics.lua` admits `%%link lua:../lua/physics.lua` when those paths resolve to the same document. A grant on a `marimo` host, such as `--grant marimo:queueing.py`, permits `runtime.execute` instead: the composite samples that marimo document by running scratch code there, which its clients see in the document's runs. Each host name must resolve to one live discovery record, and each path must identify one document that permits the operation its grant uses. Composite documents served by one host link each other without a grant.

`mori demo` runs the linked cells of `city_bikes.duckdb`, `ecommerce_analytics.duckdb`, `research_graph.sqlite`, `pricing.js`, `automata.lua`, `shop.malloynb`, and `models/catalog.malloy`, runs the tour in `protocol.hurl`, which creates, runs, and deletes a document on the JavaScript host, and grants the composite access to those paths, so `marimo.mori` can link the `sentence` the tour read back. It also runs the `hourly` query of `coffee.mori`, which `marimo.mori` links on the composite host itself. `coffee.mori` links the `regulars` query of `shop.malloynb` on the Malloy host and summarizes it in a `%%malloy` cell. `rides.mori` reads the bike trips and runs without Python. `trials.mori` simulates a blood pressure trial in R, reports it for each clinic in DuckDB, and animates it in Lua, and `fuel_economy.R` and `ab_experiment.R` run on the R host. `members.mori` forecasts a membership from the shop's customers and the assumptions in `pricing.js`, and its Python cell needs the marimo checkout. Changing `churn` in `pricing.js` updates the linked value and reruns the forecast cells that use it. With the marimo checkout, the demo also runs `queueing.py` and `carbon_budget.py` on marimo's host and grants the composite `runtime.execute` on both, so `checkout.mori` can read the queue's `summary`, and its link runs `members.mori` for the `plan` when that document has not run yet, and `conference.mori` reads the remaining carbon `budgets`. A source that is missing or fails does not stop the demo, which names it, the reason, and the documents that go without it.

The Hurl documents and `%%hurl` cells read each demo host's API as `<engine>_api`, such as `{{js_api}}`, with its token as the secret `{{js_token}}`, and GitHub's REST API as `{{github}}` with the `Authorization` value `{{github_auth}}`. Startup never calls GitHub. When the demo's environment has `GITHUB_TOKEN`, `{{github_auth}}` is a secret that sends it as a bearer token, which raises GitHub's limit from 60 requests an hour for each address to 5,000. Otherwise it is empty, which GitHub reads as anonymous. Any [fine-grained personal access token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-fine-grained-personal-access-token) reads public repositories, so create one with public repository access and no permissions. `--variable` and `--secret` replace a name the demo binds, as `--variable github=http://127.0.0.1:8080` points the GitHub documents at another server.
