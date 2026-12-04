# @mori/agent

`@mori/agent` gives coding agents the notebooks of every host on this machine as one toolkit, served over MCP by `mori mcp` and from the shell by `mori agent`.

```sh
mori mcp                     # an MCP server on stdio, for a harness to launch
mori agent                   # the same instructions and tools, from a shell
mori agent notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
```

The toolkit finds hosts through the private discovery records that `mori serve`, `mori demo`, and `marimo edit` publish, or through `--url` and `--token-file`. Tokens stay inside the process. Every notebook stream the agent opens is an attachment of kind `agent`, so people looking at the same notebook see it beside them.

`catalog_read`, `notebook_read`, and `notebook_follow` read the catalog and notebook streams and fold them into compact JSON. `notebook_read` returns each cell's code, language, etag, freshness, output, and error, and the guide composed for that notebook from `@mori/protocol/Guide`. It also records the etags the agent read in `Reads`, which later edits check against.

To embed the toolkit in another program, provide `Handlers.layer` with `Hosts.layer` and a `Reads` layer, and call `Tools.toolkit`.
