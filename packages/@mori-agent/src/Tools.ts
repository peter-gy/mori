/**
 * The agent toolkit: one tool per host protocol operation, plus the tools that read
 * and follow notebook streams.
 *
 * An operation's tool is named after its id with dots replaced by underscores, so
 * `runtime.run` is `runtime_run`, and takes its description from the protocol
 * contract. The same {@link toolkit} is served over MCP by `mori mcp` and from the
 * shell by `mori agent`, so both offer the same tools with the same parameters and
 * results. `Handlers.layer` implements them.
 *
 * @module
 */
import { ClientApi } from "@mori/protocol";
import * as Canvas from "@mori/protocol/Canvas";
import { Query } from "@mori/protocol/Relations";
import { Schemas } from "@mori/protocol/Schemas";
import { Context, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpApi, OpenApi } from "effect/http-api";
import * as Failure from "./Failure.ts";

/** The summary and description the protocol contract gives each operation. */
const contract = new Map<
  string,
  { readonly summary: string; readonly description: string }
>();
HttpApi.reflect(ClientApi, {
  onGroup: () => {},
  onEndpoint: ({ endpoint }) => {
    const id = Context.getOption(endpoint.annotations, OpenApi.Identifier);
    if (Option.isSome(id)) {
      contract.set(id.value, {
        summary: Option.getOrElse(
          Context.getOption(endpoint.annotations, OpenApi.Summary),
          () => id.value,
        ),
        description: Option.getOrElse(
          Context.getOption(endpoint.annotations, OpenApi.Description),
          () => "",
        ),
      });
    }
  },
});

/**
 * Describes an operation's tool: the contract's summary and the first paragraph of
 * its description, then what the tool adds.
 */
const describe = (operation: string, adds: string) => {
  const found = contract.get(operation);
  const first = found?.description.split("\n\n")[0]?.replaceAll("\n", " ") ?? "";
  return [
    found === undefined ? "" : `${found.summary}.`,
    first,
    adds,
    `Protocol operation ${operation}.`,
  ]
    .filter((part) => part !== "")
    .join(" ");
};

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

const host = Schema.String.annotate({
  description: "The host's id as catalog_read lists it, such as mori-sql.",
});
const notebook = Schema.String.annotate({
  description: "The notebook's id, or its path or name as catalog_read lists it.",
});
const target = { host, notebook };
const cell = Schema.String.annotate({ description: "A cell's id or name." });
const wait = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Wait for the run to complete and return its results. Defaults to true. Without waiting, follow the run with notebook_follow.",
  }),
);
const timeout = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })).annotate({
    description: "How long to wait, in milliseconds. Defaults to 60000.",
  }),
);
const decisions = Schema.optionalKey(
  Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "Answers to a decision-required problem: each decision's id mapped to the id of the option you choose.",
  }),
);
const etag = (of: string) =>
  Schema.optionalKey(
    Schema.String.annotate({
      description: `The ${of}'s etag as you last read it, or * to skip the check. Defaults to the etag from your last notebook_read.`,
    }),
  );

/** A cell an edit creates. */
const NewCell = Schema.Struct({
  id: Schema.optionalKey(
    Schema.String.annotate({ description: "Defaults to a new id." }),
  ),
  code: Schema.String,
  name: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The cell's name. Name every cell you create, because other cells, frames, and people refer to it by name.",
    }),
  ),
  config: Schema.optionalKey(Schemas.CellConfigInput),
});

/** One change in a notebook_edit. */
export const Change = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create_cell"),
    cell: NewCell,
    after: Schema.optionalKey(
      cell.annotate({
        description: "Place the new cell after this one. Defaults to last.",
      }),
    ),
    before: Schema.optionalKey(
      cell.annotate({ description: "Place the new cell before this one." }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("replace_cell"),
    cell: Schema.Struct({
      id: cell,
      code: Schema.optionalKey(
        Schema.String.annotate({
          description: "The new code. Defaults to the current code.",
        }),
      ),
      name: Schema.optionalKey(
        Schema.String.annotate({
          description: "A new name. Defaults to the current name.",
        }),
      ),
      config: Schema.optionalKey(Schemas.CellConfigInput),
    }),
    base_etag: etag("cell"),
  }),
  Schema.Struct({
    kind: Schema.Literal("set_parameter"),
    name: Schema.String.annotate({
      description:
        "The source parameter, as a cell's `parameters` in notebook_read names it.",
    }),
    value: Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]),
    cell: Schema.optionalKey(
      cell.annotate({ description: "The cell that declares it, when two cells do." }),
    ),
    base_etag: etag("cell"),
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_cell"),
    id: cell,
    base_etag: etag("cell"),
  }),
  Schema.Struct({
    kind: Schema.Literal("set_order"),
    order: Schema.Array(cell).annotate({ description: "Every cell exactly once." }),
    base_etag: etag("order"),
  }),
]);
export type Change = typeof Change.Type;

/** Lists every host, its projects and notebooks, and what each notebook permits. */
export const CatalogRead = tool(
  "catalog_read",
  "Lists the hosts running on this machine with their projects, their notebooks (id, path, runtime status, who is attached, and the operations each permits), and the guides each host declares. Start here.",
  {
    host: Schema.optionalKey(
      host.annotate({ description: "Only this host. Defaults to every host." }),
    ),
  },
).annotate(Tool.Readonly, true);

/** Reads one notebook through its stream. */
export const NotebookRead = tool(
  "notebook_read",
  "Reads one notebook as every client sees it: each cell's code, language, etag, freshness, source parameters, output, console, and error, the runtime, live bindings, the canvas, and the guide for working with this notebook. Returns the stream cursor that notebook_follow resumes from. Records what you read, so notebook_edit can fill in etags.",
  {
    ...target,
    cells: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: "Only these cells, by id or name. Defaults to every cell.",
      }),
    ),
    code: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include each cell's code. Defaults to true.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

/** Follows a notebook's stream from a cursor. */
export const NotebookFollow = tool(
  "notebook_follow",
  "Waits for what happened in a notebook since a cursor from notebook_read or an earlier notebook_follow: changed cells, runs and their results, messages people sent with notebook_emit, and who attached. With `run`, waits until that run completes and returns its results. Returns the next cursor.",
  {
    ...target,
    cursor: Schema.String.annotate({
      description: "Where to resume, from notebook_read or notebook_follow.",
    }),
    run: Schema.optionalKey(
      Schema.String.annotate({ description: "Wait for this run to complete." }),
    ),
    timeout_ms: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })).annotate({
        description: "How long to wait for events. Defaults to 10000.",
      }),
    ),
  },
).annotate(Tool.Readonly, true);

export const NotebookEdit = tool(
  "notebook_edit",
  describe(
    "notebook.edit",
    "Each change's base_etag defaults to your last notebook_read, and a change to a cell you have not read is refused. Changing a cell keeps its name and settings unless you pass new ones. set_parameter rewrites one source parameter's literal in place. A new cell gets an id unless you give one, and `after` or `before` places it. With `run`, runs the cells you created or changed and returns their results.",
  ),
  {
    ...target,
    changes: Schema.Array(Change),
    run: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Run the created and changed cells afterwards. Defaults to false.",
      }),
    ),
    timeout_ms: timeout,
  },
);

export const NotebookConfigure = tool(
  "notebook_configure",
  describe(
    "mori.notebook.configure",
    "`canvas` is a patch applied to the canvas as it is when the host receives it: set the arrangement, move nodes in `positions` keyed by cell name or `frame:<id>`, add or replace `frames` by id, and remove frames. A patch meets no conflict with other people's moves, so it needs no read first. `guide` sets this notebook's guidance for agents, and `set` replaces other keys, both checked against your last notebook_read. On a host without app config, such as marimo, the canvas is kept in layouts/<notebook>.canvas.json beside the notebook.",
  ),
  {
    ...target,
    canvas: Schema.optionalKey(Canvas.Patch),
    guide: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description:
          "Markdown guidance for agents working in this notebook, or null to remove it.",
      }),
    ),
    set: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.Json))),
    base_etag: etag("app config"),
  },
);

export const NotebookSave = tool(
  "notebook_save",
  describe("notebook.save", "Saves the document as the host holds it now."),
  { ...target, decisions },
);

export const NotebookCreate = tool(
  "notebook_create",
  describe(
    "notebook.create",
    "The project defaults to the host's only project. Pass `path` in a project with a root, and `name` in one without.",
  ),
  {
    host,
    project: Schema.optionalKey(
      Schema.String.annotate({ description: "The project's id or name." }),
    ),
    path: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
  },
);

export const NotebookUpdate = tool("notebook_update", describe("notebook.update", ""), {
  ...target,
  path: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
});

export const NotebookDelete = tool(
  "notebook_delete",
  describe("notebook.delete", "Stop its runtime first."),
  target,
).annotate(Tool.Destructive, true);

export const NotebookOpen = tool(
  "notebook_open",
  describe("notebook.open", ""),
  target,
);

export const NotebookEmit = tool(
  "notebook_emit",
  describe(
    "notebook.emit",
    "Sends `message` as a marimo.agents.message.v1 event, which people and other agents following the notebook receive, or any namespaced `type` with `data`.",
  ),
  {
    ...target,
    message: Schema.optionalKey(Schema.String),
    to: Schema.optionalKey(
      Schema.String.annotate({ description: "Who the message is for, if anyone." }),
    ),
    type: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Json),
  },
);

export const RuntimeStart = tool(
  "runtime_start",
  describe("runtime.start", "Waits until the runtime is ready."),
  { ...target, decisions, timeout_ms: timeout },
);

export const RuntimeStop = tool("runtime_stop", describe("runtime.stop", ""), target);

export const RuntimeRestart = tool(
  "runtime_restart",
  describe("runtime.restart", "Waits until the new runtime is ready."),
  { ...target, timeout_ms: timeout },
);

export const RuntimeRun = tool(
  "runtime_run",
  describe(
    "runtime.run",
    "Names cells by id or name and checks each against your last read. Starts the runtime when the notebook has none. Waits for the run and returns each execution's outcome, output, console, and error.",
  ),
  {
    ...target,
    cells: Schema.optionalKey(
      Schema.Array(cell).check(Schema.isMinLength(1)).annotate({
        description:
          "The cells to run, by id or name. Defaults to every cell that is not current.",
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
    "The code is in the notebook's language. On marimo hosts, start with `import marimo._code_mode as cm; help(cm)`. Starts the runtime when the notebook has none, and waits for the result.",
  ),
  { ...target, code: Schema.String, wait, timeout_ms: timeout },
);

export const RuntimeInterrupt = tool(
  "runtime_interrupt",
  describe("runtime.interrupt", ""),
  target,
);

export const RuntimeCancel = tool("runtime_cancel", describe("runtime.cancel", ""), {
  ...target,
  run: Schema.String,
});

export const InputReply = tool(
  "input_reply",
  describe(
    "input.reply",
    "Find pending inputs under each cell's `pending_inputs` in notebook_read, or in a run's results.",
  ),
  { ...target, input: Schema.String, value: Schema.String, wait, timeout_ms: timeout },
);

export const BindingCommit = tool(
  "binding_commit",
  describe(
    "mori.binding.commit",
    "Takes the binding's runtime_id and revision from the notebook as it is now unless you pass them. Waits for the cells the new value reruns and returns their results. The notebook's source keeps its value.",
  ),
  {
    ...target,
    binding: Schema.String.annotate({
      description: "The binding's id, such as gravity.",
    }),
    value: Schema.Json,
    runtime_id: Schema.optionalKey(Schema.String),
    revision: Schema.optionalKey(Schema.Int),
    timeout_ms: timeout,
  },
);

export const OutputRead = tool(
  "output_read",
  describe("mori.output.read", "Use the `full_output` a cell's result names."),
  { ...target, output_id: Schema.String, revision: Schema.String },
).annotate(Tool.Readonly, true);

export const RelationQuery = tool(
  "relation_query",
  describe(
    "mori.relation.query",
    "Use a cell's `table` from notebook_read for execution_id and revision. The query defaults to the first 50 rows.",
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
  describe(
    "mori.relation.export",
    "Writes the Parquet file to `path` on this machine.",
  ),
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
  describe("mori.value.read", "Returns the variable's current value as JSON."),
  { ...target, name: Schema.String },
).annotate(Tool.Readonly, true);

export const SqlCatalog = tool(
  "sql_catalog",
  describe("mori.sql.catalog", "Read it before you write SQL."),
  target,
).annotate(Tool.Readonly, true);

export const SqlCatalogQuery = tool(
  "sql_catalog_query",
  describe(
    "mori.sql.catalog.query",
    "Use a relation's reference and revision from sql_catalog. The query defaults to the first 50 rows.",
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

export const SqlSources = tool("sql_sources", describe("mori.sql.sources", ""), {
  host,
  project: Schema.optionalKey(Schema.String),
}).annotate(Tool.Readonly, true);

export const SqlJoin = tool("sql_join", describe("mori.sql.join", ""), {
  host,
  project: Schema.optionalKey(Schema.String),
  left: Schema.String,
  right: Schema.String,
});

/** Every tool, in the order an agent meets them. */
export const toolkit = Toolkit.make(
  CatalogRead,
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
