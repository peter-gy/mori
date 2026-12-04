# @mori/agent

`@mori/agent` gives coding agents the notebooks of every host on this machine as one toolkit, served over MCP by `mori mcp` and from the shell by `mori agent`.

```sh
mori mcp                     # an MCP server on stdio, for a harness to launch
mori agent                   # the same instructions and tools, from a shell
mori agent notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
```

The toolkit finds hosts through the private discovery records that `mori serve`, `mori demo`, and `marimo edit` publish, or through `--url` and `--token-file`. Tokens stay inside the process. Every notebook stream the agent opens is an attachment of kind `agent`, so people looking at the same notebook see it beside them.

`catalog_read`, `notebook_read`, and `notebook_follow` read the catalog and notebook streams and fold them into compact JSON. `notebook_read` returns each cell's code, language, etag, freshness, source parameters, output, and error. `guide_read` returns the guides from `@mori/protocol/Guide`: the shared rules, one host's guides, or everything composed for one notebook. `notebook_read` leads with the guide sections the agent has not been given yet, which the `Reads` layer remembers along with etags.

Every other tool performs one protocol operation and is named after it, so `runtime.run` is `runtime_run`. Mutations send a fresh idempotency key that starts with the agent's attachment identity. `notebook_edit` fills each change's `base_etag` from the agent's last read and refuses to replace a cell it has not read, which is marimo's read-before-edit rule built on etags. It keeps a replaced cell's name and settings, places new cells with `after` or `before`, and rewrites one source parameter's literal with `set_parameter`. Tools that start runs wait for them on the notebook stream and return each execution's outcome, output, console, and error, and stop early when a run waits for input. `binding_commit` returns the committed binding and, as one `run` shaped like `runtime_run`'s, the results of every cell the new value reran, and `notebook_edit` returns the reruns a host started on its own the same way.

A failed tool returns the host's problem, a `next` step, and an `outcome`. An outcome of `unknown` means the request was sent but no answer came, so the host may have applied it.

To embed the toolkit in another program, provide `Handlers.layer` with `Hosts.layer` and a `Reads` layer, and call `Tools.toolkit`.
