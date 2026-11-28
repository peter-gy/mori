# @mori/cli

The `mori` command runs hosts, opens them in the browser, and works with the notebooks of any host on this machine.

Run these commands at the repository root.

```sh
bun setup
bun run --cwd apps/@mori-web build
bun apps/@mori-cli/src/main.ts demo --port 0 --print-launch-link
```

Open the launch link to browse the SQL, JavaScript, and composite examples. The build writes `apps/@mori-web/dist/index.html` and its assets. `mori demo` serves those files and writes example notebooks under `./mori-examples`. Pass a directory to choose where the notebooks go. Each launch preserves populated example directories and executes seed cells in the existing source notebooks. Startup lists any missing source and the linked examples that need it. Set `MARIMO_CHECKOUT` or pass `--marimo <checkout>` to serve marimo's Python host and give the composite host a Python engine. [Setup requirements](../../README.md#getting-started)

## Commands

| Command                        | What it does                                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mori demo [dir]`              | Example hosts in the web app. Takes the `web` flags and `--marimo <checkout>`                                                                                                 |
| `mori web`                     | The web app for every host that published a discovery record: `--port` (2780), `--key-file <path>`, `--print-launch-link`, `--public-origin`, `--no-discovery`, `--web <dir>` |
| `mori serve sql <path>`        | A `.duckdb` or `.sqlite` file, or a directory of them, as a host. `--read-write`, `--cell-format <mo-sql\|raw>`                                                               |
| `mori serve js <dir>`          | A directory of JavaScript notebooks as a host                                                                                                                                 |
| `mori serve compose <dir>`     | A directory of composite notebooks, whose `%%sql`, `%%python`, and `%%js` cells form one graph, as a host. `--on-cell-change <autorun\|lazy>`, `--python <marimo checkout>`   |
| `mori examples [dir]`          | Writes the example databases and notebooks without serving them                                                                                                               |
| `mori hosts`                   | Lists running hosts and their notebooks                                                                                                                                       |
| `mori inspect [notebook]`      | Prints the computation graph, freshness, and variables                                                                                                                        |
| `mori watch [notebook]`        | Streams attachments, edits, runs, and custom events                                                                                                                           |
| `mori query <notebook> <code>` | Writes a query cell, runs it, and prints the result                                                                                                                           |
| `mori audit [notebook]`        | Runs the auditor agent and prints its report                                                                                                                                  |

`mori web` and `mori demo` serve the build in `apps/@mori-web/dist`, or the directory `--web` names, and stop with a hint when it has no `index.html`. `mori query` writes SQL through `mo.sql` on SQL and Python hosts, sends the text as typed to JavaScript hosts, and exits with status 1 when the query cell does not succeed. With `--no-start`, it stops before writing the cell when the notebook has no running runtime.

On a composite notebook, served by `mori serve compose` or holding cells with engine markers, `mori query` writes SQL under a `%%sql` marker and any other text as Python. Start the text with a marker line to pick the engine yourself:

```sh
mori query <notebook> $'%%js\ntier.toUpperCase()'
```

`mori serve` takes `--port` and `--cors-origin`. It publishes a discovery record named `mori-<engine>`, such as `mori-compose`. Pass `--no-discovery` to suppress that record. On `mori web` and `mori demo`, the flag disables the gateway’s scan for local hosts. The demo’s managed hosts still publish their records and appear in the launcher. Client commands read credentials from those records. For a direct connection, pass `--url` and `--token-file <path>`. A bare origin means the API at `/api/marimo/v1`.

`mori serve` accepts `--token-file <path>` to use a chosen bearer token. `mori web` and `mori demo` accept `--key-file <path>` to use a chosen launch key. Store one nonempty line in a regular file owned by your user. Use mode `0600` to keep it private. The server generates a credential when you omit the flag. Startup prints addresses. Pass `--print-token` on `serve` or `--print-launch-link` on `web` and `demo` when you need the credential in the terminal.

## Serving the web app on another origin

Configure a reverse proxy to point at the gateway's loopback address and pass the proxy's browser-facing origin with `--public-origin`. With `--print-launch-link`, the gateway prints a launch link for each origin. Anyone who opens one can edit and run code on every listed host with your user's privileges. Share it only with people you would give a shell on this machine. Register hosts from the loopback page. [What a launch link grants](../../packages/@mori-gateway/README.md#what-a-launch-link-grants)

## Embedding

`serveHost` in [Serve.ts](src/Serve.ts) serves any layer that provides `Host.Service`, and `engines` in [main.ts](src/main.ts) names the engines `mori serve` can run. [Web.ts](src/Web.ts) runs the web app with managed hosts.

`mori serve compose ./notebooks --grant mori-js:pricing.js` permits value reads from `pricing.js` on the local JavaScript host. Use the exact project-relative path shown in the host catalog. Repeat `--grant` for each additional notebook on `mori-sql`, `mori-js`, or another `mori-compose` host. A grant on a `marimo` host, such as `--grant marimo:queueing.py`, permits `runtime.execute` instead: the composite samples that stock marimo notebook by running scratch code there, which its clients see in the notebook's runs. Each host name must resolve to one live discovery record, and each path must identify one notebook that permits the operation its grant uses. Composite notebooks served by one host link each other without a grant.

`mori demo` starts the ecommerce and pricing source notebooks and grants the composite access to those two paths. Open `revenue.mori` to run the forecast: DuckDB splits the linked customers by a threshold, a Python cell turns the high segment into a plan, and JavaScript cells project it. The Python cell needs the marimo checkout. Running a changed `growth` cell in `pricing.js` updates the linked assumption and schedules the forecast cells that use it. With the marimo checkout, the demo also runs `queueing.py` on marimo's host and grants the composite `runtime.execute` on it, so `outlook.mori` can read the forecast from `revenue.mori` and the queue's `summary` once `revenue.mori` has run.
