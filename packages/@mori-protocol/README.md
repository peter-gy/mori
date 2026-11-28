# @mori/protocol

`@mori/protocol` defines the HTTP operations and stream events shared by mori hosts and clients.

```sh
bun run --cwd packages/@mori-protocol openapi
```

The command prints an OpenAPI document with routes under `/api/marimo/v1`.
The catalog and notebook streams carry `mori.composite` records for composite
notebooks. Each record names its document revision, engines, and linked sources.
