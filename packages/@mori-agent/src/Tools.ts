/**
 * The agent toolkit: one tool per host protocol operation, plus the tools that read
 * and follow notebook streams.
 *
 * An operation's tool is named after its id without the `mori.` prefix and with dots
 * replaced by underscores, so `runtime.run` is `runtime_run`, and its description
 * starts with the protocol contract's summary. Descriptions stay short so a harness
 * can show every tool at once: the guides that `guide_read` returns carry the
 * workflow. The same {@link toolkit} is served over MCP by `mori mcp` and from the
 * shell by `mori agent`, so both offer the same tools with the same parameters and
 * results. `Handlers.layer` implements them.
 *
 * @module
 */
import { ClientApi } from "@mori/protocol";
import * as Canvas from "@mori/protocol/Canvas";
import { Query } from "@mori/protocol/Relations";
import * as Render from "@mori/render/Render";
import { Schemas } from "@mori/protocol/Schemas";
import { Context, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpApi, OpenApi } from "effect/http-api";
import * as Failure from "./Failure.ts";

/** The summary the protocol contract gives each operation. */
const summaries = new Map<string, string>();
HttpApi.reflect(ClientApi, {
  onGroup: () => {},
  onEndpoint: ({ endpoint }) => {
    const id = Context.getOption(endpoint.annotations, OpenApi.Identifier);
    const summary = Context.getOption(endpoint.annotations, OpenApi.Summary);
    if (Option.isSome(id) && Option.isSome(summary)) {
      summaries.set(id.value, summary.value);
    }
  },
});

/** Describes an operation's tool: the contract's summary, then what the tool adds. */
const describe = (operation: string, adds = "") =>
  [`${summaries.get(operation) ?? operation}.`, adds]
    .filter((part) => part !== "")
    .join(" ");

const tool = <const Name extends string, Fields extends Schema.Struct.Fields>(
  name: Name,
  description: string,
  fields: Fields,
) =>
  Tool.make(name, {
    description,
    parameters: Schema.Struct(fields),
    success: Schema.Json,
    failure: Failure.Failure,
    failureMode: "return",
  });

const host = Schema.String.annotate({ description: "A host id from catalog_read." });
const notebook = Schema.String.annotate({
  description: "A notebook's id, path, or name.",
});
const target = { host, notebook };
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

/** A cell an edit creates. */
const NewCell = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  code: Schema.String,
  name: Schema.optionalKey(Schema.String),
  config: Schema.optionalKey(Schemas.CellConfigInput),
});

/** One change in a notebook_edit. */
export const Change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create_cell"),
    cell: NewCell,
    after: Schema.optionalKey(
      cell.annotate({ description: "Defaults to the last cell." }),
    ),
    before: Schema.optionalKey(cell),
  }),
  Schema.Struct({
    kind: Schema.Literal("replace_cell"),
    cell: Schema.Struct({
      id: cell,
      code: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
      config: Schema.optionalKey(Schemas.CellConfigInput),
    }),
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_parameter"),
    name: Schema.String.annotate({ description: "A name from a cell's `parameters`." }),
    value: Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]),
    cell: Schema.optionalKey(
      cell.annotate({ description: "The declaring cell, when two cells declare it." }),
    ),
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_cell"),
    id: cell,
    base_etag: etag,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_order"),
    order: Schema.Array(cell).annotate({ description: "Every cell exactly once." }),
    base_etag: etag,
  }),
]);
export type Change = typeof Change.Type;

/** Lists every host, its projects and notebooks, and what each notebook permits. */
export const CatalogRead = tool(
  "catalog_read",
  "Lists the running hosts with their projects, guides, and notebooks, and each notebook's runtime, attached clients, and permitted operations. Start here.",
  {
    host: Schema.optionalKey(
      host.annotate({ description: "Only this host. Defaults to every host." }),
    ),
  },
).annotate(Tool.Readonly, true);

/** Returns the guides for agents as Markdown. */
export const GuideRead = tool(
  "guide_read",
  "Returns how to work with mori notebooks as Markdown. Without arguments, the rules every host shares and the guides each host declares. With `host`, that host's guides. With `host` and `notebook`, everything that applies to the notebook, from the shared rules to the notebook's own guidance.",
  {
    host: Schema.optionalKey(host),
    notebook: Schema.optionalKey(notebook),
  },
).annotate(Tool.Readonly, true);

/** Reads one notebook through its stream. */
export const NotebookRead = tool(
  "notebook_read",
  "Reads a notebook as every client sees it: guidance you have not read yet, an overview of every cell with its language, status, the names it defines and reads, and a line that says what its output is and names it, then the runtime, bindings, links, and canvas. Pass `cells` for their code, etag, and full result. Records the etags notebook_edit checks, and returns the cursor notebook_follow resumes from.",
  {
    ...target,
    cells: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Cells to read in full, by id, name, or a variable they define. A read returns as many as fit and names the rest in `more`.",
      }),
    ),
    full: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Read every cell in full, a page at a time.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

/** Follows a notebook's stream from a cursor. */
export const NotebookFollow = tool(
  "notebook_follow",
  "Waits for what changed since a cursor: cells, runs and their results, messages from notebook_emit, and attachments. With `run`, waits until that run completes and returns its results. Returns the next cursor.",
  {
    ...target,
    cursor: Schema.String,
    run: Schema.optionalKey(Schema.String),
    timeout_ms: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })).annotate({
        description: "Milliseconds to wait. Defaults to 10000.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

export const NotebookEdit = tool(
  "notebook_edit",
  describe(
    "notebook.edit",
    "Applies the changes as one unit, each checked against your last notebook_read. A replaced cell keeps its name and settings unless you pass new ones. set_parameter rewrites a source parameter's literal. `after` or `before` places a new cell. With `run`, runs the cells you created or changed and returns their results.",
  ),
  {
    ...target,
    changes: Schema.Array(Change),
    run: Schema.optionalKey(Schema.Boolean),
    timeout_ms: timeout,
  },
);

export const NotebookConfigure = tool(
  "notebook_configure",
  describe(
    "mori.notebook.configure",
    '`canvas` patches the canvas as the host holds it, so it needs no read first: the arrangement, places by cell name or `frame:<id>`, such as `{"right_of": "cells"}`, and frames to add, replace, or remove. `guide` sets the notebook\'s guidance for agents, and `set` replaces other keys, both checked against your last read. A marimo notebook keeps its canvas in layouts/<notebook>.canvas.json beside it.',
  ),
  {
    ...target,
    canvas: Schema.optionalKey(Canvas.Patch),
    guide: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description: "Markdown for agents, or null to remove it.",
      }),
    ),
    set: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.Json))),
    base_etag: etag,
  },
);

export const NotebookSave = tool("notebook_save", describe("notebook.save"), {
  ...target,
  decisions,
});

export const NotebookCreate = tool(
  "notebook_create",
  describe(
    "notebook.create",
    "Pass `path` in a project with a root, and `name` in one without.",
  ),
  {
    host,
    project: Schema.optionalKey(
      Schema.String.annotate({ description: "Defaults to the host's only project." }),
    ),
    path: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
  },
);

export const NotebookUpdate = tool("notebook_update", describe("notebook.update"), {
  ...target,
  path: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
});

export const NotebookDelete = tool(
  "notebook_delete",
  describe("notebook.delete", "Stop its runtime first."),
  target,
).annotate(Tool.Destructive, true);

export const NotebookOpen = tool("notebook_open", describe("notebook.open"), target);

export const NotebookEmit = tool(
  "notebook_emit",
  describe(
    "notebook.emit",
    "Sends `message` to the people and agents following the notebook, or any namespaced `type` with `data`.",
  ),
  {
    ...target,
    message: Schema.optionalKey(Schema.String),
    to: Schema.optionalKey(Schema.String),
    type: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Json),
  },
);

export const RuntimeStart = tool(
  "runtime_start",
  describe("runtime.start", "Waits until it is ready."),
  { ...target, decisions, timeout_ms: timeout },
);

export const RuntimeStop = tool("runtime_stop", describe("runtime.stop"), target);

export const RuntimeRestart = tool(
  "runtime_restart",
  describe("runtime.restart", "Waits until it is ready."),
  { ...target, timeout_ms: timeout },
);

export const RuntimeRun = tool(
  "runtime_run",
  describe(
    "runtime.run",
    "Starts the runtime when there is none, waits for the run, and returns each execution's result.",
  ),
  {
    ...target,
    cells: Schema.optionalKey(
      Schema.Array(cell).check(Schema.isMinLength(1)).annotate({
        description: "Defaults to every cell that is not current.",
      }),
    ),
    wait,
    timeout_ms: timeout,
  },
);

export const RuntimeExecute = tool(
  "runtime_execute",
  describe(
    "runtime.execute",
    "Runs scratch code in the notebook's language. On marimo, start with `import marimo._code_mode as cm; help(cm)`.",
  ),
  { ...target, code: Schema.String, wait, timeout_ms: timeout },
);

export const RuntimeInterrupt = tool(
  "runtime_interrupt",
  describe("runtime.interrupt"),
  target,
);

export const RuntimeCancel = tool("runtime_cancel", describe("runtime.cancel"), {
  ...target,
  run: Schema.String,
});

export const InputReply = tool(
  "input_reply",
  describe("input.reply", "`input` is an id from a result's `pending_inputs`."),
  { ...target, input: Schema.String, value: Schema.String, wait, timeout_ms: timeout },
);

export const BindingCommit = tool(
  "binding_commit",
  describe(
    "mori.binding.commit",
    "Starts the runtime when none runs, waits for the cells the new value reruns, and returns their results. Leaves the source alone.",
  ),
  {
    ...target,
    binding: Schema.String.annotate({ description: "An id from `bindings`." }),
    value: Schema.Json,
    runtime_id: Schema.optionalKey(Schema.String),
    revision: Schema.optionalKey(Schema.Int),
    timeout_ms: timeout,
  },
);

export const OutputRead = tool(
  "output_read",
  describe("mori.output.read", "Takes a result's `full_output`."),
  { ...target, output_id: Schema.String, revision: Schema.String },
).annotate(Tool.Readonly, true);

export const RelationQuery = tool(
  "relation_query",
  describe(
    "mori.relation.query",
    "Takes a result's `table`. Defaults to the first 50 rows.",
  ),
  {
    ...target,
    execution_id: Schema.String,
    revision: Schema.String,
    query: Schema.optionalKey(Query),
  },
).annotate(Tool.Readonly, true);

export const RelationExport = tool(
  "relation_export",
  describe("mori.relation.export", "Writes Parquet to `path` on this machine."),
  {
    ...target,
    execution_id: Schema.String,
    revision: Schema.String,
    path: Schema.String,
    columns: Schema.optionalKey(Schema.Array(Schema.Int)),
  },
);

export const ValueRead = tool(
  "value_read",
  describe(
    "mori.value.read",
    "Returns its current value as JSON. A table, such as an array of row objects, comes back as a page of rows.",
  ),
  {
    ...target,
    name: Schema.String,
    offset: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
        description: "The first row of a table. Defaults to 0.",
      }),
    ),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
        description: "How many rows of a table. Defaults to 50.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

export const NotebookRender = tool(
  "notebook_render",
  "Renders what a person sees of a cell's output, a frame, or the whole canvas, as a PNG image. Pass one of `cell`, `frame`, and `canvas: true`. A tall output comes in bands: render again from `next_offset`.",
  { ...target, ...Render.Request.fields },
).annotate(Tool.Readonly, true);

export const SqlCatalog = tool(
  "sql_catalog",
  describe(
    "mori.sql.catalog",
    "Read it before you write SQL. Lists each relation with its column names. Pass `relations` for their column types, constraints, view definitions, and the reference sql_catalog_query takes.",
  ),
  {
    ...target,
    relations: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Relations to read in full, by name with or without the schema. A read returns as many as fit and names the rest in `more`.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

export const SqlCatalogQuery = tool(
  "sql_catalog_query",
  describe(
    "mori.sql.catalog.query",
    "Takes a relation's reference and revision from sql_catalog. Defaults to the first 50 rows.",
  ),
  {
    ...target,
    reference: Schema.String,
    revision: Schema.String,
    query: Schema.optionalKey(Query),
  },
).annotate(Tool.Readonly, true);

export const SqlPreview = tool(
  "sql_preview",
  describe("mori.sql.preview", "Changes nothing in the notebook."),
  { ...target, code: Schema.String },
).annotate(Tool.Readonly, true);

export const SqlSources = tool("sql_sources", describe("mori.sql.sources"), {
  host,
  project: Schema.optionalKey(Schema.String),
}).annotate(Tool.Readonly, true);

export const SqlJoin = tool("sql_join", describe("mori.sql.join"), {
  host,
  project: Schema.optionalKey(Schema.String),
  left: Schema.String,
  right: Schema.String,
});

/** Every tool, in the order an agent meets them. */
export const toolkit = Toolkit.make(
  CatalogRead,
  GuideRead,
  NotebookRead,
  NotebookFollow,
  NotebookEdit,
  NotebookConfigure,
  RuntimeRun,
  RuntimeExecute,
  BindingCommit,
  InputReply,
  NotebookSave,
  RuntimeStart,
  RuntimeStop,
  RuntimeRestart,
  RuntimeInterrupt,
  RuntimeCancel,
  NotebookEmit,
  NotebookCreate,
  NotebookUpdate,
  NotebookDelete,
  NotebookOpen,
  OutputRead,
  NotebookRender,
  RelationQuery,
  RelationExport,
  ValueRead,
  SqlCatalog,
  SqlCatalogQuery,
  SqlPreview,
  SqlSources,
  SqlJoin,
);

/** The protocol operation each operation tool performs. */
export const operations = new Map([
  ["notebook_edit", "notebook.edit"],
  ["notebook_configure", "mori.notebook.configure"],
  ["notebook_save", "notebook.save"],
  ["notebook_create", "notebook.create"],
  ["notebook_update", "notebook.update"],
  ["notebook_delete", "notebook.delete"],
  ["notebook_open", "notebook.open"],
  ["notebook_emit", "notebook.emit"],
  ["runtime_start", "runtime.start"],
  ["runtime_stop", "runtime.stop"],
  ["runtime_restart", "runtime.restart"],
  ["runtime_run", "runtime.run"],
  ["runtime_execute", "runtime.execute"],
  ["runtime_interrupt", "runtime.interrupt"],
  ["runtime_cancel", "runtime.cancel"],
  ["input_reply", "input.reply"],
  ["binding_commit", "mori.binding.commit"],
  ["output_read", "mori.output.read"],
  ["relation_query", "mori.relation.query"],
  ["relation_export", "mori.relation.export"],
  ["value_read", "mori.value.read"],
  ["sql_catalog", "mori.sql.catalog"],
  ["sql_catalog_query", "mori.sql.catalog.query"],
  ["sql_preview", "mori.sql.preview"],
  ["sql_sources", "mori.sql.sources"],
  ["sql_join", "mori.sql.join"],
]);
