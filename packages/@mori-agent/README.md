# @mori/agent

`@mori/agent` gives coding agents the notebooks of every host on this machine as one toolkit, served over MCP by `mori mcp`, from the shell by `mori agent`, and to an agent in the browser over WebMCP by the web app.

```sh
mori mcp                     # an MCP server on stdio, for a harness to launch
mori agent                   # the same instructions and tools, from a shell
mori agent notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
```

The toolkit finds hosts through the private discovery records that `mori serve`, `mori demo`, and `marimo edit` publish, or through `--url` and `--token-file`. Tokens stay inside the process. Every notebook stream the agent opens is an attachment of kind `agent`, so people looking at the same notebook see it beside them.

`catalog_read`, `notebook_read`, and `notebook_follow` read the catalog and notebook streams and fold them into compact JSON. By default `notebook_read` returns an overview of every cell: its language, freshness, source parameters, the names it defines and reads, and one line about its output, such as a table's shape or an error. With `cells` or `full`, it returns each cell's code, etag, settings, output, console, and error, as many cells as fit in about 12,000 characters, and names the rest in `more` for the next read. `sql_catalog` lists relations by name the same way and reads the ones in `relations` in full. `guide_read` returns the guides from `@mori/protocol/Guide`: the shared rules, one host's guides, or everything composed for one notebook. `notebook_read` leads with the guide sections the agent has not been given yet, which the `Reads` layer remembers along with etags.

Every other tool performs one protocol operation, and the toolkit takes its tools from the contract: `HttpApi.reflect` lists every operation of `ClientApi`, the core protocol with mori's features and extensions, and each tool takes its name from the operation id, so `runtime.run` is `runtime_run` and `mori.sql.selection` is `sql_selection`, its description from the operation's summary, and its target parameters from the operation's route. The module fails to load when an operation has no tool. `mori mcp` lists an operation's tool only while a connected host advertises the operation, looks for hosts every two seconds, and sends `notifications/tools/list_changed` when the advertised operations change, so a harness offers the tools it can use now. Mutations send a fresh idempotency key that starts with the agent's attachment identity. `notebook_edit` fills each change's `base_etag` from the agent's reads and refuses to replace or delete a cell whose code it has not read, which is marimo's read-before-edit rule built on etags. The overview counts as a read of the cells whose source parameters it lists, so `set_parameter` works after it. It keeps a replaced cell's name and settings, places new cells with `after` or `before`, and rewrites one source parameter's literal in the cell `set_parameter` names. Its changes name cells by id, so a change never reaches a different cell than the one the agent read. Tools that read or run cells also accept a cell's name or a variable it defines, so `plan` finds the cell whose code defines `plan`, and a reference that matches no cell fails with the closest cell name or variable and the cell that defines it. Tools that start runs wait for them on the notebook stream and return each execution's outcome, output, console, and error, and stop early when a run waits for input. `binding_commit` returns the committed binding and, as one `run` shaped like `runtime_run`'s, the results of every cell the new value reran, and `notebook_edit` returns the reruns a host started on its own the same way.

`notebook_render` draws a cell's output, a frame, or the canvas as the web shows it, through the render endpoint of an API-only gateway the agent starts on its first render, so its pictures take the same path as the web's. Over MCP the result is a text block of metadata followed by an image block, or by an embedded resource for `svg` and `html`. From the shell, `mori agent` writes the bytes into mori's render cache and prints the file's `path` in their place. A render needs the built web app only for outputs a browser lays out. [@mori/render](../@mori-render/README.md) describes what a render shows and how.

A failed tool returns the host's problem, a `next` step, and an `outcome`. An outcome of `unknown` means the request was sent but no answer came, so the host may have applied it.

`Handlers.layer` reaches hosts, files, layout files, and renders through services, so one implementation runs everywhere. `Local.layer` provides them on this machine through discovery and the disk, and `Browser.layer` in a page that a gateway serves, where every request carries the tab's session and a file the agent writes arrives as a download.

```ts
import { Layer } from "effect";
import * as Handlers from "@mori/agent/Handlers";
import * as Local from "@mori/agent/Local";
import * as Reads from "@mori/agent/Reads";

const tools = Handlers.layer.pipe(
  Layer.provideMerge(Reads.memory),
  Layer.provideMerge(Local.layer({ name: "my-agent" })),
);
```

`WebMcp.register` registers a toolkit on the page's model context, `document.modelContext` or Chrome 149's `navigator.modelContext`, for as long as its scope stays open, and does nothing in a browser without [WebMCP](https://webmachinelearning.github.io/webmcp/). `bound` fills in target fields such as `host` and `notebook` on every call and leaves them out of the input schemas, which otherwise match what `mori mcp` lists, apart from `notebook_save`'s `decisions`, which only the person answers. `offered` is a stream of the operations the target advertises. Each set registers the tools of newly advertised operations and unregisters those of dropped ones, by the rule `mori mcp` uses, and leaves the other registrations and their calls running. A call answers with the JSON value MCP returns, failures included, and its abort signal interrupts the handler. Every tool hints `untrustedContentHint`, since every result carries text that notebook authors or hosts wrote. The other hints come from the tool's annotations: `Tool.Readonly`, and `Tool.Destructive` or `Tools.Consequential` on `notebook_delete`, `notebook_save`, `runtime_run`, and `runtime_execute`, which wait for the person through `ask` before they delete a notebook, finish a save that needs decisions, run cells the page finds manual, such as an HTTP POST, or does not know, or run scratch code that may change something outside the notebook. `notebook_edit` with `run` never runs a manual cell it changed, so a named `runtime_run` is the one way an agent runs one. `Calls` publishes each call with the cells it named or ran, for the page to show. `guide_read`'s description carries the connect text from `Instructions.connect`, since WebMCP has no instructions of its own.
