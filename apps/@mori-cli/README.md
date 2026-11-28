# @mori/cli

The `mori` command runs hosts, opens them in the browser, and works with the notebooks of any host on this machine.

```sh
bun apps/@mori-cli/src/main.ts demo                       # example SQL, JavaScript, and composite hosts in the browser
MARIMO_CHECKOUT=~/src/marimo bun apps/@mori-cli/src/main.ts demo   # plus marimo's Python host
```

`mori demo` writes example databases and notebooks under `./mori-examples` (or the directory you pass), serves the SQL, JavaScript, and composite hosts on free ports, starts `marimo edit` from a marimo checkout when one is given, and prints a launch link. Example directories that already hold files are served as they are.

## Commands

| Command                        | What it does                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `mori demo [dir]`              | Example hosts in the web app. Takes the `web` flags and `--marimo <checkout>`                                                              |
| `mori web`                     | The web app for every host that published a discovery record: `--port` (2780), `--key`, `--public-origin`, `--no-discovery`, `--web <dir>` |
| `mori serve sql <path>`        | A `.duckdb` or `.sqlite` file, or a directory of them, as a host. `--read-write`, `--cell-format <mo-sql\|raw>`                            |
| `mori serve js <dir>`          | A directory of JavaScript notebooks as a host                                                                                              |
| `mori serve compose <dir>`     | A directory of composite notebooks, whose `%%sql` and `%%js` cells form one graph, as a host. `--on-cell-change <autorun\|lazy>`           |
| `mori examples [dir]`          | Writes the example databases and notebooks without serving them                                                                            |
| `mori hosts`                   | Lists running hosts and their notebooks                                                                                                    |
| `mori inspect [notebook]`      | Prints the computation graph, freshness, and variables                                                                                     |
| `mori watch [notebook]`        | Streams attachments, edits, runs, and custom events                                                                                        |
| `mori query <notebook> <code>` | Writes a query cell, runs it, and prints the result                                                                                        |
| `mori audit [notebook]`        | Runs the auditor agent and prints its report                                                                                               |

`mori web` and `mori demo` serve the build in `apps/@mori-web/dist`, or the directory `--web` names, and stop with a hint when it has no `index.html`. `mori query` writes SQL through `mo.sql` on SQL and Python hosts, sends the text as typed to JavaScript hosts, and exits with status 1 when the query cell does not succeed. With `--no-start`, it stops before writing the cell when the notebook has no running runtime.

On a composite notebook, served by `mori serve compose` or holding cells with engine markers, `mori query` writes SQL under a `%%sql` marker and any other text as Python. Start the text with a marker line to pick the engine yourself:

```sh
mori query <notebook> $'%%js\ntier.toUpperCase()'
```

`mori serve` takes `--port`, `--token`, `--cors-origin` and `--no-discovery`, and publishes a discovery record named `mori-<engine>`, such as `mori-compose`. Client commands find hosts through those records, or take `--url` and `--token` for a host elsewhere. A bare origin means the API at `/api/marimo/v1`.

## Serving the web app on another origin

Pass the public origin of a reverse proxy, such as `tailscale serve`, so the gateway answers to it:

```sh
tailscale serve --bg --https=2780 http://127.0.0.1:2780
bun apps/@mori-cli/src/main.ts demo --public-origin https://<machine>.<tailnet>.ts.net:2780
```

The demo prints a launch link for each origin. Anyone who opens one can edit and run code on every host the gateway lists, with your user's privileges, so share it only with people you would give a shell on this machine. Pages on a public origin cannot add hosts. [What a launch link grants](../../packages/@mori-gateway/README.md#what-a-launch-link-grants)

## Embedding

`serveHost` in [Serve.ts](src/Serve.ts) serves any layer that provides `Host.Service`, and `engines` in [main.ts](src/main.ts) names the engines `mori serve` can run. [Web.ts](src/Web.ts) runs the web app with managed hosts.


`mori serve compose ./notebooks --grant mori-js` permits value reads on the path-backed notebooks listed by that JavaScript host when the command starts. Repeat `--grant` to include a SQL host. Each host name must resolve to one live discovery record.

`mori demo` starts the ecommerce and pricing source notebooks and grants the composite access to those two paths. Open `revenue.mori` to run the forecast. Running a changed `growth` cell in `pricing.js` updates the linked assumption and schedules the forecast cells that use it.
