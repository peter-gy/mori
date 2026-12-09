/**
 * The agent toolkit: one tool per host protocol operation, plus a small layer of tools
 * that read and follow notebook streams.
 *
 * Every operation tool comes from the contract. `HttpApi.reflect` lists the operations
 * of `ClientApi`, the core protocol with mori's features and extensions, and
 * {@link operation} declares an operation's tool from that listing: its name is the
 * operation id without the `mori.` prefix and with dots replaced by underscores, so
 * `runtime.run` is `runtime_run`, its description starts with the contract's summary,
 * and its target parameters follow the operation's route, a host and a notebook or a
 * project. The module fails to load when an operation has no tool, so a contract change
 * reaches agents with the next build. Descriptions stay short so a harness can show
 * every tool at once: the guides that `guide_read` returns carry the workflow. The same
 * {@link toolkit} is served over MCP by `mori mcp` and from the shell by `mori agent`,
 * and `Handlers.layer` implements it.
 *
 * @module
 */
import { ClientApi } from "@mori/protocol";
import * as Canvas from "@mori/protocol/Canvas";
import { ExportSelection, Query } from "@mori/protocol/Relations";
import * as RenderApi from "@mori/render/Api";
import { Schemas } from "@mori/protocol/Schemas";
import { Context, Option, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { HttpApi, OpenApi } from "effect/http-api";
import * as Failure from "./Failure.ts";

/** Where an operation's route points: the host, one notebook, or one project. */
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
 * such as a file on disk that a save overwrites, or a server's state that a manual
 * cell's HTTP POST changes.
 */
export const Consequential = Context.Reference<boolean>(
  "@mori/agent/Tools/Consequential",
  { defaultValue: () => false },
);

/** The name of an operation's tool, such as `runtime_run` for `runtime.run`. */
export const toolName = (operation: string) =>
  operation.replace(/^mori\./, "").replaceAll(".", "_");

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
const project = Schema.optionalKey(
  Schema.String.annotate({ description: "Defaults to the host's only project." }),
);

/** The parameters that name an operation's target, by the scope of its route. */
const targets = {
  host: { host },
  notebook: target,
  project: { host, project },
} as const;

/**
 * Declares the tool of a contract operation: its name, the contract's summary with
 * what the tool adds, the target its route names, and `fields`. Fails when the
 * contract has no such operation.
 */
const operation = <
  const Id extends string,
  const S extends Scope,
  Fields extends Schema.Struct.Fields,
>(
  id: Id,
  scope: S,
  fields: Fields,
  adds = "",
) => {
  const found = contract.get(id);
  if (found?.scope !== scope) {
    throw new Error(`The contract has no ${scope} operation ${id}`);
  }
  // SAFETY: ToolName spells at the type level what toolName computes at run time, so
  // the name the tool gets is the literal its type names.
  // @ts-expect-error toolName returns a string, not the literal ToolName computes.
  const name: ToolName<Id> = toolName(id);
  return tool(
    name,
    [`${found.summary}.`, adds].filter((part) => part !== "").join(" "),
    { ...targets[scope], ...fields },
  );
};

/** The tool name {@link toolName} gives an operation id, as a type. */
type ToolName<Id extends string> = Id extends `mori.${infer Rest}`
  ? Dotless<Rest>
  : Dotless<Id>;
type Dotless<S extends string> = S extends `${infer Head}.${infer Tail}`
  ? `${Head}_${Dotless<Tail>}`
  : S;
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

export const NotebookEdit = operation(
  "notebook.edit",
  "notebook",
  {
    changes: Schema.Array(Change),
    run: Schema.optionalKey(Schema.Boolean),
    timeout_ms: timeout,
  },
  "Applies the changes as one unit, each checked against your last notebook_read. A replaced cell keeps its name and settings unless you pass new ones. set_parameter rewrites a source parameter's literal. `after` or `before` places a new cell. With `run`, runs the cells you created or changed, other than manual cells, and returns their results.",
);

/** Patches a notebook's canvas wherever its notebook keeps one. */
export const CanvasEdit = tool(
  "canvas_edit",
  'Patches the canvas as the notebook holds it, so it needs no read first: the arrangement, places by cell name or `frame:<id>`, such as `{"right_of": "cells"}`, and frames to add, replace, or remove. A host that offers notebook_configure keeps the canvas in the notebook, and a marimo notebook file keeps it in layouts/<notebook>.canvas.json beside it.',
  { ...target, canvas: Canvas.Patch },
);

export const NotebookConfigure = operation(
  "mori.notebook.configure",
  "notebook",
  {
    guide: Schema.optionalKey(
      Schema.NullOr(Schema.String).annotate({
        description: "Markdown for agents, or null to remove it.",
      }),
    ),
    set: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.Json))),
    base_etag: etag,
  },
  "`guide` sets the notebook's guidance for agents, and `set` replaces other keys, both checked against your last read. Arrange the canvas with canvas_edit.",
);

export const NotebookSave = operation("notebook.save", "notebook", {
  decisions,
}).annotate(Consequential, true);

export const NotebookCreate = operation(
  "notebook.create",
  "host",
  {
    project,
    path: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
  },
  "Pass `path` in a project with a root, and `name` in one without.",
);

export const NotebookUpdate = operation("notebook.update", "notebook", {
  path: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
});

export const NotebookDelete = operation(
  "notebook.delete",
  "notebook",
  {},
  "Stop its runtime first.",
).annotate(Tool.Destructive, true);

export const NotebookOpen = operation("notebook.open", "notebook", {});

export const NotebookEmit = operation(
  "notebook.emit",
  "notebook",
  {
    message: Schema.optionalKey(Schema.String),
    to: Schema.optionalKey(Schema.String),
    type: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Json),
  },
  "Sends `message` to the people and agents following the notebook, or any namespaced `type` with `data`.",
);

export const RuntimeStart = operation(
  "runtime.start",
  "notebook",
  { decisions, timeout_ms: timeout },
  "Waits until it is ready.",
);

export const RuntimeStop = operation("runtime.stop", "notebook", {});

export const RuntimeRestart = operation(
  "runtime.restart",
  "notebook",
  { timeout_ms: timeout },
  "Waits until it is ready.",
);

export const RuntimeRun = operation(
  "runtime.run",
  "notebook",
  {
    cells: Schema.optionalKey(
      Schema.Array(cell).check(Schema.isMinLength(1)).annotate({
        description:
          "Defaults to every cell that needs a run: one that never ran, is outdated, failed, or is not live, other than manual cells such as an HTTP POST, which run only when named.",
      }),
    ),
    wait,
    timeout_ms: timeout,
  },
  "Starts the runtime when there is none, waits for the run, and returns each execution's result.",
).annotate(Consequential, true);

export const RuntimeExecute = operation(
  "runtime.execute",
  "notebook",
  { code: Schema.String, wait, timeout_ms: timeout },
  "Runs scratch code in the notebook's language. On marimo, start with `import marimo._code_mode as cm; help(cm)`.",
).annotate(Consequential, true);

export const RuntimeInterrupt = operation("runtime.interrupt", "notebook", {});

export const RuntimeCancel = operation("runtime.cancel", "notebook", {
  run_id: Schema.String,
});

export const InputReply = operation(
  "input.reply",
  "notebook",
  { input_id: Schema.String, value: Schema.String, wait, timeout_ms: timeout },
  "`input_id` is an id from a result's `pending_inputs`.",
);

export const BindingCommit = operation(
  "mori.binding.commit",
  "notebook",
  {
    id: Schema.String.annotate({ description: "An id from `bindings`." }),
    value: Schema.Json,
    runtime_id: Schema.optionalKey(Schema.String),
    revision: Schema.optionalKey(Schema.Int),
    timeout_ms: timeout,
  },
  "Starts the runtime when none runs, waits for the cells the new value reruns, and returns their results. Leaves the source alone.",
);

export const OutputRead = operation(
  "mori.output.read",
  "notebook",
  { output_id: Schema.String, revision: Schema.String },
  "Takes a result's `full_output`.",
).annotate(Tool.Readonly, true);

export const RelationQuery = operation(
  "mori.relation.query",
  "notebook",
  {
    execution_id: Schema.String,
    revision: Schema.String,
    query: Schema.optionalKey(Query),
  },
  "Takes a result's `table`. Defaults to the first 50 rows.",
).annotate(Tool.Readonly, true);

export const RelationExport = operation(
  "mori.relation.export",
  "notebook",
  {
    execution_id: Schema.String,
    revision: Schema.String,
    path: Schema.String,
    columns: Schema.optionalKey(Schema.Array(Schema.Int)),
  },
  "Writes Parquet to `path` on this machine.",
);

export const ValueRead = operation(
  "mori.value.read",
  "notebook",
  {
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
  "Returns its current value as JSON. A table, such as an array of row objects, comes back as a page of rows.",
).annotate(Tool.Readonly, true);

export const NotebookRender = tool(
  "notebook_render",
  "Renders what a person sees of a cell's output, a frame, or the whole canvas, as a PNG image. Pass one of `cell`, `frame`, and `canvas: true`. A tall output comes in bands: render again from `next_offset`.",
  { ...target, ...RenderApi.Request.fields },
).annotate(Tool.Readonly, true);

export const SqlCatalog = operation(
  "mori.sql.catalog",
  "notebook",
  {
    relations: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Relations to read in full, by name with or without the schema. A read returns as many as fit and names the rest in `more`.",
      }),
    ),
  },
  "Read it before you write SQL. Lists each relation with its column names. Pass `relations` for their column types, constraints, view definitions, and the reference sql_catalog_query takes.",
).annotate(Tool.Readonly, true);

export const SqlCatalogQuery = operation(
  "mori.sql.catalog.query",
  "notebook",
  {
    reference: Schema.String,
    revision: Schema.String,
    query: Schema.optionalKey(Query),
  },
  "Takes a relation's reference and revision from sql_catalog. Defaults to the first 50 rows.",
).annotate(Tool.Readonly, true);

export const SqlPreview = operation(
  "mori.sql.preview",
  "notebook",
  { code: Schema.String },
  "Changes nothing in the notebook.",
).annotate(Tool.Readonly, true);

export const SqlSelection = operation(
  "mori.sql.selection",
  "notebook",
  { execution_id: Schema.String, revision: Schema.String, selection: ExportSelection },
  "Takes a result's `table` and a selection of its rows. Changes nothing in the notebook: run the returned `code` in a new cell to keep the query.",
).annotate(Tool.Readonly, true);

export const SqlSources = operation("mori.sql.sources", "project", {}).annotate(
  Tool.Readonly,
  true,
);

export const SqlJoin = operation("mori.sql.join", "project", {
  left: Schema.String,
  right: Schema.String,
});

export const FilesFormats = operation("mori.files.formats", "project", {}).annotate(
  Tool.Readonly,
  true,
);

export const FilesImport = operation(
  "mori.files.import",
  "project",
  {
    path: Schema.String.annotate({ description: "A data file on this machine." }),
    filename: Schema.optionalKey(
      Schema.String.annotate({ description: "Defaults to the file's name." }),
    ),
  },
  "Registers a notebook for the file, which files_formats says the project imports.",
);

export const NotebookExtensionsBreakpointsReplace = operation(
  "notebook.extensions.breakpoints.replace",
  "notebook",
  {
    cells: Schema.Record(Schema.String, Schema.Array(Schema.Number)).annotate({
      description: "One-based breakpoint line numbers by cell id or name.",
    }),
  },
  "Replaces the notebook's debugger breakpoints on a marimo host.",
);

export const NotebookExtensionsConfigurationSet = operation(
  "notebook.extensions.configuration.set",
  "notebook",
  {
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
  },
  "Updates writable configuration values on a marimo host.",
);

/** Every tool, in the order an agent meets them. */
export const toolkit = Toolkit.make(
  CatalogRead,
  GuideRead,
  NotebookRead,
  NotebookFollow,
  NotebookEdit,
  CanvasEdit,
  NotebookConfigure,
  NotebookExtensionsBreakpointsReplace,
  NotebookExtensionsConfigurationSet,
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
  SqlSelection,
  SqlSources,
  SqlJoin,
  FilesFormats,
  FilesImport,
);

/**
 * The client's own tools, which no one operation backs: those that read and follow
 * streams, and canvas_edit, which writes through a host operation or a file.
 */
export const conveniences: ReadonlySet<string> = new Set([
  CatalogRead.name,
  GuideRead.name,
  NotebookRead.name,
  NotebookFollow.name,
  NotebookRender.name,
  CanvasEdit.name,
]);

/** The operation each operation tool performs, by tool name. */
export const operations: ReadonlyMap<string, string> = new Map(
  [...contract.keys()].map((id) => [toolName(id), id]),
);

/**
 * Whether a client offers the tool `name` while its hosts advertise `advertised`: the
 * client's own tools always, and an operation's tool while the operation is advertised.
 */
export const offers = (name: string, advertised: ReadonlySet<string>) => {
  const operation = operations.get(name);
  return operation === undefined || advertised.has(operation);
};

const missing = [...operations.keys()].filter((name) => !(name in toolkit.tools));
if (missing.length > 0) {
  throw new Error(`The contract's operations ${missing.join(", ")} have no tool`);
}
