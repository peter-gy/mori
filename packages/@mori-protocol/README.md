# @mori/protocol

`@mori/protocol` defines the HTTP operations and stream events shared by mori hosts and clients.

```sh
bun run --cwd packages/@mori-protocol openapi
```

The command prints an OpenAPI document with routes under `/api/marimo/v1`. The
contract has two parts, which the [mori protocol guide](../../docs/protocol/guide.md)
explains. Protocol features, in `src/features`, are candidate shared contracts with a
spec and conformance tests each under `features/`. Host API extensions, in
`src/extensions` and specified under `extensions/`, serve mori's own clients and mount
their routes under `/extensions/<name>/`.

Every mori host serves `Api`. The `mori.sql` and `mori.files` extensions are `SqlApi`
and `FilesApi`, which the host that offers them mounts beside it. `ClientApi` combines
`Api`, `SqlApi`, `FilesApi`, and stock marimo extensions such as `marimo.breakpoints`
and `marimo.configuration`. The Effect client from `@mori/protocol/Client` reaches every
operation through `ClientApi`'s groups: `Host`, `Notebook`, and one group per extension
route scope, such as `client["mori.sql"].catalog` or
`client["marimo.breakpoints"].replaceBreakpoints`.

Unrecognized `application/problem+json` types decode into `UnknownProblem` (via
`decodeUnknownProblem`), keeping `type`, `title`, `status`, `detail`, and custom
`extensions` intact when a host returns a newer problem type than this client compiled
against. `UnknownStreamEvent` preserves unrecognized SSE event names and JSON payloads
for forward compatibility, and `proxyAllowlist` derives the protocol's forwarded request
headers and response media types directly from `OpenApi.fromApi(ClientApi)`.

The catalog and notebook streams carry a `mori.composite` record for each composite
notebook, which names its document revision and engines. Notebook streams also carry
`mori.links`, the notebook's link cells with their samples and each sample's
provenance, and `mori.segment` records, one per step of a composite run's plan, which
name the step's engine, its executions, and the values it read from other engines. A
segment is routed with its run, and the host sends `mori.segment.removed` when it
releases the run. The [composite extension spec](extensions/composite/spec.md)
defines each object's identity, lifetime, and reset behavior.

Use `make(apiUrl, token)` from `@mori/protocol/Client` with Effect's HTTP
transport. Pass the API URL published in the discovery record, including
`/api/marimo/v1`. The notebook group includes `readValue`, which the [values spec](extensions/values/spec.md) defines. Its query names
the variable, the execution that bound it, and that execution's update
number. A successful response carries `application/json` or
`application/vnd.apache.arrow.stream` and a SHA-256 digest in `Mori-Digest`.
A 412 response carries the current binding or null. A 406 response lists the
encodings available for the requested value.

When a mori host caps a plain-text output at 16 KiB, the output's media becomes a
marimo mimebundle with the leading text as `text/plain` and `mori.preview` metadata
that names the full text's revision and size in UTF-8 bytes. Read the exact retained text with
`GET /extensions/mori.output/notebooks/<notebook_id>/outputs/<output_id>/text?revision=<revision>` under the
API base path. The response is a JSON string. A replaced or expired output returns
`404`. The [output spec](extensions/output/spec.md) defines the preview and the read.

A table output describes its table inside the same record: its mimebundle carries
`mori.relation` metadata with the table's `revision`, `columns`, `rows`, and `export`
formats beside the HTML or text any client draws. A host that retained
only the leading rows of a larger result adds `truncated: true`, and `rows` counts the
retained rows. `Relations.detach` splits an output's media into what it shows and the
table it describes. A replacement table for the same execution keeps the output ID and
publishes its revision, and the table ends with the output that shows it. The
[relations spec](extensions/relations/spec.md) defines the descriptor's lifetime, the
query and export semantics, and each reply.

When the notebook permits `mori.relation.query`, send
`POST /extensions/mori.relation/notebooks/<notebook_id>/executions/<execution_id>/query` with the
streamed `revision` and a `query`. With the Effect client created by
`make(apiUrl, token)`, read the first 100 rows of a `relation` that
`Session.shown(output).relation` from `@mori/clients` addresses with

```ts
const page =
  yield *
  client.Notebook.queryRelation({
    params: { notebookId, executionId: relation.execution_id },
    payload: {
      revision: relation.revision,
      query: { kind: "page", offset: 0, limit: 100 },
    },
  });
```

When the notebook permits `mori.relation.export`, send
`POST /extensions/mori.relation/notebooks/<notebook_id>/executions/<execution_id>/export` with
`revision`, `format: "parquet"`, and `selection`. The selection accepts the page
query's `columns`, `sort`, `search`, and `filters`. The response streams a
completed `application/vnd.apache.parquet` file with its `Content-Length`. A
changed revision returns 412, and a missing retained table returns 404.

```ts
const response =
  yield *
  client.Notebook.exportRelation({
    params: { notebookId, executionId: relation.execution_id },
    payload: {
      revision: relation.revision,
      format: "parquet",
      selection: { columns: [0], sort: [{ column: 0, direction: "asc" }] },
    },
  });
```

When a SQL notebook permits `mori.sql.selection`, send
`POST /extensions/mori.sql/notebooks/<notebook_id>/executions/<execution_id>/selection` with the
same `revision` and `selection`. The response is `{ kind: "sql", sql, code }` for
a live query that can run in the notebook, where `code` is the source of a new cell
that runs it, or `{ kind: "snapshot", reason }` when
the execution's retained rows are the reproducible source. Use the export
operation to save those rows. Generating SQL leaves the notebook unchanged. The
[SQL spec](extensions/sql/spec.md) defines the catalog, catalog queries, draft
previews, Selection SQL, and joins.

A page carries the filtered total and rows of strings and nulls. It holds at most
`limit` rows and at most 4 MiB of row data (`Relations.pageBytes`), counting each
row as the UTF-8 length of its JSON array. The host ends the page before the row
that would pass the budget and returns at least one row while `offset` is below
`total`. Request the following rows at `offset + rows.length`. Pass
`encoding: "json"` in the page query to request typed values. A host that supports
the encoding echoes `encoding: "json"` on the page. Parse each non-null cell
string as one JSON value. Use the relation descriptor and the projection
ordinals to recover the ordered column schema. The
[JSON file format](../../apps/@mori-web/README.md#json-file-format) defines the
value encodings.

The `profile` query returns statistics for a column by zero-based ordinal. A request
with invalid ordinals returns `400`, an execution with no retained table returns
`404`, and a stale revision returns `412` with the current revision.

A backend may expose writable values in a running notebook. Clients discover their
controls and current revisions on its event stream, preview edits locally, and submit
a value when the user commits. The [runtime binding contract](extensions/bindings/spec.md)
defines the commit request, concurrent edits, retries, and snapshot recovery.

Notebook streams also carry `mori.syntax`, which says how to read and edit each
cell: its language, the literals a client may rewrite in place, and the span of SQL
it evaluates. A host's own parser produces it with each document revision. The
[cell syntax spec](extensions/syntax/spec.md) defines the record, the rewrite rules,
and the marimo convention clients follow when a host publishes none.

A notebook's `document` carries state clients share beside its cells in `app_config`, such as the notebook's guidance for agents under `mori.guide` and mori's canvas under `mori.canvas`, defined by `@mori/protocol/Canvas`. When the notebook permits `mori.notebook.configure`, send `POST /extensions/mori.notebook/notebooks/<notebook_id>/app-config` with the `app_config_etag` you read and the keys to replace, such as `{"base_etag": "ac-1", "set": {"mori.canvas": {...}}}`. A stale etag answers `412` with the document as it now is, and every client receives the new document on its stream. The [config spec](extensions/config/spec.md) defines the request and the [canvas spec](config/canvas/spec.md) the canvas.

The catalog stream carries a `mori.guide` record for each guide a host declares: one for the host, one for each engine it runs, and one for each project whose root holds an `AGENTS.md`. `Guide.compose` from `@mori/protocol/Guide` layers the ones that apply to one notebook and adds the notebook's own `mori.guide`. A client puts its own instructions before them, as mori's agent toolkit does with how its tools work.

A project that offers `mori.files.import` also answers
`GET /extensions/mori.files/projects/<project_id>/formats` with the extensions it
imports, a name for each, and `max_bytes`, the largest file it accepts. The
[file import spec](extensions/files/spec.md) defines the upload, its retries, and each
reply.
