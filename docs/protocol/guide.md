# The mori protocol

mori serves SQL, JavaScript, C++, Mojo, Lua, Malloy, HTTP, R, and composite notebooks over the [marimo host protocol](https://github.com/marimo-team/marimo/blob/0daeb3a54395f6cc4841ddf96460097daf1cbf15/protocols/host/guide.md), the contract between a program that owns reactive notebooks (the host) and the programs that work with them (clients). marimo's [guide](https://github.com/marimo-team/marimo/blob/0daeb3a54395f6cc4841ddf96460097daf1cbf15/protocols/host/guide.md) and [specification](https://github.com/marimo-team/marimo/blob/0daeb3a54395f6cc4841ddf96460097daf1cbf15/protocols/host/spec.md) define the core: records, streams, operations, etags, and the notebook model. This guide covers what mori adds on top and how each addition keeps the core's rules.

[Principles](../principles.md) defines the reactive document behind the notebook model and decides what becomes a record, a response, or no addition at all.

Everything mori adds is a **host API extension**, named `mori.<name>`. An extension declares the records it publishes and the operations it serves, mounts its routes under `/extensions/mori.<name>/`, and has a spec and conformance tests that run against every mori host that serves it. The contract lives in [@mori/protocol](../../packages/@mori-protocol/README.md).

An extension becomes a candidate for the host protocol itself when a host or a client outside mori needs to rely on the same behavior.

## Working with a mori host

A mori host follows the core's rules unchanged, and every mori addition is built so those rules keep holding.

- The host is the source of truth. It publishes immutable, complete records keyed by ID, and a client replaces its local copy of a record whole. A table a cell shows, or the full text behind a capped output, travels inside the `output` record that shows it, so a client never pairs two records to draw one output.
- A stream starts with a snapshot, then `ready`, then changes. A client resumes with its last cursor in `Last-Event-ID`. On `reset`, it discards its cursor and records and reads the fresh snapshot that follows. Until that snapshot is complete, a session goes on showing the state it had and marks it as catching up, and no client acts on it. `@mori/clients`' `NotebookSession` does this for the web app, links, and agents, and an agent forgets the etags it read of a notebook when its own session or a cursor follow in `notebook_read` sees `reset`.
- The notebook and project records list the operations this client may request. A mori client offers an action only when its operation is listed, the agent's MCP server lists an operation's tool only while a connected host advertises the operation, and the web app registers a notebook's tools over WebMCP by the same rule.
- Edits carry etags. A stale etag answers `412` with the current record, whether the edit targets a cell, the order, or the app config. Every mori client plans its edits with `@mori/clients`' `Edit.plan`: the records it holds, the etags it observed, and changes that name cells by id become one request with a precondition on each change. On `412` the client keeps its change, shows the record the host returned, and plans again only when a person or agent chooses to.

- A retry with the same `Idempotency-Key` answers what the first request answered, and the work is done once. An etag names content, so once another client has taken a change back, the request that makes it again is the first one to the byte. A mori host MUST add `Mori-Replay: superseded` to the answer of a retry once what the request changed or made no longer stands, and MUST leave the header out otherwise. An edit, a save, a configuration, a move, a rename and a value committed to a binding stand while the host still holds them as the request left them, a creation, a join and an import while their notebook is listed, a start or restart while its runtime runs, and a stop until another runtime starts. Of a notebook that left, nothing stands but its deletion. A client that sent the request to ask for the change anew sends it once more with a fresh key.
- A file that another program changed is moved or deleted only once someone decided about the change. The host answers `409 conflict` and publishes the document with `saved_etag` null, and the next `notebook.save` asks whether to reload the file or to write over it.
- A host that stops ends its streams and MUST answer `503` to a request it did not serve, so a client keeps the outcome open instead of reading a refusal into it.

```text
event: notebook
data: {"notebook":{"id":"nb-1","operations":["notebook.edit","runtime.run","mori.relation.query","mori.value.read", ...]}}
```

## The notebook model in mori

mori keeps marimo's notebook model: a notebook holds a document of cells, at most one runtime, attachments, and runs of executions with their outputs, consoles, inputs, and variables. A notebook keeps its identity, document, and retained results across a runtime restart. mori adds a few objects beside these, each owned by an object the core already has.

```text
notebook
|-- document
|   |-- cells
|   |-- app_config["mori.canvas"], app_config["mori.guide"]   kept with the document
|   |-- analysis                                              marimo's, one per document revision
|   `-- mori.syntax                                           one per document revision
|-- runtime
|   `-- mori.binding                                          one per live value, while the runtime is ready
|-- runs
|   |-- mori.segment                                          one per engine step of a composite run
|   `-- executions
|       `-- output                                            its media can describe a table or a preview
|-- mori.links                                                one per composite notebook
|-- mori.composite                                            on the catalog stream, one per composite notebook
`-- mori.guide                                                on the catalog stream, one per guide a host declares
```

`analysis` is marimo's record of its experimental protocol, which every mori host publishes: the names each cell defines and reads, the cells it depends on, and its diagnostics. A client needs it to tell which cells a change reaches and what to run. [Spec](https://github.com/marimo-team/marimo/blob/0daeb3a54395f6cc4841ddf96460097daf1cbf15/protocols/host/experimental/analysis/spec.md)

### Freshness and residency

The core defines when a result is **current**: its code fingerprint equals its cell's, every variable it read still holds the recorded revision, every name it recorded as unbound is still unbound, and the executions that bound those values are current. A name bound only by a result from an earlier runtime stays unbound for a reader, as the runtime recorded it, until an execution in the reader's runtime or one that completes after the reader binds it again, which is how marimo's editor reads it too. Otherwise it is **outdated**, and the reason is the first of `replaced`, `updated`, and `edited` that applies to the execution, or else the reason of an outdated binder of a value it read. `Freshness.compute` in [@mori/clients](../../packages/@mori-clients/README.md) implements exactly this, so a dependency-free result whose fingerprint matches stays current after its runtime stops.

Whether the live runtime holds a result's values is a separate question, which the core calls **live**: a result is live when its execution ran in the notebook's runtime and that runtime has not ended. `Freshness.residency` answers it per cell as `live`, `ended`, or `restored`, the last for a notebook a host opened with kept results and no runtime. A cell needs a run when it never ran, is outdated, or is not live, so a restart still reruns everything, and a cold notebook reads as `current, restored`.

A cell that was kept from running needs a run as soon as nothing stands in its way. `Stale.read` works that out from what the host publishes. A skipped cell needs one once every cell above it can succeed. A cell that failed without starting, as when another one defined the same name, needs one once the analysis finds no error in it. A mori host therefore completes a cell that its own diagnostic keeps from running with `started_at` null. A disabled cell and the cells below it keep their results, since every run skips them. Run stale in the web app, `notebook_run` without cells, the auditor, and links all use this rule, and one such run leaves nothing stale.

```text
after a restart:   growth   ○ current, ended
                   revenue  ○ current, ended
after an edit:     growth   ✎ outdated (edited)
                   revenue  ✎ outdated (edited): growth comes from cell growth, which is outdated
```

## The extensions

Each extension's schemas are in [`src/extensions`](../../packages/@mori-protocol/src/extensions), and its spec, examples, and conformance tests in [`extensions/<name>`](../../packages/@mori-protocol/extensions). `scripts/conformance.py` runs the tests after marimo's suite, so a host that lists an operation is held to its spec.

An operation's id starts with its extension's name. Its route mounts under `/extensions/<extension>/notebooks/:notebook_id`, or under `/extensions/<extension>/projects/:project_id` when it works on a whole project.

| Extension                     | Objects and their lifetime                                                                                                                            | Operations                                                            | What it is for                                                                            |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [`mori.value`][values]        | none, a read addresses a variable revision the stream published                                                                                       | `mori.value.read`                                                     | Links and agents read a value without parsing an output's HTML.                           |
| [`mori.relation`][rel]        | a table descriptor inside the `output` that shows it, as long as that output                                                                          | `mori.relation.query`, `mori.relation.export`                         | Clients page, filter, and profile a large result, and export it as rows or SQL.           |
| [`mori.output`][output]       | a preview inside a capped text `output`, as long as that output                                                                                       | `mori.output.read`                                                    | Clients read the whole of a long log or query result.                                     |
| [`mori.binding`][binding]     | `mori.binding`, one per live value while its runtime is ready                                                                                         | `mori.binding.commit`                                                 | A slider, an agent, or a test changes a running engine's value under a revision.          |
| [`mori.cell`][cells]          | none, code that fits changes the `document` and runs                                                                                                  | `mori.cell.try`                                                       | A client runs a cell while someone types it, and code that does not work changes nothing. |
| [`mori.result`][results]      | the parts of an `output` as data, as long as that output                                                                                              | `mori.result.solve`                                                   | A person drags a result, and the input that gives it follows.                             |
| [`mori.notebook`][config]     | none, it changes the `document`                                                                                                                       | `mori.notebook.configure`                                             | Clients change `app_config`, which the core publishes and offers no operation for.        |
| [`mori.guide`][guide]         | `mori.guide` on the catalog stream, as long as its host declares it                                                                                   | none, a notebook adds its own in `app_config`                         | Every agent client gives an agent the same rules for a host's notebooks.                  |
| [`mori.syntax`][syntax]       | `mori.syntax`, one per document revision, published inside that revision's change group                                                               | none                                                                  | Parameter controls and editors read a cell without guessing its engine or language.       |
| [`mori.composite`][composite] | `mori.composite` on the catalog stream and `mori.links`, one of each per composite notebook, `mori.segment` per engine step of a run, removed with it | none                                                                  | Clients show how a composite host splits a run across engines and samples linked values.  |
| [`mori.sql`][sql]             | none                                                                                                                                                  | `mori.sql.catalog`, `.catalog.query`, `.preview`, `.sources`, `.join` | The SQL editor, the catalog browser, and joins of a project's data notebooks.             |
| [`mori.files`][files]         | none                                                                                                                                                  | `mori.files.formats`, `mori.files.import`                             | The web app imports a file dropped onto a SQL project.                                    |
| [`mori.http`][http]           | an HTTP exchange inside the `output` that shows it, as long as that output                                                                            | none                                                                  | Clients show the request behind an output and when its response expires.                  |

### Reading a value

A cell bound `price` at revision `{e12, 0}`. A client reads it by that revision.

```http
GET /extensions/mori.value/notebooks/n1/value?name=price&execution_id=e12&update=0
Accept: application/json
```

```http
HTTP/1.1 200 OK
Content-Type: application/json
Mori-Capture: sample
Mori-Digest: 4523540f1504cd17100c4835e85b7eefd49911580f8efff0599a8f283be6b9e3

17
```

A newer revision answers `412` with the variable as it now is, and a table can be read as an [Apache Arrow IPC stream](https://arrow.apache.org/docs/format/Columnar.html#ipc-streaming-format), the columnar format DuckDB and pandas exchange tables in. [Spec](../../packages/@mori-protocol/extensions/values/spec.md)

### Querying a displayed table

A table output's media is a [marimo mimebundle](../../packages/@mori-protocol/src/Bundle.ts), media type `application/vnd.marimo+mimebundle`, whose JSON maps media types to representations and keeps metadata under `__metadata__`. Beside the HTML any client draws, its metadata describes the table under `mori.relation`, which marimo's renderer leaves alone. [Stream example](../../packages/@mori-protocol/extensions/relations/fixtures/notebook-events.sse)

```json
{
  "text/html": "<table>…</table>",
  "__metadata__": {
    "mori.relation": {
      "revision": "r1",
      "columns": [{ "name": "region", "type": "VARCHAR" }],
      "rows": 2,
      "export": ["parquet"]
    }
  }
}
```

```http
POST /extensions/mori.relation/notebooks/n1/executions/ex-1/query
Content-Type: application/json

{"revision":"r1","query":{"kind":"page","offset":0,"limit":100}}
```

The table lives exactly as long as the output that shows it, because it is part of that record. A client replaces the output whole, so it never holds a table without its output, whatever order other records arrive in. `Relations.detach` and `Session.shown` split an output into what it shows and the table it describes. [Spec](../../packages/@mori-protocol/extensions/relations/spec.md)

### Reading a capped output

A mori host sends a text output larger than 16 KiB as its leading text and a preview in the same mimebundle's metadata, `mori.preview` with the full text's `revision` and size. `GET /extensions/mori.output/notebooks/n1/outputs/it-7/text?revision=full-3` returns the whole text. [Spec](../../packages/@mori-protocol/extensions/output/spec.md)

### Committing a binding

A Lua cell `local gravity = mori.live(240, { min = 40, max = 800, step = 10 })` declares a binding when its runtime becomes ready. A client commits a value against the runtime and revision it read.

```http
POST /extensions/mori.binding/notebooks/n1/bindings/gravity/commit
Idempotency-Key: adjust-gravity-1

{"runtime_id":"rt-1","revision":0,"value":300}
```

The host publishes the binding at revision 1 with the request key and reruns its readers through the ordinary runtime queue. The new revision of the variable and the run carry the key too, so a client waits for the run of its own commit and for no other. A gesture from a superseded revision or runtime answers `412` with the current binding. [Spec](../../packages/@mori-protocol/extensions/bindings/spec.md)

### Trying a cell

A cell whose `mori.syntax` says that it is `reversible` can run while someone types it.

```http
POST /extensions/mori.cell/notebooks/n1/cells/rate/try
Idempotency-Key: rate-17

{"base_etag":"c3","code":"double rate = 4;"}
```

Code that compiles, runs to its end, and leaves every other cell able to run becomes an ordinary edit and run, and the answer is `accepted`. Other code is `refused` with the first error, and nothing in the notebook changes. A later try of the cell stops this one. [Spec](../../packages/@mori-protocol/extensions/cells/spec.md)

### Finding the input for a result

An output that shows numbers or charts describes them as data under `mori.results` in its mimebundle, with the bindings that lead to them.

```http
POST /extensions/mori.result/notebooks/n1/solve

{"cell_id":"savings","etag":"c3","place":{"part":0},"target":1000000,"input":"monthly"}
```

The host runs the cells between the binding and the result with other values, where nobody sees it, and answers `{"kind":"found","value":995.505,…}`. Nothing changes until a client commits that value. [Spec](../../packages/@mori-protocol/extensions/results/spec.md)

### Configuring the app config

```http
POST /extensions/mori.notebook/notebooks/n1/app-config
Idempotency-Key: arrange-1

{"base_etag":"ac-7f31","set":{"mori.guide":"Read the orders table before you write SQL."},"remove":["app_title"]}
```

`set` replaces top-level keys and `remove` takes keys out. The app config has its own etag, so a configure never conflicts with a cell edit. A host checks the keys in namespaces it owns. [Spec](../../packages/@mori-protocol/extensions/config/spec.md)

### Client configuration in the app config

`mori.canvas` is a document configuration schema private to mori's clients, kept in `app_config["mori.canvas"]` and written with `mori.notebook.configure`. It travels in the `document` record that `mori.notebook.configure` writes, and the [canvas spec][canvas] defines its shape for mori's web canvas and the agent's renders. A host that does not offer `mori.notebook.configure`, such as `marimo edit`, keeps none, and mori's clients keep the canvas of a notebook file beside it in `layouts/<notebook>.canvas.json`.

### Cell syntax and document groups

A host's parser describes each document revision in one `mori.syntax` record: the engine that runs each cell, its language, the literals a client may rewrite in place, the span of SQL it evaluates, and whether it is manual. A manual cell, such as an HTTP POST, changes something outside the notebook, so the host runs it only when a run names it, and mori's clients leave it and the cells that wait for it out of the stale cells they run. The core's freshness is unchanged: a manual cell whose inputs changed reads outdated until someone runs it. The core publishes a live document change as one group that ends with `document`. A mori host publishes the revision's syntax inside that group, and `NotebookSession` exposes a group's cells and its syntax together at the `document`, so a parameter control stays on screen through an edit whatever order the group's records arrive in. [Spec](../../packages/@mori-protocol/extensions/syntax/spec.md)

```text
event: mori.syntax      (document_etag d8, cell growth at etag c9)
event: cell             (growth at etag c9)
event: document         (etag d8)          <- the session exposes both here
```

### HTTP exchanges

An output an HTTP cell made describes the request and response behind it under `mori.http` in its mimebundle metadata, beside any table it shows. `cache.expires_at` is when the response stops being fresh by its `Cache-Control` and `Expires` headers. That is a different question from the core's freshness, which follows the notebook's code and inputs only: a client shows an expired response as "may have changed" and leaves its status current, so Run stale never sends a request that nothing in the notebook changed. Rerunning the cell fetches it again. [Spec](../../packages/@mori-protocol/extensions/http/spec.md)

```json
{
  "text/plain": "304 Not Modified",
  "__metadata__": {
    "mori.http": {
      "method": "GET",
      "status": 304,
      "cache": {
        "etag": "\"catalog-1\"",
        "expires_at": "2026-12-06T09:14:32.381Z",
        "revalidated": true
      }
    }
  }
}
```

## Building on the contract

The contract is Effect [`HttpApi`](https://effect.website/docs/v4/api/effect/http-api/HttpApi), the same way marimo declares `Host.Api`. [`Contract.ts`](../../packages/@mori-protocol/src/Contract.ts) composes marimo's experimental features with mori's extensions.

- `Api` is what every mori host serves through `@mori/core`, which type-checks its handlers with `HttpApiBuilder`. A host package serves an extension's routes beside it with `Feature.make`, such as `@mori/sql` with `SqlApi` and `FilesApi`.
- `ClientApi` adds every extension group, including stock marimo extensions (`marimo.breakpoints` and `marimo.configuration`), and admits unknown SSE event names alongside validated known records. `@mori/protocol/Client` builds an Effect client from it with `HttpApiClient`, decodes unrecognized `application/problem+json` types into `UnknownProblem`, and `allowlist` in `@mori/protocol/Proxy` derives the gateway's forwarded request headers and response media types directly from `OpenApi.fromApi(ClientApi)`.
- `bun run --cwd packages/@mori-protocol openapi` prints the OpenAPI document, which the conformance suites validate records and replies against. With `--mori` it prints the part mori adds: the extension routes, the stream records, and every schema they are made of.
- [`openapi.json`](../../packages/@mori-protocol/openapi.json) records that part. A test fails when the contract and the record differ, and names the command that records a deliberate change.
- `eventNames` lists the events an object definition declares, from its `put`, `patch`, `post`, and `delete`, and `kindOf` reads the object's kind back from an event name.
- Each tool variant of the agent toolkit declares the operations it needs, and the toolkit fails to load when an operation of `ClientApi` has no variant. [@mori/agent](../../packages/@mori-agent/README.md)

### Adding an extension

1. Ask [where the behavior belongs](../principles.md#where-new-behavior-belongs). When it needs an extension, start from the notebook objects the addition touches, their lifetimes, and the operations a client requests. Data that belongs to a core object travels inside that object's record, such as metadata in an output's mimebundle. A record of its own names its owner and is removed with it.
2. Declare it with [`defineHostExtension`](../../packages/@mori-protocol/src/defineHostExtension.ts) in `src/extensions/<name>.ts`, and list it in `Contract.ts`. marimo's helper of the same name takes the `marimo.` namespace and one notebook record, so mori has its own on top of marimo's `defineFeature`.
3. Give every schema an `identifier` and a description, and every property a description with `annotateKey`. Brand an opaque token by what it identifies.
4. Write `extensions/<name>/spec.md` with MUST for a requirement, SHOULD for a recommendation, and MAY for an option. Put a conformance test beside it for each MUST on a host, and a TypeScript test for each one only a client can break.
5. Record the contract with the command the failing test names.

## Glossary

[README Terms](../../README.md#terms) defines the words the web app, the CLI, and these docs share, such as document, stale, and transfer. This list covers the protocol's own records.

- A **host API extension** is something mori adds to the host protocol, named `mori.<name>`, with its routes under `/extensions/mori.<name>/` and its own spec and conformance tests.
- A **mimebundle** is media of type `application/vnd.marimo+mimebundle` whose data maps media types to representations of one value, with metadata under `__metadata__` or, in marimo's tuple shape, in a second element. A client draws the representation it knows best.
- A **table descriptor** is the `mori.relation` metadata in a table output's mimebundle: the table's revision, columns, row count, and export formats.
- A **preview** is the `mori.preview` metadata in a capped text output's mimebundle, which names the full text's revision and size.
- A result is **current** by the core's freshness rules and **outdated** otherwise, for the reason `replaced`, `updated`, or `edited`.
- A result's **residency** says whether the live runtime holds its values: `live`, `ended`, or `restored`. A cell **needs a run** when it never ran, its run was cancelled, its result is outdated or not live, or what kept it from running is gone. By the protocol a cancelled execution stays current while its code and inputs do, since current compares only those. Clients call it `cancelled`, as they call a current failure `failed`.
- A **binding** is a value a running engine exposes for a client to commit, at a runtime and a revision.
- A **guide** is guidance for agents a host declares on its catalog stream, layered per notebook by `Guide.compose`.
- A **document change group** is the core's unit of a live edit: the changed cells and their syntax, ending with the `document` they belong to.

[values]: ../../packages/@mori-protocol/extensions/values/spec.md
[rel]: ../../packages/@mori-protocol/extensions/relations/spec.md
[output]: ../../packages/@mori-protocol/extensions/output/spec.md
[binding]: ../../packages/@mori-protocol/extensions/bindings/spec.md
[cells]: ../../packages/@mori-protocol/extensions/cells/spec.md
[results]: ../../packages/@mori-protocol/extensions/results/spec.md
[guide]: ../../packages/@mori-protocol/extensions/guide/spec.md
[config]: ../../packages/@mori-protocol/extensions/config/spec.md
[syntax]: ../../packages/@mori-protocol/extensions/syntax/spec.md
[composite]: ../../packages/@mori-protocol/extensions/composite/spec.md
[sql]: ../../packages/@mori-protocol/extensions/sql/spec.md
[files]: ../../packages/@mori-protocol/extensions/files/spec.md
[http]: ../../packages/@mori-protocol/extensions/http/spec.md
[canvas]: ../../packages/@mori-protocol/config/canvas/spec.md
