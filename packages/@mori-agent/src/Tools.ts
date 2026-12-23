/**
 * The agent toolkit: twelve compact, orthogonal tools covering the full host protocol,
 * reactive graph inspection, data querying, live interaction, visual rendering, and
 * spatial canvas editing.
 *
 * Every non-stream operation of `ClientApi` reflected via `HttpApi.reflect` is mapped
 * to its owning tool in {@link coverage}. The module fails to load if any contract
 * operation lacks a tool, preserving full protocol coverage without exposing a bloated
 * 1:1 endpoint list. Every tool declares explicit MCP and WebMCP annotations (`Title`,
 * `Readonly`, `Destructive`, `Idempotent`, `OpenWorld`, and {@link Consequential}).
 * The same {@link toolkit} serves `mori mcp` (stdio and Streamable HTTP), `mori agent`,
 * and WebMCP in the browser.
 *
 * @module
 */
import * as Edit from "@mori/clients/Edit";
import { ClientApi } from "@mori/protocol";
import * as Canvas from "@mori/protocol/Canvas";
import { ExportSelection, Query } from "@mori/protocol/Relations";
import * as RenderApi from "@mori/render/Api";
import { Context, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpApi, OpenApi } from "effect/http-api";
import * as Failure from "./Failure.ts";

/** Where a contract operation's route points: the host, one notebook, or one project. */
type Scope = "host" | "notebook" | "project";

/** An operation of the contract, as reflection finds it. */
export interface Operation {
  readonly id: string;
  readonly summary: string;
  readonly scope: Scope;
}

/** Every operation of the contract by id, except the event streams agents follow. */
export const contract: ReadonlyMap<string, Operation> = (() => {
  const found = new Map<string, Operation>();
  HttpApi.reflect(ClientApi, {
    onGroup: () => {},
    onEndpoint: ({ endpoint }) => {
      const id = Context.getOption(endpoint.annotations, OpenApi.Identifier);
      if (Option.isNone(id) || endpoint.path.endsWith("/events")) {
        return;
      }
      found.set(id.value, {
        id: id.value,
        summary: Option.getOrElse(
          Context.getOption(endpoint.annotations, OpenApi.Summary),
          () => id.value,
        ),
        scope: endpoint.path.includes(":notebook_id")
          ? "notebook"
          : endpoint.path.includes(":project_id")
            ? "project"
            : "host",
      });
    },
  });
  return found;
})();

/**
 * Whether a call can change something a person cannot take back from the notebook,
 * such as a file on disk that a save overwrites, deleting a notebook, or a manual
 * cell's HTTP POST.
 */
export const Consequential = Context.Reference<boolean>(
  "@mori/agent/Tools/Consequential",
  { defaultValue: () => false },
);

/** Explicit annotation hints declared for every tool. */
interface Hints {
  readonly title: string;
  readonly readonly: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  readonly openWorld?: boolean;
  readonly consequential?: boolean;
}

const defineTool = <const Name extends string, Fields extends Schema.Struct.Fields>(
  name: Name,
  description: string,
  fields: Fields,
  hints: Hints,
) =>
  Tool.make(name, {
    description,
    parameters: Schema.Struct(fields),
    success: Schema.Json,
    failure: Failure.Failure,
    failureMode: "return",
  })
    .annotate(Tool.Title, hints.title)
    .annotate(Tool.Readonly, hints.readonly)
    .annotate(Tool.Destructive, hints.destructive ?? false)
    .annotate(Tool.Idempotent, hints.idempotent ?? hints.readonly)
    .annotate(Tool.OpenWorld, hints.openWorld ?? false)
    .annotate(Consequential, hints.consequential ?? hints.destructive ?? false);

const host = Schema.String.annotate({ description: "A host id from catalog." });
const notebook = Schema.String.annotate({
  description: "A notebook's id, path, or name.",
});
const target = { host, notebook };
const project = Schema.optionalKey(
  Schema.String.annotate({ description: "Defaults to the host's only project." }),
);
const cell = Schema.String.annotate({
  description: "A cell's id or name, or a variable it defines.",
});
const wait = Schema.optionalKey(
  Schema.Boolean.annotate({
    description: "Wait for the results. Defaults to true.",
  }),
);
const timeout = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })).annotate({
    description: "Milliseconds to wait. Defaults to 60000.",
  }),
);
const decisions = Schema.optionalKey(
  Schema.Record(Schema.String, Schema.String).annotate({
    description: "Decision id to option id, answering a decision-required problem.",
  }),
);
const etag = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "Defaults to the etag from your last notebook_read. * skips the check.",
  }),
);

/** Lists hosts, projects, notebooks, and data sources, or returns Markdown guides. */
export const Catalog = defineTool(
  "catalog",
  "Lists running hosts, projects, notebooks, permitted operations, attachable SQL sources, and importable file formats. Pass `guide: true` for Markdown guidance covering shared rules, a host, or one notebook. Start here.",
  {
    host: Schema.optionalKey(
      host.annotate({ description: "Filter to this host id, or scope `guide: true`." }),
    ),
    notebook: Schema.optionalKey(
      notebook.annotate({
        description:
          "With `guide: true` and `host`, compose all guidance for this notebook.",
      }),
    ),
    guide: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Return Markdown agent guidance instead of the host catalog.",
      }),
    ),
    include_sources: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Include attachable SQL sources and importable file formats for each project that offers them.",
      }),
    ),
  },
  { title: "List hosts, notebooks, and guides", readonly: true },
);

/** Reads a notebook snapshot, cell details, full retained output, or follows live changes. */
export const NotebookRead = defineTool(
  "notebook_read",
  "Reads a notebook's live graph: unread guidance, an overview of every cell (language, status, defs, refs, parameters, output summary), runtime, bindings, links, canvas, and `cursor`. Pass `cells` or `full: true` for code, etags, and full results (recording etags for notebook_edit). Pass `cursor` (with optional `run`) to wait for live changes, or `output` to read full retained output text.",
  {
    ...target,
    cells: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Cells to read in full, by id, name, or a variable they define. Returns as many as fit and names the rest in `more`.",
      }),
    ),
    full: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Read every cell in full, a page at a time.",
      }),
    ),
    cursor: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Wait for changes since this cursor instead of returning a full snapshot.",
      }),
    ),
    run: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "With `cursor`, wait until this run completes and return its results.",
      }),
    ),
    timeout_ms: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })).annotate({
        description: "Milliseconds to wait when `cursor` is given. Defaults to 10000.",
      }),
    ),
    output: Schema.optionalKey(
      Schema.Struct({
        output_id: Schema.String,
        revision: Schema.String,
      }).annotate({
        description:
          "Read the full text behind a truncated output preview (`full_output`).",
      }),
    ),
  },
  { title: "Read or follow a notebook", readonly: true },
);

/** Queries tables, runtime variables, SQL catalogs, and read-only SQL drafts. */
export const DataQuery = defineTool(
  "data_query",
  "Queries notebook data without mutating state. Pass one of: `table` to page, sort, filter, profile, or generate selection SQL for a cell's retained table; `variable` to read a runtime variable as JSON or paged Arrow rows; `catalog` to inspect SQL schemas or query a live catalog relation; or `preview_sql` to preview a read-only SQL draft.",
  {
    ...target,
    table: Schema.optionalKey(
      Schema.Struct({
        execution_id: Schema.String,
        revision: Schema.String,
        query: Schema.optionalKey(Query),
        selection_sql: Schema.optionalKey(ExportSelection).annotate({
          description:
            "Generate reproducible notebook SQL for this selection instead of returning rows.",
        }),
      }).annotate({
        description:
          "Query, profile, or generate SQL for an execution's retained table.",
      }),
    ),
    variable: Schema.optionalKey(
      Schema.Struct({
        name: Schema.String,
        offset: Schema.optionalKey(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
            description: "First row of an Arrow table. Defaults to 0.",
          }),
        ),
        limit: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
            description: "Row count for an Arrow table. Defaults to 50.",
          }),
        ),
      }).annotate({
        description: "Read a runtime variable's current value as JSON or paged rows.",
      }),
    ),
    catalog: Schema.optionalKey(
      Schema.Struct({
        relations: Schema.optionalKey(
          Schema.Array(Schema.String).annotate({
            description:
              "Relation names to read in full (types, constraints, view definitions, references).",
          }),
        ),
        reference: Schema.optionalKey(
          Schema.String.annotate({
            description:
              "Relation reference from a catalog read, paired with `revision`.",
          }),
        ),
        revision: Schema.optionalKey(Schema.String),
        query: Schema.optionalKey(Query),
      }).annotate({
        description:
          "Read the SQL database schema (empty object for overview, `relations` for details) or query a catalog relation by `reference` and `revision`.",
      }),
    ),
    preview_sql: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Preview a single read-only SQL query draft without changing the notebook.",
      }),
    ),
  },
  { title: "Query tables, variables, and SQL", readonly: true },
);

/** Renders a cell output, canvas frame, or full canvas as PNG, SVG, or HTML. */
export const NotebookRender = defineTool(
  "notebook_render",
  "Renders what a person sees of a cell's output, a canvas frame, or the whole canvas as a PNG image (or SVG/HTML). Pass one of `cell`, `frame`, or `canvas: true`. Tall outputs band from `next_offset`.",
  { ...target, ...RenderApi.Request.fields },
  { title: "Render a cell, frame, or canvas", readonly: true },
);

/** Applies atomic cell edits, canvas layout patches, and notebook configuration updates. */
export const NotebookEdit = defineTool(
  "notebook_edit",
  "Edits a notebook's cells, canvas layout, or configuration. `changes` applies atomic cell edits checked against your last notebook_read (name cells by `id`; `run: true` runs created/changed non-manual cells). `canvas` patches arrangement, positions, and frames and rebases automatically without a prior read. `guide`, `config`, `breakpoints`, and `host_config` update notebook guidance, app config, debugger breakpoints, or writable host configuration.",
  {
    ...target,
    changes: Schema.optionalKey(
      Schema.Array(Edit.Change).annotate({
        description: "Atomic cell edits checked against recorded etags.",
      }),
    ),
    run: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "With `changes`, run created or modified non-manual cells and return their results.",
      }),
    ),
    timeout_ms: timeout,
    canvas: Schema.optionalKey(
      Canvas.Patch.annotate({
        description:
          'Canvas patch: arrangement, positions by cell name or `frame:<id>` (e.g. `{"right_of": "cells"}`), frames, and removals.',
      }),
    ),
    guide: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description:
          "Markdown guidance for agents stored in the notebook, or null to clear.",
      }),
    ),
    config: Schema.optionalKey(
      Schema.Struct({
        set: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
        remove: Schema.optionalKey(Schema.Array(Schema.String)),
      }).annotate({
        description: "Other `app_config` keys to `set` to a value or to `remove`.",
      }),
    ),
    base_etag: etag,
    breakpoints: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Array(Schema.Number)).annotate({
        description:
          "Replace marimo debugger breakpoints: one-based line numbers by cell id or name.",
      }),
    ),
    host_config: Schema.optionalKey(
      Schema.Struct({
        source_id: Schema.String.annotate({
          description:
            "Writable configuration source id from the notebook's configuration.",
        }),
        changes: Schema.Array(
          Schema.Struct({
            path: Schema.Array(Schema.String),
            value: Schema.optionalKey(Schema.Json),
            unset: Schema.optionalKey(Schema.Boolean),
          }),
        ),
      }).annotate({
        description: "Update writable configuration values on a marimo host.",
      }),
    ),
  },
  { title: "Edit cells, canvas, or config", readonly: false },
);

/** Commits live bindings, answers pending runtime inputs, or emits collaborator messages/events. */
export const NotebookInteract = defineTool(
  "notebook_interact",
  "Interacts with a live notebook session without editing source code. Pass `binding` to commit a `mori.live` value (auto-starts runtime and returns rerun results), `input` to answer a pending `input()` prompt, or `message`/`event` to notify attached people and agents.",
  {
    ...target,
    binding: Schema.optionalKey(
      Schema.Struct({
        id: Schema.String.annotate({ description: "A binding id from `bindings`." }),
        value: Schema.Json,
        runtime_id: Schema.optionalKey(Schema.String),
        revision: Schema.optionalKey(Schema.Int),
      }).annotate({
        description: "Commit a value to a live runtime binding and rerun its readers.",
      }),
    ),
    input: Schema.optionalKey(
      Schema.Struct({
        id: Schema.String.annotate({
          description: "An input id from a result's `pending_inputs`.",
        }),
        value: Schema.String,
        wait,
      }).annotate({
        description: "Answer an execution's pending input prompt.",
      }),
    ),
    message: Schema.optionalKey(
      Schema.String.annotate({
        description: "Send a message to people and agents following the notebook.",
      }),
    ),
    to: Schema.optionalKey(
      Schema.String.annotate({ description: "Optional recipient for `message`." }),
    ),
    event: Schema.optionalKey(
      Schema.Struct({
        type: Schema.String,
        data: Schema.optionalKey(Schema.Json),
      }).annotate({
        description: "Publish a custom namespaced event.",
      }),
    ),
    timeout_ms: timeout,
  },
  { title: "Set bindings, answer input, or message", readonly: false },
);

/** Runs notebook cells or evaluates scratch code in the notebook's language. */
export const NotebookRun = defineTool(
  "notebook_run",
  "Runs notebook cells or scratch code, starting the runtime when needed and returning execution results. Omit both `cells` and `code` to run every stale or unrun non-manual cell. Pass `cells` to run named cells (including manual or failed cells). Pass `code` to evaluate scratch code in the notebook's language against live values (on marimo, start with `import marimo._code_mode as cm; help(cm)`).",
  {
    ...target,
    cells: Schema.optionalKey(
      Schema.Array(cell).check(Schema.isMinLength(1)).annotate({
        description:
          "Cells to run, by id, name, or defined variable. Omit to run every cell that needs a run, leaving out manual cells.",
      }),
    ),
    code: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Scratch code to evaluate in the notebook's language (mutually exclusive with `cells`).",
      }),
    ),
    wait,
    timeout_ms: timeout,
  },
  {
    title: "Run cells or scratch code",
    readonly: false,
    openWorld: true,
    consequential: true,
  },
);

/** Controls the notebook's runtime lifecycle: start, stop, restart, interrupt, or cancel. */
export const RuntimeControl = defineTool(
  "runtime_control",
  "Controls a notebook's runtime lifecycle: `start` (waits until ready), `stop`, `restart` (waits until ready), `interrupt`, or `cancel` one `run_id`.",
  {
    ...target,
    action: Schema.Literals([
      "start",
      "stop",
      "restart",
      "interrupt",
      "cancel",
    ]).annotate({
      description: "Lifecycle action to perform on the runtime.",
    }),
    run_id: Schema.optionalKey(
      Schema.String.annotate({ description: "Required when `action` is `cancel`." }),
    ),
    decisions,
    timeout_ms: timeout,
  },
  { title: "Control notebook runtime", readonly: false },
);

/** Writes the in-memory document to the host's store. */
export const NotebookSave = defineTool(
  "notebook_save",
  "Writes the notebook document to the host's store. Pass `decisions` to answer a conflict decision-required problem.",
  { ...target, decisions },
  {
    title: "Save notebook",
    readonly: false,
    idempotent: true,
    consequential: true,
  },
);

/** Creates a notebook directly, by joining two SQL sources, or by importing a data file. */
export const NotebookCreate = defineTool(
  "notebook_create",
  "Creates a notebook on a host project. Pass `path` or `name` to create a blank notebook, `join` to create a SQL notebook joining two attachable data sources, or `import_file` to import a data file and register its notebook.",
  {
    host,
    project,
    path: Schema.optionalKey(
      Schema.String.annotate({
        description: "Notebook path in a project with a root directory.",
      }),
    ),
    name: Schema.optionalKey(
      Schema.String.annotate({
        description: "Notebook display name (or name in a rootless project).",
      }),
    ),
    join: Schema.optionalKey(
      Schema.Struct({
        left: Schema.String,
        right: Schema.String,
      }).annotate({
        description: "Create a SQL notebook with two read-only attachments.",
      }),
    ),
    import_file: Schema.optionalKey(
      Schema.Struct({
        path: Schema.String.annotate({
          description: "Data file path on this machine.",
        }),
        filename: Schema.optionalKey(
          Schema.String.annotate({ description: "Defaults to the file's basename." }),
        ),
      }).annotate({
        description:
          "Import a data file of a format listed by catalog and register its notebook.",
      }),
    ),
  },
  { title: "Create, join, or import a notebook", readonly: false },
);

/** Renames/moves a notebook, opens it in the host UI, or exports a retained table as Parquet. */
export const NotebookManage = defineTool(
  "notebook_manage",
  "Manages an existing notebook: `rename` moves or renames it, `open` opens it in the host's interface, and `export` writes a retained table's rows to Parquet (on disk locally, or as a download in the browser).",
  {
    ...target,
    action: Schema.Literals(["rename", "open", "export"]).annotate({
      description: "Action to perform on the notebook.",
    }),
    path: Schema.optionalKey(
      Schema.String.annotate({ description: "New path when `action` is `rename`." }),
    ),
    name: Schema.optionalKey(
      Schema.String.annotate({ description: "New name when `action` is `rename`." }),
    ),
    export: Schema.optionalKey(
      Schema.Struct({
        execution_id: Schema.String,
        revision: Schema.String,
        path: Schema.String,
        columns: Schema.optionalKey(Schema.Array(Schema.Int)),
      }).annotate({
        description: "Retained table export options when `action` is `export`.",
      }),
    ),
  },
  { title: "Rename, open, or export a notebook", readonly: false },
);

/** Permanently deletes a notebook after its runtime is stopped. */
export const NotebookDelete = defineTool(
  "notebook_delete",
  "Permanently deletes a notebook. Stop its runtime first.",
  target,
  {
    title: "Delete notebook",
    readonly: false,
    destructive: true,
    consequential: true,
  },
);

/** Every tool in the agent toolkit, ordered from discovery to lifecycle management. */
export const toolkit = Toolkit.make(
  Catalog,
  NotebookRead,
  DataQuery,
  NotebookRender,
  NotebookEdit,
  NotebookInteract,
  NotebookRun,
  RuntimeControl,
  NotebookSave,
  NotebookCreate,
  NotebookManage,
  NotebookDelete,
);

/** Every tool name in {@link toolkit}. */
export type ToolName = keyof typeof toolkit.tools;

/**
 * The protocol operations each tool covers. Tools with an empty list (or listed in
 * {@link alwaysOffered}) are offered regardless of advertised operations; all others
 * appear only while at least one of their covered operations is advertised.
 */
export const coverage: Readonly<Record<ToolName, ReadonlyArray<string>>> = {
  catalog: ["mori.sql.sources", "mori.files.formats"],
  notebook_read: ["mori.output.read"],
  data_query: [
    "mori.relation.query",
    "mori.value.read",
    "mori.sql.catalog",
    "mori.sql.catalog.query",
    "mori.sql.preview",
    "mori.sql.selection",
  ],
  notebook_render: [],
  notebook_edit: [
    "notebook.edit",
    "mori.notebook.configure",
    "notebook.extensions.breakpoints.replace",
    "notebook.extensions.configuration.set",
  ],
  notebook_interact: ["mori.binding.commit", "input.reply", "notebook.emit"],
  notebook_run: ["runtime.run", "runtime.execute"],
  runtime_control: [
    "runtime.start",
    "runtime.stop",
    "runtime.restart",
    "runtime.interrupt",
    "runtime.cancel",
  ],
  notebook_save: ["notebook.save"],
  notebook_create: ["notebook.create", "mori.sql.join", "mori.files.import"],
  notebook_manage: ["notebook.update", "notebook.open", "mori.relation.export"],
  notebook_delete: ["notebook.delete"],
};

/** Tools that remain available even when no host advertises a matching operation. */
export const alwaysOffered: ReadonlySet<string> = new Set([
  Catalog.name,
  NotebookRead.name,
  NotebookRender.name,
]);

const coverageMap: ReadonlyMap<string, ReadonlyArray<string>> = new Map(
  Object.entries(coverage),
);

/**
 * Whether a client offers `name` while its hosts or notebook advertise `advertised`.
 *
 * Tools outside {@link coverage} (such as browser-only workspace tools) and tools in
 * {@link alwaysOffered} are always offered; every other tool is offered once at least
 * one operation it covers is advertised.
 */
export const offers = (name: string, advertised: ReadonlySet<string>): boolean => {
  if (alwaysOffered.has(name)) {
    return true;
  }
  const ops = coverageMap.get(name);
  if (ops === undefined || ops.length === 0) {
    return true;
  }
  return ops.some((op) => advertised.has(op));
};

// Verify at module load that every ClientApi operation maps to a tool and no unknown
// operation id appears in `coverage`.
const covered = new Set(Object.values(coverage).flat());
const missing = [...contract.keys()].filter((id) => !covered.has(id));
if (missing.length > 0) {
  throw new Error(`The contract's operations ${missing.join(", ")} have no tool`);
}
const unknown = [...covered].filter((id) => !contract.has(id));
if (unknown.length > 0) {
  throw new Error(`Tools.coverage names unknown operations ${unknown.join(", ")}`);
}
