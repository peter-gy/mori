# @mori/agent

`@mori/agent` gives coding agents the notebooks of every host on this machine as one toolkit, served over MCP by `mori mcp` and from the shell by `mori agent`.

```sh
mori mcp                     # an MCP server on stdio, for a harness to launch
mori agent                   # the same instructions and tools, from a shell
mori agent notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
```

The toolkit finds hosts through the private discovery records that `mori serve`, `mori demo`, and `marimo edit` publish, or through `--url` and `--token-file`. Tokens stay inside the process. Every notebook stream the agent opens is an attachment of kind `agent`, so people looking at the same notebook see it beside them.

`catalog_read`, `notebook_read`, and `notebook_follow` read the catalog and notebook streams and fold them into compact JSON. By default `notebook_read` returns an overview of every cell: its language, freshness, source parameters, the names it defines and reads, and one line about its output, such as a table's shape or an error. With `cells` or `full`, it returns each cell's code, etag, settings, output, console, and error, as many cells as fit in about 12,000 characters, and names the rest in `more` for the next read. `sql_catalog` lists relations by name the same way and reads the ones in `relations` in full. `guide_read` returns the guides from `@mori/protocol/Guide`: the shared rules, one host's guides, or everything composed for one notebook. `notebook_read` leads with the guide sections the agent has not been given yet, which the `Reads` layer remembers along with etags.

Every other tool performs one protocol operation and is named after it, so `runtime.run` is `runtime_run`. Mutations send a fresh idempotency key that starts with the agent's attachment identity. `notebook_edit` fills each change's `base_etag` from the agent's reads and refuses to replace or delete a cell whose code it has not read, which is marimo's read-before-edit rule built on etags. The overview counts as a read of the cells whose source parameters it lists, so `set_parameter` works after it. It keeps a replaced cell's name and settings, places new cells with `after` or `before`, and rewrites one source parameter's literal with `set_parameter`. Every tool that takes a cell accepts its id, its name, or a variable it defines, so `plan` finds the cell whose code defines `plan`. A reference that matches no cell fails with the closest cell name or variable and the cell that defines it. Tools that start runs wait for them on the notebook stream and return each execution's outcome, output, console, and error, and stop early when a run waits for input. `binding_commit` returns the committed binding and, as one `run` shaped like `runtime_run`'s, the results of every cell the new value reran, and `notebook_edit` returns the reruns a host started on its own the same way.

`notebook_render` draws a cell's output, a frame, or the canvas as the web shows it, through the render endpoint of an API-only gateway the agent starts on its first render, so its pictures take the same path as the web's. Over MCP the result is a text block of metadata followed by an image block, or by an embedded resource for `svg` and `html`. From the shell, `mori agent` writes the bytes into mori's render cache and prints the file's `path` in their place. A render needs the built web app only for outputs a browser lays out. [@mori/render](../@mori-render/README.md) describes what a render shows and how.

A failed tool returns the host's problem, a `next` step, and an `outcome`. An outcome of `unknown` means the request was sent but no answer came, so the host may have applied it.

To embed the toolkit in another program, provide `Handlers.layer` with `Hosts.layer` and a `Reads` layer, and call `Tools.toolkit`.
