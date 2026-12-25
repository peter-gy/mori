# @mori/agent

`@mori/agent` gives coding agents the notebooks of every host on this machine as one Effect toolkit, served over MCP (stdio and Streamable HTTP) by `mori mcp`, from the shell by `mori agent`, and in the browser over WebMCP by the web app.

```sh
mori mcp                     # MCP server on stdio for a harness to launch
mori mcp --http --port 2788  # Streamable HTTP MCP server at http://127.0.0.1:2788/mcp
mori agent                   # the same instructions and tools from a shell
mori agent --name rates-k3xq notebook_read '{"host": "mori-sql", "notebook": "ecommerce_analytics.duckdb"}'
```

Pass `mori agent` one `--name` that no other agent uses, or set `MORI_AGENT_NAME`, for a whole session. An edit replaces only what the agent read, and separate shell calls find those reads by name in `~/.local/state/mori/agent-reads`. A call without a name reads, creates, and runs as usual, and is refused an edit that replaces something. `mori mcp` keeps its reads for the life of the process.

The toolkit finds hosts through the private discovery records that `mori serve`, `mori demo`, and `marimo edit` publish, or through `--url` and `--token-file`. Tokens stay inside the process. `mori mcp --http` answers only requests that carry its own bearer token, which it keeps in `~/.local/state/mori/mcp-token` and names at startup. `Mcp.layerHttp` mounts the server without that check, so serve it behind `Http.guard` from `@mori/core/Http`. Every notebook stream the agent opens is an attachment of kind `agent`, so people looking at the same notebook see it beside them.

## Tools

A tool with several jobs takes one field tagged on `kind`, so a call does one thing and cannot mix two:

```sh
mori agent --name rates-k3xq notebook_edit '{"host": "mori-js", "notebook": "pricing.js", "edit": {
  "kind": "cells",
  "changes": [{"kind": "set_parameter", "cell": "growth", "name": "growth", "value": 0.07}],
  "run": true
}}'
```

| Tool                | Jobs                                                                                        | Hints                   |
| ------------------- | ------------------------------------------------------------------------------------------- | ----------------------- |
| `catalog`           | `show`: `hosts` or `guide`                                                                  | Read-only               |
| `notebook_read`     | `view`: `overview`, `cells`, `changes`, or `output`                                         | Read-only               |
| `data_query`        | `source`: `table`, `selection_sql`, `variable`, `schema`, `relation`, or `draft`            | Read-only               |
| `notebook_render`   | `show`: `cell`, `frame`, or `canvas`                                                        | Read-only               |
| `notebook_edit`     | `edit`: `cells`, `canvas`, `guide`, `app_config`, `breakpoints`, or `host_config`           | Open world              |
| `notebook_interact` | `action`: `binding`, `input`, `message`, or `event`                                         | Open world              |
| `notebook_run`      | Runs the cells it names, or every cell that needs a run except manual ones                  | Open world              |
| `notebook_execute`  | Runs scratch code without adding a cell                                                     | Open world              |
| `runtime_control`   | `action`: `start`, `stop`, `restart`, `interrupt`, or `cancel`                              |                         |
| `notebook_save`     | Writes the notebook to its file                                                             | Destructive, idempotent |
| `notebook_create`   | `from`: `blank`, `join`, or `file`                                                          |                         |
| `notebook_manage`   | `action`: `move`, `rename`, or `open`                                                       |                         |
| `data_export`       | Writes a table to a Parquet file, and refuses a path that exists unless `overwrite` is true | Destructive, idempotent |
| `notebook_delete`   | Deletes a notebook, by its id, as the agent last read it, and its file                      | Destructive, idempotent |

`mori agent help <tool>` prints a tool's input as JSON Schema. Input a tool does not take is refused with what it does take. A client lists a tool while a host permits one of its jobs, and a job the notebook does not permit is refused before anything is sent, with the operation it needs. `notebook_read` lists the jobs a notebook goes `without`. One call waits 48 seconds at most for its runtime, its run and the host's answers together, and answers with how to follow what still goes on. A render, an export and an import may take ten minutes more. It follows the runtime a person restarted meanwhile, and ends at once when the host no longer keeps its run.

`notebook_edit` replaces only what the agent read. An etag counts as read when a reply showed what it stands for, or when the agent's own edit made it from something it had read, so a change a person makes in between is never overwritten. The canvas and the breakpoints have no etag for each part, so a read keeps a digest of every frame, place, and list it showed, and an edit that would change one that differs is refused with what it holds now. A client that speaks MCP revision 2026-07-28 over HTTP has no session, so nothing records what it read. It names what it replaces by an etag `notebook_read` shows: `base_etag` on a cell change or a delete, and `base` on an edit of the guide, the canvas, the app config or the breakpoints. Every edit answers with `undo`, the edit that puts back what it replaced, as do a binding, a move, and a rename. An undo names what its call left there, in a cell's `base_etag` or a `base`, so it needs no read and is refused once someone changed it, even when the agent has read the change since. marimo takes breakpoints, a name, a path and a setting without a condition, so what a person sets while such an edit is on its way is replaced. The undo then holds what they set, and `next` says so. An edit whose answer was lost can be sent again. It succeeds when the notebook already holds it, with `undo: null` because it replaced nothing, and a new cell is added once when the agent chose its `id`. A marimo secret is the exception: the host masks it, so the reply names it in `lost`. With `run: true` it runs the changed cells and returns their results, and it reports only runs the edit caused.

`mori mcp` polls discovery every two seconds and sends `notifications/tools/list_changed` when the operations its hosts advertise change. Over HTTP it arrives on the event stream a client with a session opens with `GET`, which begins with a notice when the tools changed since the session began. Alongside the tools, `Mcp.registrations` publishes Markdown and JSON Schema resources (`mori://guide`, `mori://canvas/schema`, and `mori://hosts/{host}/notebooks/{notebook}/guide` with host and notebook completions), workflow prompts (`explore_notebook`, `audit_notebook`, `design_canvas`), and the SEP-2640 `mori-notebooks` skill.

Over MCP, `notebook_render` returns a text block of metadata followed by an image block for PNG or an embedded resource for SVG and HTML. From the shell, `mori agent` writes the bytes into mori's render cache and prints the file's `path` in their place. A render with `partial: true` lacks data that did not load, which its `notes` name, and rendering again reads it again.

A failed tool returns the host's problem, a `next` step, and an `outcome`. `refused` changed nothing. `partial` did the first step of a call, which `applied` describes, as when an edit landed and its run failed. `unknown` got no answer or a 5xx, so the host may have done it.

## Services and layers

`Handlers.layer` reaches hosts, files, layout files, and renders through services so one implementation runs on Node/Bun and in the browser. `Local.layer` provides them on this machine through discovery and the disk, and `Browser.layer` provides them inside a gateway-served page using the tab's session and browser downloads.

A host keeps its id while it runs. It is the name the host published, or that name and its port when another host ran under the name first, so an id never passes to a host that ran beside the one the agent means. A name that several hosts share is refused with their ids.

Hosts of one kind share a name, and one that starts after another stopped often takes its port and has a notebook at the same path. An agent's session, or its `--name`, therefore remembers the project directories of each host it met. A call to a host of another project is refused with nothing sent until `catalog` has shown the agent what runs now. A `mori agent` call without a name leaves nothing to compare with. Every reply to a change says `on` which host and path it acted, and `notebook_delete` takes only an id, which no two hosts share.

A look for hosts that fails keeps the hosts it found before and says why it failed: `catalog` returns the reason as `discovery_failure` beside the hosts that still answer. When a notebook's layout file does not read, `notebook_read` returns `canvas: null` with the reason in `canvas_failure`, and `notebook_edit` (`canvas`) refuses to change it. A host named with `--url` may run on another machine, so `mori agent` keeps no layout file for its notebooks.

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

`WebMcp.register` registers a toolkit on the page's WebMCP provider for as long as its scope stays open and does nothing in browsers without [WebMCP](https://webmachinelearning.github.io/webmcp/). It supports W3C `window.toolManager` (`ToolManagerTool` with `naturalLanguageProperties`, `title`, `inputSchema`, `outputSchema`, and `annotations`) as well as Chromium's `document.modelContext` and `navigator.modelContext`. `Provider.Current` finds that provider without loading the toolkit, so the web app loads its tools only in a browser that has an agent.

`bound` strips the required `host` and `notebook` from the tools and fills them on each call. `catalog` keeps its optional `host`, and a `guide` without a target is the one for the notebook the page shows. `notebook_save`'s `decisions` is withheld so only the person resolves file conflicts in the page. `offered` streams the target's advertised operations so tools register and unregister without interrupting running calls.

Every registered tool sets `untrustedContentHint: true`, and the destructive and open-world ones set `consequentialHint: true`. The page waits for the person through `ask` before it deletes a notebook, resolves a save conflict, runs a manual or unknown cell with `notebook_run`, or runs code with `notebook_execute` that may write outside the notebook. `Calls` publishes each completed call with its tool, action, and touched cells for live UI highlights.
