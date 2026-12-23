# @mori/agent

`@mori/agent` gives coding agents the notebooks of every host on this machine as one compact twelve-tool Effect toolkit, served over MCP (stdio and Streamable HTTP) by `mori mcp`, from the shell by `mori agent`, and in the browser over WebMCP by the web app.

```sh
mori mcp                     # MCP server on stdio for a harness to launch
mori mcp --http --port 2788  # Streamable HTTP MCP server at http://127.0.0.1:2788/mcp
mori agent                   # the same instructions and tools from a shell
mori agent notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
```

The toolkit finds hosts through the private discovery records that `mori serve`, `mori demo`, and `marimo edit` publish, or through `--url` and `--token-file`. Tokens stay inside the process. `mori mcp --http` answers only requests that carry its own bearer token, which it keeps in `~/.local/state/mori/mcp-token` and names at startup. `Mcp.layerHttp` mounts the server without that check, so serve it behind `Http.guard` from `@mori/core/Http`. Every notebook stream the agent opens is an attachment of kind `agent`, so people looking at the same notebook see it beside them.

## Twelve orthogonal tools

`Tools.ts` reflects `ClientApi` with `HttpApi.reflect` and verifies at load time that every non-stream contract operation is mapped in `Tools.coverage`. Instead of exposing one tool per HTTP endpoint, operations are grouped by user intent and safety profile:

| Tool                | Purpose                                                                                                                                                                                                                                                       | Annotations                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `catalog`           | Lists running hosts, projects (with optional `include_sources` for SQL sources and import formats), notebooks, and permitted operations, or returns Markdown guidance with `guide: true`.                                                                     | Read-only, idempotent              |
| `notebook_read`     | Returns unread guidance, a compact cell-graph overview, runtime, bindings, links, canvas, and `cursor`. Pass `cells` or `full: true` for paginated code, etags, and full results, `cursor` to follow live updates, or `output` for full retained output text. | Read-only, idempotent              |
| `data_query`        | Queries data without mutating state: `table` (page, sort, filter, profile, or selection SQL), `variable` (JSON or paged Arrow rows), `catalog` (SQL schema overview/details or live catalog relation query), or `preview_sql` (read-only SQL draft).          | Read-only, idempotent              |
| `notebook_render`   | Draws what a person sees of a `cell`, `frame`, or `canvas: true` as PNG, SVG, or HTML via `@mori/render`.                                                                                                                                                     | Read-only, idempotent              |
| `notebook_edit`     | Applies atomic cell `changes` (with read-before-edit etags and optional `run: true`), auto-rebased `canvas` patches, notebook `guide` and `config`, and marimo `breakpoints` or `host_config`.                                                                | Mutable, non-destructive           |
| `notebook_interact` | Commits live `mori.live` `binding` values, answers pending `input` prompts, or sends collaborator `message` or custom `event` notifications.                                                                                                                  | Mutable, non-destructive           |
| `notebook_run`      | Runs stale/unrun non-manual cells, named `cells` (including manual or failed cells), or scratch `code` in the notebook's language. Auto-starts the runtime when needed.                                                                                       | Mutable, open-world, consequential |
| `runtime_control`   | Controls runtime lifecycle via `action`: `start`, `stop`, `restart`, `interrupt`, or `cancel` (`run_id`).                                                                                                                                                     | Mutable, non-destructive           |
| `notebook_save`     | Persists the in-memory document to storage, accepting `decisions` for conflict resolution.                                                                                                                                                                    | Mutable, idempotent, consequential |
| `notebook_create`   | Creates a blank/named notebook, joins two SQL sources (`join`), or imports a local file (`import_file`).                                                                                                                                                      | Mutable, non-destructive           |
| `notebook_manage`   | Performs `rename`, `open`, or `export` (Parquet table export) on an existing notebook.                                                                                                                                                                        | Mutable, non-destructive           |
| `notebook_delete`   | Permanently deletes a notebook once its runtime is stopped.                                                                                                                                                                                                   | Destructive, consequential         |

`mori mcp` uses Effect's `McpServer.visibility` to list operation-backed tools only while a connected host advertises at least one covered operation, polls discovery every two seconds, and sends `notifications/tools/list_changed` when advertised operations change. Alongside the tools, `Mcp.registrations` publishes Markdown and JSON Schema resources (`mori://guide`, `mori://canvas/schema`, and `mori://hosts/{host}/notebooks/{notebook}/guide` with host and notebook completions), workflow prompts (`explore_notebook`, `audit_notebook`, `design_canvas`), and the SEP-2640 `mori-notebooks` skill.

Over MCP, `notebook_render` returns a text block of metadata followed by an image block for PNG or an embedded resource for SVG and HTML. From the shell, `mori agent` writes the bytes into mori's render cache and prints the file's `path` in their place. A render with `partial: true` lacks data that did not load, which its `notes` name, and rendering again reads it again.

A failed tool returns the host's problem, a `next` step, and an `outcome`. An outcome of `unknown` means the request was sent and no answer arrived, so the host may have applied it.

## Services and layers

`Handlers.layer` reaches hosts, files, layout files, and renders through services so one implementation runs on Node/Bun and in the browser. `Local.layer` provides them on this machine through discovery and the disk, and `Browser.layer` provides them inside a gateway-served page using the tab's session and browser downloads.

A look for hosts that fails keeps the hosts it found before and says why it failed: `catalog` returns the reason as `discovery_failure`, null after a look that worked, beside the hosts that still answer. When a notebook's layout file does not read, `notebook_read` returns `canvas: null` with the reason in `canvas_failure`, and `notebook_edit` refuses to change the canvas. A host named with `--url` may run on another machine, so `mori agent` keeps no layout file for its notebooks.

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

## WebMCP in the browser

`WebMcp.register` registers a toolkit on the page's WebMCP provider for as long as its scope stays open and does nothing in browsers without [WebMCP](https://webmachinelearning.github.io/webmcp/). It supports W3C `window.toolManager` (`ToolManagerTool` with `naturalLanguageProperties`, `title`, `inputSchema`, `outputSchema`, and `annotations`) as well as Chromium's `document.modelContext` and `navigator.modelContext`.

`bound` strips required `host` and `notebook` fields from notebook-scoped tools and fills them on each call, while leaving optional discovery filters on `catalog` intact (and defaulting `catalog({ guide: true })` to the active notebook). `notebook_save`'s `decisions` parameter is withheld so only the person resolves file conflicts in the page. `offered` streams the target's advertised operations so tools register and unregister incrementally without interrupting running calls.

Every registered tool sets `untrustedContentHint: true`. `notebook_delete`, `notebook_save`, and `notebook_run` set `consequentialHint: true` and wait for the person through `ask` before deleting a notebook, resolving save conflicts, running manual or unknown cells, or evaluating side-effecting scratch code. `Calls` publishes each completed call with its tool, action, and touched cells for live UI highlights.
