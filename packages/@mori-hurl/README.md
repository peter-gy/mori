# @mori/hurl

Serve a directory of [Hurl](https://hurl.dev) files as reactive HTTP documents to any marimo host client. Hurl is a command line HTTP client that runs requests written in plain text and checks their responses, and each cell of a document is one or more of its entries. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md)

```ts
import { Redacted } from "effect";
import * as FileHost from "@mori/core/FileHost";
import * as Http from "@mori/core/Http";
import { make } from "@mori/hurl/host";

const token = process.env.GITHUB_TOKEN;
const hurl = make({
  variables: {
    github: "https://api.github.com",
    ...(token ? {} : { github_auth: "" }),
  },
  secrets: token ? { github_auth: Redacted.make(`Bearer ${token}`) } : {},
});

await FileHost.examples("requests", hurl.examples);
const app = Http.toWebHandler(hurl.host({ root: "requests" }), { token: "secret" });
```

Mount the handler with `Http.nodeListener` or `Bun.serve` and call `dispose()` when the server closes, or run `mori serve hurl requests`. The host runs the `hurl` and `hurlfmt` binaries on `PATH`, or in the directory `binaries` names, and `pixi run` puts the Hurl that the repository's [pixi.lock](../../pixi.lock) pins on `PATH`. `@mori/hurl` declares the engine, and `Hurl.make(settings)` declares it with the names, secrets, and allow list its cells read, which `@mori/hurl/host` runs as `make(settings)`. `FileHost.examples` writes three documents. `protocol.hurl` takes a document on a JavaScript host through its whole life over the [marimo host protocol](https://github.com/marimo-team/marimo/blob/main/protocols/host/spec.md), from the API in `{{js_api}}` with the token in the secret `{{js_token}}`. `github.hurl` reads marimo's repository, releases, and contributors from GitHub's REST API in `{{github}}`, sending `{{github_auth}}` as its `Authorization` header, and `failures.hurl` shows how requests fail against both. `mori demo` binds all four names to its own hosts and to GitHub.

## Notebook files

A document is a plain `.hurl` file, so stock `hurl` still runs it from top to bottom. Its cells start at `# @cell` comment lines, which may name the cell and carry its settings as JSON, and an optional `# @app` first line carries the document's app config.

```hurl
# @cell create
POST {{js_api}}/notebooks
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
{"project_id": "js", "path": "tour.js"}
HTTP 201
[Captures]
notebook: jsonpath "$.id"

# @cell start
PUT {{js_api}}/notebooks/{{notebook}}/runtime
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
{}
HTTP *
```

Every `.hurl` file under the root is a document, and a file without markers is one cell. A cell of comment lines alone renders its text as Markdown. Creating, renaming, moving, saving, and deleting documents behave as in [@mori/js](../@mori-js/README.md#notebook-files), with `#` in place of `//`.

## Cells and the graph

A cell defines the names its `[Captures]` capture and the names its `[Options]` sections set with `variable: name=value`, and reads the names its `{{name}}` templates use that it does not define. `hurlfmt --out json` parses each cell, so a cell that stock `hurl` rejects gets a `syntax-error` at the place `hurlfmt` reports and fails without running. The cells defining a name a cell reads are its parents, and two cells that define one name or read from each other get error diagnostics.

`variable: per_page=8` sets a source parameter, which clients rewrite in place like any other literal. Names the host provides through `variables` and `secrets`, such as `{{github}}`, need no cell.

A request whose method is GET, HEAD, OPTIONS, or TRACE, or a POST that sends a GraphQL query, only reads, so it reruns by the [rules every language shares](../../docs/principles.md#give-every-language-the-same-rules): running a cell runs the cells that read from it, and first runs any ancestor whose result is not current. Any other request, such as a POST, PUT, PATCH, or DELETE, or a GraphQL mutation, changes something on the server, so its cell is manual. It runs only when a run names it, never as a dependent or as an ancestor another cell needs. A dependent it keeps from running stays out of the run with its last result, and a requested cell that reads its captures completes `skipped` with the reason `manual` until it ran. mori tells such a cell by its lines. When `hurlfmt` finds a request there that the lines do not show, as after a header value that ends in three backticks, the cell gets a `hidden-request` error and sends nothing. The host reports manual cells to clients in `mori.syntax`, and Run stale, the auditor, and `notebook_run` without cells leave them out. [Manual cells](../@mori-protocol/extensions/syntax/spec.md#manual-cells)

## Running a cell

Each cell runs as one `hurl` process with the values its templates read, written to a private variables file. A string passes as text, a number, a boolean, or null with its type, and a list or an object as its JSON text. Every process of a runtime shares one cookie jar, so a session cookie a login sets reaches later requests until the runtime stops. Cancelling or interrupting a run ends the process.

A request may take 30 seconds unless the host's `timeout` or an entry's `max-time` option says otherwise, and a request that outlasts it fails the cell with a `TimeoutError`. A failed assert fails the cell with the assert's message at its line, and a status the `HTTP 200` line rejects does the same. The response still shows below the error.

A response may hold 32 MiB, and a larger one fails the cell. An output shows up to 4 MiB. Longer text and JSON are cut there with a line that says how much there was, and larger HTML and images show their size instead. A table past the [limits](../@mori-js/README.md#values-and-outputs) of a snapshot shows its first rows, with a line below that gives the reason. The console keeps the first 1 MiB of the commands a cell ran.

The cell's output is its last response. A JSON array of objects becomes a table that clients page, sort, filter, and profile through `mori.relation`, other JSON shows indented, and HTML, text, SVG, and images show as such. The output carries the exchange under `mori.http`: the method, URL, status, timings, size, and what the response's `ETag`, `Last-Modified`, `Cache-Control`, and `Expires` headers say about the server's copy. A client shows when that lifetime has passed, and running the cell again fetches the response again, with whatever conditional headers the cell writes. A `304 Not Modified` answer reads as revalidated. [HTTP exchanges](../@mori-protocol/extensions/http/spec.md)

Each capture binds its JSON value with its type, such as `string`, `number`, `object`, or `table` for a list of objects, and a short preview. Read it with `GET /api/marimo/v1/extensions/mori.value/notebooks/{id}/value`: a table as Arrow IPC and other values as JSON. The cell's console shows the `curl` command Hurl ran. `runtime.execute` runs scratch Hurl against the runtime's values and binds nothing.

## Secrets and trust

`secrets` name values a cell reads as `{{name}}` without ever seeing them. The host passes them to Hurl in a private file, and replaces every occurrence of a secret value with `***` in everything it keeps from a run: captured values, response bodies, headers, console lines, and error messages. A secret value that a server echoes or transforms into something else, such as its base64 form, is not recognized. `mori serve hurl --secret API_TOKEN` reads the secret from the host's environment variable of that name. To run `github.hurl` there, pass `--variable github=https://api.github.com` and either `--variable github_auth=` for anonymous requests or `--secret github_auth` with `github_auth="Bearer <token>"` in the environment.

A cell runs with the host user's network access. It may reach any `http` or `https` URL unless `allow` lists the URLs it may reach. A request then matches an entry's scheme, host, and port exactly, and its path equals the entry's or continues past a `/`, so `https://api.github.com/repos/marimo-team` allows `/repos/marimo-team/marimo` and refuses `/repos/marimo-team-fork`. A path that steps out through an encoded slash, such as `/repos/marimo-team/..%2fother`, is refused, since many servers decode it first. A URL with a user name or password, or one that reads a name its own cell sets through `[Options]` variables or an earlier entry's captures, is refused, and a cell may set only the `[Options]` that keep a request where its URL points, with no redirects, proxies, `connect-to`, `resolve`, `unix-socket`, or `insecure`.

Request body files resolve inside the document's directory, or inside `workspace` when a composite host passes its project root. mori reads every response from Hurl's report, so a cell never sets the `output` option. Hurl reads the files that `cacert`, `cert`, `key`, `netrc`, `netrc-file`, `netrc-optional`, and a `pinnedpubkey` file name from any path, so a cell sets them only on a host started with `hostFiles`, or `mori serve hurl --host-files`. Each process starts with a cleared environment that keeps the search path, the locale, and the proxy and certificate settings curl reads, so `HURL_*` variables and the user's Hurl configuration never reach a cell.

A composite host's `%%hurl` cells run on this host. The cell form `# rows = mori.load("<handle>")` binds a value another engine staged. The host reads a binding through `mori.value.read`, as JSON or, for a list of objects, as an Arrow table that DuckDB and Malloy query. [Composite documents](../@mori-compose/README.md)
