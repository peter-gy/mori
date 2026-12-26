/**
 * The agent toolkit: what each tool takes, and the operations each of its jobs asks for.
 *
 * A tool with several jobs takes one field tagged on `kind`, so a call does one thing
 * and cannot mix two. Each {@link variant} names the operations it needs, and that is
 * the only place they are written: a tool is {@link offers offered} while one of its
 * variants is permitted, a handler reaches a host only through the operations of its
 * variant, and the module fails to load when an operation of `ClientApi` has no variant.
 *
 * Hints hold for every variant of a tool, by one rule:
 *
 * - `Readonly`: no variant changes a notebook, a runtime, or a file.
 * - `Destructive`: a variant removes or replaces something that neither its reply nor
 *   another run gives back, such as a file's earlier content. An edit, a rename, and a
 *   live value are not, because the reply holds the `undo` that puts back what was
 *   there, or names the one thing it cannot, a secret its host masks.
 * - `Idempotent`: calling again with the same input changes nothing more.
 * - `OpenWorld`: a variant can run notebook code, which can reach anything.
 *
 * `mori mcp`, `mori agent`, and WebMCP in the browser serve the same {@link toolkit}.
 *
 * @module
 */
import { ClientApi } from "@mori/protocol";
import * as RenderApi from "@mori/render/Api";
import { Context, Effect, Option, Schema, Stream } from "effect";
import type { JsonSchema } from "effect";
import { AiError, Tool, Toolkit } from "effect/ai";
import { HttpApi, OpenApi } from "effect/http-api";
import * as Failure from "./Failure.ts";
import * as Inputs from "./Inputs.ts";
import type * as Operations from "./Operations.ts";

/** What a job asks of a host. */
export interface Access<Op extends Operations.Id = Operations.Id> {
  /** The job is permitted where one of these is, and everywhere when there are none. */
  readonly needs: ReadonlyArray<Op>;
  /** What the job may ask for besides, such as a run after an edit. */
  readonly uses: ReadonlyArray<Op>;
}

const access = <const Op extends Operations.Id = never>(
  needs: ReadonlyArray<Op> = [],
  uses: ReadonlyArray<Op> = [],
): Access<Op> => ({ needs, uses });

/** One job of a tool: a closed input tagged on `kind`, and what it asks of a host. */
const variant = <
  const Kind extends string,
  const Fields extends Schema.Struct.Fields,
  Op extends Operations.Id = never,
>(
  kind: Kind,
  description: string,
  fields: Fields,
  asks: Access<Op> = access(),
) =>
  Object.assign(
    Schema.Struct({ kind: Schema.Literal(kind), ...fields }).annotate({
      description,
      messageUnexpectedKey: `Unexpected key. \`${kind}\` takes ${["kind", ...Object.keys(fields)].join(", ")}`,
    }),
    asks,
  );

/** A variant of a tool, as the handlers look it up by `kind`. */
export interface Variant extends Access {
  readonly fields: { readonly kind: { readonly literal: string } };
}

/** The operations the variant `Kind` of a union declares. */
export type Declared<Member extends Variant, Kind extends string> = Extract<
  Member,
  { readonly fields: { readonly kind: { readonly literal: Kind } } }
>["needs" | "uses"][number];

/**
 * The variant of `union` that `input` is, with the operations it declares.
 */
export const jobOf = <Member extends Variant, const Kind extends string>(
  union: { readonly members: ReadonlyArray<Member> },
  input: { readonly kind: Kind },
): Access<Declared<Member, Kind>> => {
  const job = union.members.find((member) => member.fields.kind.literal === input.kind);
  return job ?? access();
};

type Kinds = ReadonlyArray<Pick<Variant, "fields">>;

const kinds = (members: Kinds) =>
  members.map((member) => member.fields.kind.literal).join(", ");

/** Says which kinds a missing field takes. */
const missing = (members: Kinds) => ({
  messageMissingKey: `Missing key. It takes one \`kind\` of ${kinds(members)}`,
});

/** One job of a tool, with its `kind` when the tool does several. */
type Job = Access & Partial<Variant>;

/** The jobs of a tool, for {@link offers} and {@link lacking}. */
const Jobs = Context.Reference<ReadonlyArray<Job>>("@mori/agent/Tools/Jobs", {
  defaultValue: () => [],
});

interface Hints {
  readonly title: string;
  readonly readonly?: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  readonly openWorld?: boolean;
}

const defineTool = <const Name extends string, Fields extends Schema.Struct.Fields>(
  name: Name,
  description: string,
  fields: Fields,
  jobs: ReadonlyArray<Job>,
  hints: Hints,
) =>
  Tool.make(name, {
    description,
    parameters: Schema.Struct(fields).annotate({
      messageUnexpectedKey: `Unexpected key. ${name} takes ${Object.keys(fields).join(", ")}`,
    }),
    success: Schema.Json,
    failure: Failure.Failure,
    failureMode: "return",
  })
    .annotate(Jobs, jobs)
    .annotate(Tool.Strict, true)
    .annotate(Tool.Title, hints.title)
    .annotate(Tool.Readonly, hints.readonly ?? false)
    .annotate(Tool.Destructive, hints.destructive ?? false)
    .annotate(Tool.Idempotent, hints.idempotent ?? hints.readonly ?? false)
    .annotate(Tool.OpenWorld, hints.openWorld ?? false);

/**
 * How every client decodes a call: an unknown field is an error, so a misplaced one is
 * never ignored.
 */
export const strict = { onExcessProperty: "error", errors: "all" } as const;

const text = (description: string) => Schema.String.annotate({ description });
const texts = (description: string) =>
  Schema.Array(Schema.String).annotate({ description });
const optional = Schema.optionalKey;

const host = Schema.String;
const target = { host, notebook: Schema.String };
const table = {
  execution_id: text("With `revision`, from a result's `table`."),
  revision: Schema.String,
};
const query = optional(Inputs.Query);
const decisions = optional(
  Schema.Record(Schema.String, Schema.String).annotate({
    description: "Option ids by decision id.",
  }),
);

/** What catalog lists. */
export const Listing = Schema.Union([
  variant(
    "hosts",
    "Hosts with their projects and notebooks.",
    {
      include_sources: optional(
        Schema.Boolean.annotate({
          description: "Add the SQL sources and file formats notebook_create takes.",
        }),
      ),
    },
    access([], ["mori.sql.sources", "mori.files.formats"]),
  ),
  variant("guide", "The shared rules, or everything for one host or notebook.", {
    notebook: optional(text("A notebook on `host`.")),
  }),
]);

/** Lists hosts, projects, notebooks, and data sources, or returns guides. */
export const Catalog = defineTool(
  "catalog",
  "Lists the running hosts and notebooks, or the guide to them. Start here.",
  {
    host: optional(text("Only this host.")),
    show: optional(Listing.annotate({ description: "Defaults to hosts." })),
  },
  Listing.members,
  { title: "List notebooks", readonly: true },
);

/** What notebook_read returns. */
export const View = Schema.Union([
  variant(
    "overview",
    "A line per cell, with the runtime, bindings, canvas, unread guidance, and a cursor.",
    {},
  ),
  variant("cells", "Cells with their code and full results, which an edit needs.", {
    cells: optional(
      texts("By id, name, or a variable they define. Defaults to every cell."),
    ),
  }),
  variant("changes", "What happened after a cursor.", {
    cursor: text("From an earlier result."),
    run: optional(text("Wait for this run and return its results.")),
    timeout_ms: optional(
      Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })).annotate({
        description: "Defaults to 10000.",
      }),
    ),
  }),
  variant(
    "output",
    "An output's whole text.",
    { output_id: text("From a result's `full_output`."), revision: Schema.String },
    access(["mori.output.read"]),
  ),
]);

/** Reads a notebook, some of its cells, its changes, or one whole output. */
export const NotebookRead = defineTool(
  "notebook_read",
  "Reads or follows a notebook.",
  {
    host: text("From catalog."),
    notebook: text("Its id, path, or name."),
    view: optional(View.annotate({ description: "Defaults to overview." })),
  },
  View.members,
  { title: "Read notebook", readonly: true },
);

/** What data_query reads. */
export const Source = Schema.Union([
  variant(
    "table",
    "Rows or a column profile of a result's table.",
    { ...table, query },
    access(["mori.relation.query"]),
  ),
  variant(
    "selection_sql",
    "The SQL that selects these rows of a result's table.",
    { ...table, selection: Inputs.Selection },
    access(["mori.sql.selection"]),
  ),
  variant(
    "variable",
    "A runtime variable as JSON, or as rows when it is a table.",
    {
      name: Schema.String,
      offset: optional(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
          description: "Defaults to 0.",
        }),
      ),
      limit: optional(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
          description: "Defaults to 50.",
        }),
      ),
    },
    access(["mori.value.read"]),
  ),
  variant(
    "schema",
    "The database's relations.",
    {
      relations: optional(texts("In full. Defaults to every name.")),
    },
    access(["mori.sql.catalog"]),
  ),
  variant(
    "relation",
    "Rows or a column profile of a database relation.",
    {
      reference: text("With `revision`, from `schema` with `relations`."),
      revision: Schema.String,
      query,
    },
    access(["mori.sql.catalog.query"]),
  ),
  variant(
    "input",
    "The value of a binding that gives a result. Changes nothing.",
    {
      cell: text("It shows the result."),
      target: Schema.Finite,
      binding: optional(Schema.String),
    },
    access(["mori.result.solve"]),
  ),
  variant(
    "draft",
    "What one read-only SQL query would show, without a cell.",
    { code: Schema.String },
    access(["mori.sql.preview"]),
  ),
]);

/** Queries tables, variables, database schemas, and SQL drafts. */
export const DataQuery = defineTool(
  "data_query",
  "Reads tables, variables, and the database.",
  { ...target, source: Source.annotateKey(missing(Source.members)) },
  Source.members,
  { title: "Query data", readonly: true },
);

/** Renders a cell's output, a frame, or the canvas. */
export const NotebookRender = defineTool(
  "notebook_render",
  "Draws what a person sees.",
  {
    ...target,
    show: RenderApi.Show.annotateKey(missing(RenderApi.Show.members)),
    ...RenderApi.options,
  },
  [],
  { title: "Render", readonly: true },
);

/**
 * What an edit expects to replace: an etag notebook_read shows, or what an `undo` holds.
 * The edit is refused once that changed, and it needs no recorded read. The tool's
 * description says so once.
 */
const base = optional(Schema.String);

/** What notebook_edit changes. */
export const Edit = Schema.Union([
  variant(
    "cells",
    "Changes cells, all or none. Read a cell's code before you replace or delete it.",
    {
      changes: Schema.Array(Inputs.Change).check(Schema.isMinLength(1)),
      run: optional(
        Schema.Boolean.annotate({
          description: "Then runs them, except manual ones.",
        }),
      ),
      try: optional(
        Schema.Boolean.annotate({
          description: "One cell, only if its new code works.",
        }),
      ),
    },
    access(["notebook.edit"], ["runtime.run", "runtime.start", "mori.cell.try"]),
  ),
  variant(
    "canvas",
    "Arranges cells and frames.",
    { patch: Inputs.Patch, base },
    // A host that keeps no app config for mori has its canvas in a file beside the
    // notebook, which changes only where the notebook may.
    access(["mori.notebook.configure", "notebook.edit"]),
  ),
  variant(
    "guide",
    "Replaces the notebook's guide for agents.",
    {
      text: Schema.NullOr(Schema.String).annotate({ description: "Null removes it." }),
      base,
    },
    access(["mori.notebook.configure"]),
  ),
  variant(
    "app_config",
    "Sets and removes other `app_config` keys.",
    {
      set: optional(Schema.Record(Schema.String, Schema.Json)),
      remove: optional(Schema.Array(Schema.String)),
      base,
    },
    access(["mori.notebook.configure"]),
  ),
  variant(
    "breakpoints",
    "Replaces the marimo debugger's breakpoints.",
    {
      lines: Schema.Record(
        Schema.String,
        Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      ).annotate({ description: "One-based lines by cell id or name." }),
      base,
    },
    access(["notebook.extensions.breakpoints.replace"]),
  ),
  variant(
    "host_config",
    "Changes a marimo host's configuration.",
    {
      source_id: text("From `config_sources`."),
      set: optional(
        Schema.Array(
          Schema.Struct({ path: Schema.Array(Schema.String), value: Schema.Json }),
        ),
      ),
      unset: optional(
        Schema.Array(Schema.Array(Schema.String)).annotate({
          description: "Paths to reset.",
        }),
      ),
      base,
    },
    access(["notebook.extensions.configuration.set"]),
  ),
]);

/** Edits cells, the canvas, or configuration. */
export const NotebookEdit = defineTool(
  "notebook_edit",
  "Makes one edit. Its `undo` puts back what it replaced, unless that changed since. `base` is the etag of what to replace.",
  { ...target, edit: Edit.annotateKey(missing(Edit.members)) },
  Edit.members,
  { title: "Edit notebook", openWorld: true },
);

/** What notebook_interact does. */
export const Interaction = Schema.Union([
  variant(
    "binding",
    "Sets a live value, starting the runtime if needed.",
    {
      id: text("From `bindings`."),
      value: Schema.Json,
      base,
    },
    access(["mori.binding.commit"], ["runtime.start", "runtime.run"]),
  ),
  variant(
    "input",
    "Answers a cell's input and returns its run.",
    { id: text("From `pending_inputs`."), value: Schema.String },
    access(["input.reply"]),
  ),
  variant(
    "message",
    "Messages everyone in the notebook.",
    {
      text: Schema.String,
      to: optional(text("Defaults to everyone.")),
    },
    access(["notebook.emit"]),
  ),
  variant(
    "event",
    "Publishes a custom event.",
    { type: text("A namespaced type."), data: optional(Schema.Json) },
    access(["notebook.emit"]),
  ),
]);

/** Sets live values, answers inputs, and talks to who is attached. */
export const NotebookInteract = defineTool(
  "notebook_interact",
  "Works with a live notebook without editing it.",
  { ...target, action: Interaction.annotateKey(missing(Interaction.members)) },
  Interaction.members,
  { title: "Interact", openWorld: true },
);

const running = access(["runtime.run"], ["runtime.start"]);
const executing = access(["runtime.execute"], ["runtime.start"]);
const saving = access(["notebook.save"]);
const deleting = access(["notebook.delete"]);
const exporting = access(["mori.relation.export"]);

/** What the tools with one job ask for. */
export const single = { running, executing, saving, deleting, exporting };

/** Runs cells. */
export const NotebookRun = defineTool(
  "notebook_run",
  "Runs cells and returns their results, starting the runtime if needed.",
  {
    ...target,
    cells: optional(
      Schema.Array(Schema.String).check(Schema.isMinLength(1)).annotate({
        description:
          "By id, name, or a variable they define. Defaults to every cell that needs a run, except manual ones.",
      }),
    ),
  },
  [running],
  { title: "Run cells", openWorld: true },
);

/** Evaluates code that is not in the notebook. */
export const NotebookExecute = defineTool(
  "notebook_execute",
  "Runs scratch code against the notebook's live values, without adding a cell.",
  { ...target, code: Schema.String },
  [executing],
  { title: "Run scratch code", openWorld: true },
);

/** What runtime_control does. */
export const Control = Schema.Union([
  variant(
    "start",
    "Starts a runtime and waits for it.",
    { decisions },
    access(["runtime.start"]),
  ),
  variant("stop", "Ends the runtime and its values.", {}, access(["runtime.stop"])),
  variant(
    "restart",
    "Replaces the runtime with a new one.",
    {},
    access(["runtime.restart"]),
  ),
  variant("interrupt", "Stops what is running.", {}, access(["runtime.interrupt"])),
  variant(
    "cancel",
    "Cancels one run.",
    { run_id: Schema.String },
    access(["runtime.cancel"]),
  ),
]);

/** Starts, stops, and interrupts a notebook's runtime. */
export const RuntimeControl = defineTool(
  "runtime_control",
  "Controls a notebook's runtime.",
  { ...target, action: Control.annotateKey(missing(Control.members)) },
  Control.members,
  { title: "Control runtime" },
);

/** Writes the document to the host's store. */
export const NotebookSave = defineTool(
  "notebook_save",
  "Writes the notebook to its file.",
  { ...target, decisions },
  [saving],
  { title: "Save notebook", destructive: true, idempotent: true },
);

/** What notebook_create starts from. */
export const Origin = Schema.Union([
  variant(
    "blank",
    "An empty notebook.",
    { path: text("Its path, or its name in a project without files.") },
    access(["notebook.create"]),
  ),
  variant(
    "join",
    "A SQL notebook over two data sources, read-only.",
    { left: text("A source from catalog."), right: Schema.String },
    access(["mori.sql.join"]),
  ),
  variant(
    "file",
    "A data file, imported into the project.",
    { path: text("On this machine, in a format catalog lists.") },
    access(["mori.files.import"]),
  ),
]);

/** Creates a notebook. */
export const NotebookCreate = defineTool(
  "notebook_create",
  "Creates a notebook in a project.",
  {
    host,
    project: optional(text("Defaults to the host's only project.")),
    from: Origin.annotateKey(missing(Origin.members)),
  },
  Origin.members,
  { title: "Create notebook" },
);

/** What notebook_manage does. */
export const Manage = Schema.Union([
  variant(
    "move",
    "Moves the notebook's file.",
    { path: text("In the project."), base },
    access(["notebook.update"]),
  ),
  variant(
    "rename",
    "Changes the name people see, not the file.",
    { name: Schema.String, base },
    access(["notebook.update"]),
  ),
  variant("open", "Shows it in the host's interface.", {}, access(["notebook.open"])),
]);

/** Moves, renames, or opens a notebook. */
export const NotebookManage = defineTool(
  "notebook_manage",
  "Moves, renames, or opens a notebook.",
  { ...target, action: Manage.annotateKey(missing(Manage.members)) },
  Manage.members,
  { title: "Manage notebook" },
);

/** Writes a result's table to a file. */
export const DataExport = defineTool(
  "data_export",
  "Writes a result's whole table to a Parquet file.",
  {
    ...target,
    ...table,
    path: text("On this machine."),
    columns: optional(
      Schema.Array(Schema.Finite).check(Schema.isMinLength(1)).annotate({
        description: "Zero-based ordinals. Defaults to every column.",
      }),
    ),
    overwrite: optional(
      Schema.Boolean.annotate({
        description: "Replaces an existing file.",
      }),
    ),
  },
  [exporting],
  { title: "Export table", destructive: true, idempotent: true },
);

/** Deletes a notebook. */
export const NotebookDelete = defineTool(
  "notebook_delete",
  "Deletes a notebook you have read, and its file, for good. Stop its runtime first.",
  {
    host,
    notebook: text("Its id, not a path."),
    base_etag: optional(text("notebook_read's `document.etag`.")),
  },
  [deleting],
  { title: "Delete notebook", destructive: true, idempotent: true },
);

/** Every tool, from discovery to deletion. */
export const toolkit = Toolkit.make(
  Catalog,
  NotebookRead,
  DataQuery,
  NotebookRender,
  NotebookEdit,
  NotebookInteract,
  NotebookRun,
  NotebookExecute,
  RuntimeControl,
  NotebookSave,
  NotebookCreate,
  NotebookManage,
  DataExport,
  NotebookDelete,
);

const tools: ReadonlyMap<string, Tool.Any> = new Map(Object.entries(toolkit.tools));

/** What a call answered, and whether it failed. */
export interface Outcome {
  readonly result: Schema.Json;
  readonly failed: boolean;
}

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

/**
 * Runs a call that `Toolkit.handle` started and answers its last result as JSON. Input
 * the tool does not take, which the toolkit reports in its own terms, becomes a
 * {@link Failure.Failure} like any other.
 */
export const settle = <T extends Tool.Any, E extends { readonly message: string }, R>(
  name: string,
  handling: Effect.Effect<Stream.Stream<Tool.HandlerResult<T>, E, R>, E, R>,
): Effect.Effect<Outcome, never, R> => {
  const mismatch = (detail: string): Outcome => ({
    result: Failure.local(
      "The input does not match the tool",
      detail,
      `Change the input of ${name} as the detail says and call it again.`,
    ),
    failed: true,
  });
  return handling.pipe(
    Effect.flatMap(Stream.runLast),
    Effect.map((last) =>
      Option.match(last, {
        onNone: () => mismatch("The tool answered nothing."),
        onSome: ({ encodedResult, isFailure, result }) =>
          AiError.isAiError(result)
            ? mismatch(result.reason.message)
            : {
                result: Option.getOrNull(decodeJson(encodedResult)),
                failed: isFailure,
              },
      }),
    ),
    Effect.catch((error) => Effect.succeed(mismatch(error.message))),
  );
};

/**
 * Asks whoever watches before a notebook is deleted, once the delete could go ahead. A
 * page asks the person. Without one, the agent's client asks before it calls the tool.
 */
export const Approval = Context.Reference<
  (target: {
    readonly host: string;
    readonly notebook: string;
  }) => Effect.Effect<boolean>
>("@mori/agent/Tools/Approval", {
  defaultValue: () => () => Effect.succeed(true),
});

/** What a tool takes, as the JSON Schema every client lists. */
export const inputSchema = (tool: Tool.Any): JsonSchema.JsonSchema => {
  const { schema, definitions } = Schema.toJsonSchemaDocument(
    tool.parametersSchema,
    strict,
  );
  return Object.keys(definitions).length === 0
    ? schema
    : { ...schema, $defs: definitions };
};

/** Whether `operations` permit a job. */
export const permits = ({ needs }: Access, operations: ReadonlySet<string>) =>
  needs.length === 0 || needs.some((id) => operations.has(id));

/**
 * Whether a client offers the tool `name` while its hosts or notebook permit
 * `operations`: one of its jobs is permitted, or it asks for no operation, as a page's
 * own tools do.
 */
export const offers = (name: string, operations: ReadonlySet<string>): boolean => {
  const tool = tools.get(name);
  const jobs = tool === undefined ? [] : Context.get(tool.annotations, Jobs);
  return jobs.length === 0 || jobs.some((job) => permits(job, operations));
};

/**
 * What a notebook that permits `operations` goes without: a tool, or the jobs of one, as
 * `data_query (draft)`. A notebook is created in a project, so notebook_create is left
 * out.
 */
export const lacking = (operations: ReadonlySet<string>): ReadonlyArray<string> =>
  [...tools].flatMap(([name, tool]) => {
    const jobs = Context.get(tool.annotations, Jobs);
    const missing = jobs.filter((job) => !permits(job, operations));
    if (missing.length === 0 || name === NotebookCreate.name) {
      return [];
    }
    return missing.length === jobs.length
      ? [name]
      : [
          `${name} (${missing.flatMap((job) => job.fields?.kind.literal ?? []).join(", ")})`,
        ];
  });

/** The ids of the contract's operations, except the event streams agents follow. */
export const contract: ReadonlySet<string> = (() => {
  const found = new Set<string>();
  HttpApi.reflect(ClientApi, {
    onGroup: () => {},
    onEndpoint: ({ endpoint }) => {
      const id = Context.getOption(endpoint.annotations, OpenApi.Identifier);
      if (Option.isSome(id) && !endpoint.path.endsWith("/events")) {
        found.add(id.value);
      }
    },
  });
  return found;
})();

const declared = new Set<string>(
  [...tools.values()]
    .flatMap((tool) => Context.get(tool.annotations, Jobs))
    .flatMap(({ needs, uses }) => [...needs, ...uses]),
);
const stray = [
  ...[...contract].filter((id) => !declared.has(id)),
  ...[...declared].filter((id) => !contract.has(id)),
];
if (stray.length > 0) {
  throw new Error(`The contract and the tools disagree on ${stray.join(", ")}`);
}
