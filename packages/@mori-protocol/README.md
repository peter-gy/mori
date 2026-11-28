# @mori/protocol

`@mori/protocol` defines the HTTP operations and stream events shared by mori hosts and clients.

```sh
bun run --cwd packages/@mori-protocol openapi
```

The command prints an OpenAPI document with routes under `/api/marimo/v1`.
The catalog and notebook streams carry a `mori.composite` record for each composite
notebook, which names its document revision and engines. Notebook streams also carry
`mori.links`, the notebook's link cells with their samples and each sample's
provenance, and `mori.segment` records, one per step of a composite run's plan, which
name the step's engine, its executions, and the values it read from other engines. A
segment is routed with its run, and the host sends `mori.segment.removed` when it
releases the run. The [composite feature spec](features/composite/spec.md) defines
each object's identity, lifetime, and reset behavior.

Use `make(apiUrl, token)` from `@mori/protocol/Client` with Effect's HTTP
transport. Pass the API URL published in the discovery record, including
`/api/marimo/v1`. The notebook group includes `readValue`. Its query names
the variable, the execution that bound it, and that execution's update
number. A successful response carries `application/json` or
`application/vnd.apache.arrow.stream` and a SHA-256 digest in `Mori-Digest`.
A 412 response carries the current binding or null. A 406 response lists the
encodings available for the requested value.

When a mori host caps a plain-text output at 16 KiB, the notebook stream sends an
`output` record followed by `mori.output.preview`. The preview identifies the output,
its revision, and the full size in UTF-8 bytes. Read the exact retained text with
`GET /notebooks/<notebook_id>/outputs/<output_id>/text?revision=<revision>` under the
API base path. The response is a JSON string. A replaced or expired output returns
`404`.
