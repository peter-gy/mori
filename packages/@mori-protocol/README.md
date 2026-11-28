# @mori/protocol

`@mori/protocol` defines the HTTP operations and stream events shared by mori hosts and clients.

```sh
bun run --cwd packages/@mori-protocol openapi
```

The command prints an OpenAPI document with routes under `/api/marimo/v1`.
The catalog and notebook streams carry `mori.composite` records for composite
notebooks. Each record names its document revision, engines, and linked sources.

Use `make(apiUrl, token)` from `@mori/protocol/Client` with Effect's HTTP
transport. Pass the API URL published in the discovery record, including
`/api/marimo/v1`. The notebook group includes `readValue`. Its query names
the variable, the execution that bound it, and that execution's update
number. A successful response carries `application/json` or
`application/vnd.apache.arrow.stream` and a SHA-256 digest in `Mori-Digest`.
A 412 response carries the current binding or null. A 406 response lists the
encodings available for the requested value.
