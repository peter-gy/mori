/**
 * The live state of one notebook, shaped for views.
 *
 * A {@link Snapshot} is what every custom client reads. {@link fromState} folds a
 * `@mori/clients` notebook session state into it: cells in document order with their
 * place in the computation graph, the freshness of their latest result and what that
 * result produced, recent runs with their executions, variables with revisions, the
 * runtime, who is attached, and recent custom events. Timestamps are epoch
 * milliseconds. The snapshot is plain data described by Schemas, so components keep
 * it as a query result and tests build one by hand.
 *
 * @example
 * ```ts
 * import * as Snapshot from "@mori/view/Snapshot";
 *
 * const snapshot = Snapshot.fromState(session.state);
 * const stale = Snapshot.stale(snapshot).map((cell) => cell.label);
 * ```
 *
 * @module
 */
import { Binding as ProtocolBinding } from "@mori/protocol/Bindings";
import { Links } from "@mori/protocol/Composite";
import * as Marker from "@mori/protocol/Marker";
import { Relation } from "@mori/protocol/Relations";
import { Exchange } from "@mori/protocol/Http";
import { OutputPreview } from "@mori/protocol/Output";
import { Results } from "@mori/protocol/Results";
import type { CellOutput, InputOutput, OutputOutput } from "@mori/protocol/Schemas";
import { Schemas } from "@mori/protocol/Schemas";
import * as Syntax from "@mori/protocol/Syntax";
import type * as EditPlan from "@mori/clients/Edit";
import * as Events from "@mori/clients/Events";
import * as Freshness from "@mori/clients/Freshness";
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import * as Graph from "@mori/clients/Graph";
import * as Stale from "@mori/clients/Stale";
import * as Session from "@mori/clients/Session";
import { DateTime, Option, Schema } from "effect";
import { Attachment, Runtime } from "@mori/clients/Catalog";
import { share } from "./internal/share.ts";

export { Attachment, Runtime } from "@mori/clients/Catalog";

/**
 * What the views show of a cell's latest result: its freshness by the protocol's rules,
 * with a failed, skipped or cancelled run told apart. Whether the live runtime holds the
 * result's values is the cell's separate `residency`.
 */
export const Status = Schema.Literals([
  "unexecuted",
  "queued",
  "running",
  "current",
  "outdated",
  "failed",
  "skipped",
  "cancelled",
]);
export type Status = typeof Status.Type;

/** Why an outdated result no longer describes the notebook, in the protocol's order. */
export const Reason = Schema.Literals(["replaced", "updated", "edited"]);
export type Reason = typeof Reason.Type;

/**
 * Where a completed result's values live: in the notebook's live runtime, in one that
 * has ended, or in an earlier session the host restored without a runtime.
 */
export const Residency = Schema.Literals(["live", "ended", "restored"]);
export type Residency = typeof Residency.Type;

/** Rendered data with its media type, such as `text/html` or `image/png` in base64. */
export const Media = Schema.Struct({
  mimetype: Schema.String,
  data: Schema.String,
  preview: Schema.optional(OutputPreview),
  relation: Schema.optional(Relation),
  /** The HTTP request and response behind the output, when an HTTP cell made it. */
  exchange: Schema.optional(Exchange),
  /** What the output shows as data, and the inputs that lead there, when the host says. */
  results: Schema.optional(Results),
});
export type Media = typeof Media.Type;

/** One entry an execution wrote to its console, in `seq` order. */
export const ConsoleEntry = Schema.Struct({
  id: Schema.String,
  /** Its place in the execution's console, shared with the execution's inputs. */
  seq: Schema.Number,
  stream: Schema.Literals(["stdout", "stderr", "media"]),
  text: Schema.String,
  media: Schema.NullOr(Media),
});
export type ConsoleEntry = typeof ConsoleEntry.Type;

/**
 * A line of text an execution asked for, such as Python's `input()`.
 *
 * A pending input waits until a client answers it with `Notebook.Reply`. The host never
 * sends the answer back, only that it accepted one.
 */
export const Input = Schema.Struct({
  id: Schema.String,
  /** Its place in the execution's console, shared with the console entries. */
  seq: Schema.Number,
  prompt: Schema.String,
  /** Whether the answer must be obscured while it is typed. */
  password: Schema.Boolean,
  status: Schema.Literals(["pending", "answered", "cancelled"]),
});
export type Input = typeof Input.Type;

const inputOf = (input: InputOutput): Input => ({
  id: input.id,
  seq: input.seq,
  prompt: input.prompt,
  password: input.password,
  status: input.status,
});

/** A cell's settings, which an edit of its source carries over. */
export const CellConfig = Schema.Struct({
  /** The column the cell sits in, or null for the first. */
  column: Schema.NullOr(Schema.Number),
  disabled: Schema.Boolean,
  hideCode: Schema.Boolean,
  expandOutput: Schema.Boolean,
});
export type CellConfig = typeof CellConfig.Type;

/** The error a failed execution raised. */
export const CellError = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type CellError = typeof CellError.Type;

/** A literal the source sets that a client may rewrite in place, as the host declares it. */
export const Parameter = Schema.toEncoded(Syntax.Parameter);
export type Parameter = typeof Parameter.Type;

/** A number literal, which a nudge control steps. */
export type NumberLiteral = Extract<Parameter["literal"], { readonly kind: "number" }>;

/** A parameter whose literal is a number. */
export type NumberParameter = Parameter & { readonly literal: NumberLiteral };

/** The SQL a cell evaluates, as the host declares it. */
export const Embedded = Schema.toEncoded(Syntax.Embedded);
export type Embedded = typeof Embedded.Type;

/** A cell, its place in the graph, and its latest result. */
export const Cell = Schema.Struct({
  id: Schema.String,
  /** The cell's position in the document order. */
  index: Schema.Number,
  name: Schema.String,
  /** The source, or null when the host withholds it. */
  code: Schema.NullOr(Schema.String),
  /**
   * The engine the cell belongs to, such as `sql`, as the host published it. Null when the
   * host names none, as for a marker it does not know or a stock marimo notebook. A view
   * says which engine a cell has only in a composite document.
   */
  engine: Schema.NullOr(Schema.String),
  config: CellConfig,
  /** Names the cell's code, name and settings, so a change taken back brings it back. */
  etag: Schema.String,
  /** The document version that last changed the cell. */
  version: Schema.Number,
  /** The cell's name, its definitions, its visible first line, or its document position. */
  label: Schema.String,
  defs: Schema.Array(Schema.String),
  refs: Schema.Array(Schema.String),
  parents: Schema.Array(Schema.String),
  children: Schema.Array(Schema.String),
  /** How many dependency layers lie between this cell and a root. */
  layer: Schema.Number,
  cyclic: Schema.Boolean,
  diagnostics: Schema.Array(Schema.toEncoded(Schemas.CellDiagnostic)),
  status: Status,
  /** Set while the result is outdated by the protocol's freshness rules. */
  reason: Schema.NullOr(Reason),
  /** Where the latest completed result's values live, or null before one completes. */
  residency: Schema.NullOr(Residency),
  /** Whether a run would change the cell, as `@mori/clients/Stale` decides. */
  needsRun: Schema.Boolean,
  /** A sentence naming what made the result outdated, or why it was skipped or cancelled. */
  detail: Schema.NullOr(Schema.String),
  /** How the latest execution ended when a newer host names a kind of its own, or null. */
  ended: Schema.NullOr(Schema.String),
  /** The latest execution, or null before the cell ran. */
  execution: Schema.NullOr(Schema.String),
  /** The current output, or the preceding result while the host retains it during a rerun. */
  output: Schema.NullOr(Media),
  /** The latest execution's console, or the preceding result's until a rerun writes one. */
  console: Schema.Array(ConsoleEntry),
  /** The inputs the latest execution asked for, in `seq` order. */
  inputs: Schema.Array(Input),
  /** The latest execution's error, or the preceding result's while a rerun is pending. */
  error: Schema.NullOr(CellError),
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
  /** The language to edit and highlight the code in, as an LSP language identifier. */
  language: Schema.String,
  /** The literals the source sets that a client may rewrite in place. */
  parameters: Schema.Array(Parameter),
  /** The SQL the cell evaluates, or null when it has none. */
  sql: Schema.NullOr(Embedded),
  /**
   * Whether the cell runs only when a run names it, because running it changes
   * something outside the notebook, such as an HTTP POST.
   */
  manual: Schema.Boolean,
  /** Whether a run can be taken back, so that code may run while someone types it. */
  reversible: Schema.optionalKey(Schema.Boolean),
  /**
   * The manual cell that has to run before this one can, or null. Run stale leaves
   * the cell out until then, and it keeps its result.
   */
  waitsFor: Schema.NullOr(Schema.String),
  /** Whether Run stale runs the cell, as `@mori/clients/Stale` decides. */
  stale: Schema.Boolean,
});
export type Cell = typeof Cell.Type;

/** A dependency from the cell that defines names to the cell that reads them. */
export const Edge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  names: Schema.Array(Schema.String),
  cyclic: Schema.Boolean,
});
export type Edge = typeof Edge.Type;

/** Where a run or an execution is in its lifecycle. */
export const Progress = Schema.Literals(["queued", "running", "completed"]);
export type Progress = typeof Progress.Type;

/** The producer execution and update count a recorded input read. */
export const Revision = Schema.Struct({
  execution: Schema.String,
  update: Schema.Number,
});
export type Revision = typeof Revision.Type;

/** A name an execution looked up and the revision it read, if it was bound. */
export const Read = Schema.Struct({
  name: Schema.String,
  revision: Schema.NullOr(Revision),
});
export type Read = typeof Read.Type;

/** One cell evaluation or scratch computation. */
export const Execution = Schema.Struct({
  id: Schema.String,
  cell: Schema.NullOr(Schema.String),
  run: Schema.NullOr(Schema.String),
  /**
   * The engine that evaluated it: its segment's engine on a composite host, otherwise
   * the executed source's marker, or null when neither is known.
   */
  engine: Schema.NullOr(Schema.String),
  /** The host's recorded reads, or null until the execution completes. */
  reads: Schema.NullOr(Schema.Array(Read)),
  status: Progress,
  /**
   * `succeeded`, `failed`, `cancelled`, `skipped`, or a kind that a newer host names.
   * Null until the execution completes.
   */
  outcome: Schema.NullOr(Schema.String),
  createdAt: Schema.NullOr(Schema.Number),
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
  /** Media and error for a scratch execution, while the host retains them. */
  scratch: Schema.optionalKey(
    Schema.Struct({
      output: Schema.NullOr(Media),
      error: Schema.NullOr(CellError),
    }),
  ),
});
export type Execution = typeof Execution.Type;

/** A value one engine segment read from another engine or a link. */
export const Transfer = Schema.Struct({
  name: Schema.String,
  /** The composite revision the transferred bytes hold. */
  revision: Revision,
  digest: Schema.String,
  encoding: Schema.Literals(["json", "arrow"]),
  bytes: Schema.Number,
  /** How long the producer's export took, or null when the host did not measure it. */
  captureMs: Schema.NullOr(Schema.Number),
  /** How long the consuming engine took to load the bytes, or null until it did. */
  materializeMs: Schema.NullOr(Schema.Number),
});
export type Transfer = typeof Transfer.Type;

/** Where a segment is, as its own executions tell: waiting, running, or ended. */
export const SegmentState = Schema.Union([
  Schema.Struct({ status: Schema.Literal("queued") }),
  Schema.Struct({
    status: Schema.Literal("running"),
    /** When its first execution started. */
    startedAt: Schema.Number,
  }),
  Schema.Struct({
    status: Schema.Literal("completed"),
    /** When its first execution started, or null when none did. */
    startedAt: Schema.NullOr(Schema.Number),
    /** When its last execution ended, or null when later runs replaced them all. */
    completedAt: Schema.NullOr(Schema.Number),
    /** Null when later runs replaced an execution that could have decided it. */
    outcome: Schema.NullOr(Schema.Literals(["succeeded", "failed", "cancelled"])),
  }),
]);
export type SegmentState = typeof SegmentState.Type;

/** A stretch of a composite run that one engine evaluated. */
export const Segment = Schema.Struct({
  id: Schema.String,
  /** `sql`, `js`, `link`, `md`, or another kind, or null for cells nothing evaluated. */
  engine: Schema.NullOr(Schema.String),
  /** The public executions the segment evaluated, in plan order. */
  executions: Schema.Array(Schema.String),
  state: SegmentState,
  inputs: Schema.Array(Transfer),
});
export type Segment = typeof Segment.Type;

/** A cycle of work and the executions it caused. */
export const Run = Schema.Struct({
  id: Schema.String,
  /** `cells`, `code`, `runtime`, or a kind that a newer host names. */
  origin: Schema.String,
  /** The cells a `cells` run was asked to run. */
  cells: Schema.Array(Schema.String),
  status: Progress,
  outcome: Schema.NullOr(Schema.Literals(["succeeded", "failed", "cancelled"])),
  /** Why the host could not finish the run. */
  message: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
  /** Execution ids in the order the runtime scheduled them. */
  executions: Schema.Array(Schema.String),
  /** A composite run's engine segments in plan order, empty for other hosts. */
  segments: Schema.Array(Segment),
  /** The keys of the requests that made or joined it, as far as the stream named them. */
  requests: Schema.Array(Schema.String),
});
export type Run = typeof Run.Type;

/** A name a cell bound, with the revision readers recorded. */
export const Variable = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  cell: Schema.NullOr(Schema.String),
  execution: Schema.String,
  /** Changes whenever the binding changes: the binding execution and its update count. */
  revision: Schema.String,
  update: Schema.Number,
  type: Schema.NullOr(Schema.String),
  preview: Schema.NullOr(Schema.String),
});
export type Variable = typeof Variable.Type;

/** A custom event a client published on the notebook stream. */
export const CustomEvent = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  time: Schema.Number,
  /** The event's data as JSON text. */
  data: Schema.String,
});
export type CustomEvent = typeof CustomEvent.Type;

/** The notebook's document identity, for edit preconditions. */
export const Document = Schema.Struct({
  /** Names the document's content, so a change taken back brings it back. */
  etag: Schema.String,
  /** Counts the document's revisions, which tells whether the page shows an edit yet. */
  version: Schema.Number,
  /** The complete cell order covered by `orderEtag`, including cells still arriving on the stream. */
  order: Schema.Array(Schema.String),
  orderEtag: Schema.String,
  /** The etag of the document that last reached storage, or null before any did. */
  savedEtag: Schema.NullOr(Schema.String),
  /** Whether the current document has reached storage. */
  saved: Schema.Boolean,
});
export type Document = typeof Document.Type;

/** A declared runtime input and the revision a client can commit against. */
export const Binding = Schema.toEncoded(ProtocolBinding);
export type Binding = typeof Binding.Type;

/** Everything a view reads about one notebook. */
export const Snapshot = Schema.Struct({
  /** `live` once the stream has sent its snapshot and is following changes. */
  phase: Schema.Literals(["snapshot", "replay", "live"]),
  connection: Schema.Literals(["connecting", "connected", "closed"]),
  name: Schema.NullOr(Schema.String),
  path: Schema.NullOr(Schema.String),
  /** The operations the notebook permits this client, such as `runtime.run`. */
  operations: Schema.Array(Schema.String),
  document: Schema.NullOr(Document),
  /** The etag of the document's app config, the precondition for configuring it. */
  appConfigEtag: Schema.NullOr(Schema.String),
  /** The canvas the notebook keeps in `app_config["mori.canvas"]`, shared by every client. */
  canvas: Canvas.Canvas,
  /** The notebook's guidance for agents, from `app_config["mori.guide"]`. */
  guide: Schema.NullOr(Schema.String),
  /** Whether each cell names an engine of its own. */
  composite: Schema.Boolean,
  /** The engine that runs every cell, or null in a composite document or when unknown. */
  engine: Schema.NullOr(Schema.String),
  /** The language of a new cell and of scratch code, as an LSP language identifier. */
  language: Schema.String,
  /** Source notebooks and sampled revisions, keyed by link cell id. */
  links: Schema.toEncoded(Links.fields.links),
  bindings: Schema.Array(Binding),
  /** Every live execution waiting for text, including scratch executions without a cell. */
  prompts: Schema.Array(
    Schema.Struct({ input: Input, cell: Schema.NullOr(Schema.String) }),
  ),
  cells: Schema.Array(Cell),
  edges: Schema.Array(Edge),
  /** The 50 most recent runs, newest first. */
  runs: Schema.Array(Run),
  /** The runs' executions, the latest cell executions, and known executions those results read. */
  executions: Schema.Array(Execution),
  variables: Schema.Array(Variable),
  attachments: Schema.Array(Attachment),
  runtime: Schema.NullOr(Runtime),
  /** The 30 most recent custom events, newest first. */
  custom: Schema.Array(CustomEvent),
});
export type Snapshot = typeof Snapshot.Type;

/** Whether a cell can be run now or after starting the notebook's runtime. */
export function canRun(snapshot: Snapshot): boolean {
  return (
    snapshot.operations.includes("runtime.run") &&
    (snapshot.runtime?.status === "ready" ||
      ((snapshot.runtime === null || snapshot.runtime.status === "ended") &&
        snapshot.operations.includes("runtime.start")))
  );
}

/** Whether the ready runtime accepts commits to its declared bindings. */
export function canCommitBinding(snapshot: Snapshot): boolean {
  return (
    snapshot.runtime?.status === "ready" &&
    snapshot.operations.includes("mori.binding.commit")
  );
}

const none: ReadonlyArray<Binding> = [];

/** The live values that lead to what a cell shows, whose results can then be moved. */
export const inputsOf = (
  { operations, bindings }: Pick<Snapshot, "operations" | "bindings">,
  { output }: Pick<Cell, "output">,
): ReadonlyArray<Binding> => {
  const inputs = output?.results?.inputs ?? [];

  return inputs.length === 0 || !operations.includes("mori.result.solve")
    ? none
    : bindings.filter(({ id }) => inputs.includes(id));
};

/** Whether the notebook permits clients to answer its pending prompts. */
export function canReply(snapshot: Snapshot): boolean {
  return (
    snapshot.runtime?.status === "ready" && snapshot.operations.includes("input.reply")
  );
}

/** A snapshot of a notebook the stream has not described yet. */
export const empty: Snapshot = {
  phase: "snapshot",
  connection: "connecting",
  name: null,
  path: null,
  operations: [],
  document: null,
  appConfigEtag: null,
  canvas: Canvas.empty,
  guide: null,
  composite: false,
  engine: null,
  language: MarimoSyntax.language,
  links: {},
  bindings: [],
  prompts: [],
  cells: [],
  edges: [],
  runs: [],
  executions: [],
  variables: [],
  attachments: [],
  runtime: null,
  custom: [],
};

const millis = (iso: string | null | undefined): number | null =>
  iso === null || iso === undefined
    ? null
    : DateTime.make(iso).pipe(Option.map(DateTime.toEpochMillis), Option.getOrNull);

/** The code of a new cell that runs `body` in the engine of the cell `beside`. */
export const codeBeside = (
  { cells, composite }: Pick<Snapshot, "cells" | "composite">,
  beside: string | null,
  body: string,
) => {
  const engine = composite
    ? (cells.find(({ id }) => id === beside)?.engine ?? null)
    : null;

  return engine === null ? body : Marker.write(engine, body);
};

/**
 * The code with one parameter's literal replaced by `value`, or undefined when the
 * parameter no longer lies in the code or the value does not fit its kind.
 */
export const withParameter = (
  code: string,
  parameter: Parameter,
  value: Parameter["literal"]["value"],
): string | undefined => Syntax.rewrite(code, parameter, value);

/**
 * The code around a cell's SQL in its accepted source, which locates the SQL in a draft
 * that keeps that code.
 */
export const SqlFrame = Schema.Struct({
  head: Schema.String,
  tail: Schema.String,
  quoted: Schema.NullOr(Schema.toEncoded(Syntax.Quoted)),
});
export type SqlFrame = typeof SqlFrame.Type;

/** A value read from a part of a snapshot, computed once for that part. */
const memo = <K extends object, V>(compute: (key: K) => V) => {
  const known = new WeakMap<K, { readonly value: V }>();
  return (key: K): V => {
    let found = known.get(key);
    if (found === undefined) {
      found = { value: compute(key) };
      known.set(key, found);
    }
    return found.value;
  };
};

/** The frame of a cell's SQL, or undefined when the cell has none. */
export const sqlFrame: (cell: Cell) => SqlFrame | undefined = memo(({ code, sql }) => {
  const at = code === null || sql === null ? undefined : Syntax.span(code, sql.range);

  return at === undefined || code === null || sql === null
    ? undefined
    : { head: code.slice(0, at.start), tail: code.slice(at.end), quoted: sql.quoted };
});

/**
 * Where the SQL lies in `code`, the accepted source or a draft of it, or undefined when
 * the draft changed the code around the SQL.
 */
export function sqlSpan(
  frame: SqlFrame,
  code: string,
): { readonly start: number; readonly end: number } | undefined {
  const { head, tail } = frame;

  return code.length >= head.length + tail.length &&
    code.startsWith(head) &&
    code.endsWith(tail)
    ? { start: head.length, end: code.length - tail.length }
    : undefined;
}

/**
 * A tenth of an integer, so `customers = 400` moves by 40. Past 1000 the value is more
 * likely an identity, such as a year, than a quantity, and moves by one.
 */
const tenth = (size: number) => (size > 1000 ? 1 : Math.max(1, Math.round(size * 0.1)));

/**
 * The value one step away from a parameter's, for a nudge control.
 *
 * Direction `1` always raises the value and `-1` lowers it, whatever its sign. A
 * number moves by a tenth of its magnitude, and a float keeps four digits. Below 100,
 * where rounding a tenth shows, a step back undoes the step that led there.
 */
export function step(parameter: NumberLiteral, direction: 1 | -1): number {
  if (parameter.integer) {
    const magnitude = Math.abs(parameter.value);
    const around = Math.floor(magnitude / 1.1);
    // A smaller number's tenth can be smaller, so 14 goes up to 15 and 15 back to 14.
    const from =
      parameter.value * direction < 0 && magnitude < 100
        ? [around + 1, around, around - 1].find(
            (size) => size >= 0 && size + tenth(size) === magnitude,
          )
        : undefined;
    const delta = from === undefined ? tenth(magnitude) : magnitude - from;

    const next = parameter.value + direction * delta;
    return Number.isSafeInteger(next) ? next : parameter.value;
  }

  if (parameter.value === 0) {
    return direction * 0.1;
  }

  // Growing the magnitude raises a positive value and lowers a negative one.
  const grow = parameter.value > 0 === (direction === 1);

  const stepped = grow ? parameter.value * 1.1 : parameter.value / 1.1;
  return Number.isFinite(stepped) ? Number(stepped.toPrecision(4)) : parameter.value;
}

// Lines that only open or close a Markdown string, such as `mo.md(r"""` or `"""`.
const wrapper = /^(?:[\w.]+\()?[rf]*(?:"""|'''|`)?\)?;?$/;

const firstLine = (code: string) =>
  code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !wrapper.test(line))
    .map((line) =>
      line
        .replace(/^[\w.]*\(?[rf]*(?:"""|`)/, "")
        .replace(/^(?:#+|\/\/)\s*/, "")
        .trim(),
    )
    .find((line) => line !== "") ?? "";

function labelOf(
  cell: CellOutput,
  defs: ReadonlyArray<string>,
  index: number,
  composite: boolean,
) {
  const { name, code } = cell;
  if (name !== "_" && name !== "") {
    return name;
  }
  const visible = defs.filter((def) => !def.startsWith("_"));

  if (visible.length > 0) {
    return visible.join(", ");
  }
  if (cell.config.hide_code || code === null) {
    return `Cell ${index + 1}`;
  }
  const marker = composite ? Marker.line(code) : null;
  const line = firstLine(marker === null ? code : code.slice(marker.length));

  return line === "" ? "empty cell" : line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

type ExecutionOutput =
  Session.NotebookState["executions"] extends ReadonlyMap<string, infer E> ? E : never;

function executionOf(execution: ExecutionOutput, engine: string | null): Execution {
  const { state } = execution;

  return {
    id: execution.id,
    cell: execution.cell_id,
    run: execution.run_id,
    engine,
    reads:
      state.status === "completed"
        ? Object.entries(state.depends_on).map(([name, revision]) => ({
            name,
            revision:
              revision === null
                ? null
                : {
                    execution: revision.execution_id,
                    update: revision.update,
                  },
          }))
        : null,
    status: state.status,
    outcome: state.status === "completed" ? Events.kindOf(state.outcome) : null,
    createdAt: millis(execution.created_at),
    startedAt: state.status === "queued" ? null : millis(state.started_at),
    completedAt: state.status === "completed" ? millis(state.completed_at) : null,
  };
}

/**
 * Why a skipped cell did not run: the cell that failed upstream and its error, or the
 * host's reason when no upstream cell failed. The host names the cause first among the
 * cells it relates, and without one the nearest failed cell upstream is the cause.
 */
function skippedBecause(
  cell: Cell,
  cells: ReadonlyArray<Cell>,
  cause: string | undefined,
): string {
  const byId = new Map(cells.map((candidate) => [candidate.id, candidate]));
  const seen = new Set<string>();
  const next = cause === undefined ? [...cell.parents] : [cause, ...cell.parents];
  for (let id = next.shift(); id !== undefined; id = next.shift()) {
    const parent = byId.get(id);
    if (parent === undefined || seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (parent.error !== null) {
      const error =
        parent.error.name === null
          ? parent.error.message
          : `${parent.error.name}: ${parent.error.message}`;
      return `${parent.label} failed upstream with ${error}`;
    }
    next.push(...parent.parents);
  }
  return cell.detail ?? "A cell it reads from did not complete";
}

function statusOf(freshness: Freshness.Freshness | undefined): Status {
  if (freshness === undefined) {
    return "unexecuted";
  }

  if (freshness.status === "current" && freshness.outcome === "skipped") {
    return "skipped";
  }
  if (Freshness.isCancelled(freshness)) {
    return "cancelled";
  }
  return Freshness.isFailed(freshness) && freshness.status === "current"
    ? "failed"
    : freshness.status;
}

function byExecution<T extends { readonly execution_id: string }>(
  map: ReadonlyMap<string, T>,
): ReadonlyMap<string, ReadonlyArray<T>> {
  const grouped = new Map<string, Array<T>>();

  for (const item of map.values()) {
    const list = grouped.get(item.execution_id);

    if (list) {
      list.push(item);
    } else {
      grouped.set(item.execution_id, [item]);
    }
  }

  return grouped;
}

type State = Session.NotebookState;

// Initialize collation when the views load so the first run pays only for sorting.
const compareText = new Intl.Collator().compare;

function memoizeLast<Args extends ReadonlyArray<unknown>, Value>(
  compute: (...args: Args) => Value,
) {
  let last: { args: Args; value: Value } | undefined;
  return (...args: Args): Value => {
    if (last && args.every((arg, index) => arg === last?.args[index])) {
      return last.value;
    }
    const value = compute(...args);
    last = { args, value };
    return value;
  };
}

function topology(
  cells: State["cells"],
  document: State["document"],
  analysis: State["analysis"],
) {
  const ordered = Session.cells({ cells, document });
  const graph = Graph.build(
    ordered.map((cell) => cell.id),
    analysis,
  );
  return {
    ordered,
    nodes: new Map(graph.nodes.map((node) => [node.id, node])),
    edges: graph.edges,
  };
}

type SegmentOutput =
  Session.NotebookState["segments"] extends ReadonlyMap<string, infer S> ? S : never;
type RunOutput =
  Session.NotebookState["runs"] extends ReadonlyMap<string, infer R> ? R : never;

/**
 * Where a segment of `run` is, by the rules of a run's outcome over its own executions.
 *
 * The host keeps only the latest execution of a cell, so some of an earlier run's can be
 * gone. They all ended, and in a run that succeeded none of them failed.
 */
function segmentState(
  { execution_ids: ids }: SegmentOutput,
  run: RunOutput,
  items: State["executions"],
): SegmentState {
  const states = ids.flatMap((id) => items.get(id)?.state ?? []);
  const starts = states.flatMap((state) =>
    state.status === "queued" ? [] : (millis(state.started_at) ?? []),
  );
  const startedAt = starts.length === 0 ? null : Math.min(...starts);
  const ended = states.filter((state) => state.status === "completed");

  if (ended.length < states.length) {
    return startedAt === null ? { status: "queued" } : { status: "running", startedAt };
  }
  const ends = ended.flatMap((state) => millis(state.completed_at) ?? []);
  const kinds = new Set(ended.map(({ outcome }) => Events.kindOf(outcome)));
  const succeeded =
    ended.length === ids.length ||
    (run.state.status === "completed" && run.state.outcome.kind === "succeeded");

  return {
    status: "completed",
    startedAt,
    completedAt: ends.length === 0 ? null : Math.max(...ends),
    outcome: kinds.has("cancelled")
      ? "cancelled"
      : kinds.has("failed")
        ? "failed"
        : succeeded
          ? "succeeded"
          : null,
  };
}

function segmentOf(segment: SegmentOutput, state: SegmentState): Segment {
  return {
    id: segment.id,
    engine: segment.engine,
    executions: segment.execution_ids,
    state,
    inputs: segment.inputs.map((input) => ({
      name: input.name,
      revision: {
        execution: input.revision.execution_id,
        update: input.revision.update,
      },
      digest: input.digest,
      encoding: input.encoding,
      bytes: input.bytes,
      captureMs: input.capture_ms,
      materializeMs: input.materialize_ms,
    })),
  };
}

function projectHistory(
  runItems: State["runs"],
  requests: State["requests"],
  segmentItems: State["segments"],
  items: State["executions"],
  latest: ReadonlyMap<string, ExecutionOutput>,
  cells: State["cells"],
  engines: ReadonlyMap<string, string | null>,
  observed: ReadonlyMap<string, Execution>,
) {
  const executionsByRun = new Map<string, Array<ExecutionOutput>>();

  for (const execution of items.values()) {
    if (execution.run_id === null) {
      continue;
    }
    const list = executionsByRun.get(execution.run_id);

    if (list) {
      list.push(execution);
    } else {
      executionsByRun.set(execution.run_id, [execution]);
    }
  }

  const segmentsByRun = new Map<string, Array<SegmentOutput>>();

  for (const segment of segmentItems.values()) {
    const list = segmentsByRun.get(segment.run_id);

    if (list) {
      list.push(segment);
    } else {
      segmentsByRun.set(segment.run_id, [segment]);
    }
  }

  const requestsByRun = Map.groupBy(requests.keys(), (key) => requests.get(key));

  /** The engine each execution's segment ran it in. */
  const evaluatedBy = new Map<string, string | null>();

  const runs = [...runItems.values()]
    .map((run): Run => {
      const { state: progress, origin } = run;
      const executions = [...(executionsByRun.get(run.id) ?? [])].sort((a, b) =>
        compareText(a.created_at ?? "", b.created_at ?? ""),
      );
      const order = new Map(
        executions.map((execution, index) => [execution.id, index]),
      );
      // A plan publishes its executions in plan order, so a segment's place is that of
      // its first execution.
      const placeOf = (segment: SegmentOutput) =>
        Math.min(
          Infinity,
          ...segment.execution_ids.map((id) => order.get(id) ?? Infinity),
        );
      const segments = [...(segmentsByRun.get(run.id) ?? [])]
        .sort((a, b) => placeOf(a) - placeOf(b))
        .map((segment) => segmentOf(segment, segmentState(segment, run, items)));

      for (const segment of segments) {
        for (const id of segment.executions) {
          evaluatedBy.set(id, segment.engine);
        }
      }

      return {
        id: run.id,
        origin: Events.kindOf(origin),
        cells: origin.kind === "cells" ? origin.cell_ids : [],
        status: progress.status,
        outcome: progress.status === "completed" ? progress.outcome.kind : null,
        message:
          progress.status === "completed" && progress.outcome.kind === "failed"
            ? progress.outcome.message
            : null,
        createdAt: millis(run.created_at) ?? 0,
        startedAt: progress.status === "queued" ? null : millis(progress.started_at),
        completedAt:
          progress.status === "completed" ? millis(progress.completed_at) : null,
        executions: executions.map((execution) => execution.id),
        segments,
        requests: requestsByRun.get(run.id) ?? [],
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 50);

  const pending: Array<string> = [
    ...runs.flatMap((run) => run.executions),
    ...[...latest.values()].map((execution) => execution.id),
  ];
  const seen = new Set<string>();
  const executions = new Map<string, Execution>();

  // The host can retire a producer while another result still names its revision.
  // Keep the observed record only while a retained result can reach it.
  for (const id of pending) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const item = items.get(id);
    const previous = observed.get(id);
    const cell =
      item === undefined || item.cell_id === null ? undefined : cells.get(item.cell_id);
    const evaluated = evaluatedBy.get(id);
    const engine =
      evaluated !== undefined
        ? evaluated
        : cell !== undefined && cell.code_fingerprint === item?.code_fingerprint
          ? (engines.get(cell.id) ?? null)
          : (previous?.engine ?? null);
    const execution = item === undefined ? previous : executionOf(item, engine);

    if (execution !== undefined) {
      executions.set(id, execution);
      for (const input of execution.reads ?? []) {
        if (input.revision !== null) {
          pending.push(input.revision.execution);
        }
      }
    }
  }

  return { runs, executions: [...executions.values()], observed: executions };
}

function bindings(items: State["variables"], executions: State["executions"]) {
  return [...items.values()]
    .map((variable): Variable => ({
      id: variable.id,
      name: variable.name,
      cell: executions.get(variable.execution_id)?.cell_id ?? null,
      execution: variable.execution_id,
      revision: `${variable.revision.execution_id}:${variable.revision.update}`,
      update: variable.revision.update,
      type: variable.type,
      preview: variable.preview,
    }))
    .sort((a, b) => compareText(a.name, b.name));
}

function mediaOf(state: State, output: OutputOutput | undefined): Media | null {
  if (output === undefined) {
    return null;
  }
  const { media, relation, preview, exchange, results } = Session.shown(output);
  if (media === null) {
    return relation && state.notebook?.operations.includes("mori.relation.query")
      ? { mimetype: "text/plain", data: "", relation, exchange }
      : null;
  }
  return { ...media, preview, relation, exchange, results };
}

/**
 * Projects successive states of one session.
 *
 * Results are reused while their input resources are unchanged, and each snapshot shares
 * every part that equals the one before, such as a cell no event touched. A view can
 * therefore compare a cell by identity to know whether to draw it again.
 */
export function projector() {
  const graph = memoizeLast(topology);
  const compute = memoizeLast(
    (
      cells: State["cells"],
      executions: State["executions"],
      variables: State["variables"],
      runtime: State["runtime"],
    ) => ({
      freshness: Freshness.compute({ cells, executions, variables, runtime }),
      residency: Freshness.residency({ cells, executions, runtime }),
    }),
  );
  const byCell = memoizeLast(Freshness.cellExecutions);
  const enginesOf = memoizeLast(
    (described: ReturnType<typeof Session.describe>) =>
      new Map([...described].map(([id, { engine }]) => [id, engine])),
  );
  let observed: ReadonlyMap<string, Execution> = new Map();
  const historyOf = memoizeLast(
    (
      runs: State["runs"],
      requests: State["requests"],
      segments: State["segments"],
      executions: State["executions"],
      latest: ReadonlyMap<string, ExecutionOutput>,
      cells: State["cells"],
      engines: ReadonlyMap<string, string | null>,
      composite: boolean,
    ) => {
      const history = projectHistory(
        runs,
        requests,
        segments,
        executions,
        latest,
        cells,
        engines,
        observed,
      );

      if (composite) {
        observed = history.observed;
      }

      return history;
    },
  );
  const bindingsOf = memoizeLast(bindings);
  const syntaxOf = memoizeLast((cells: State["cells"], syntax: State["syntax"]) =>
    Session.describe({ cells, syntax }),
  );
  let previous: Snapshot | undefined;
  const project = (state: State): Snapshot => {
    const analysis = Session.analysis(state);
    const { ordered, nodes, edges } = graph(state.cells, state.document, analysis);
    const { freshness, residency } = compute(
      state.cells,
      state.executions,
      state.variables,
      state.runtime,
    );
    const { current: latest, completed: results } = byCell(state.executions);
    const described = syntaxOf(state.cells, state.syntax);
    const composite = Session.isComposite(state);
    const engines = enginesOf(described);
    const { runs, executions } = historyOf(
      state.runs,
      state.requests,
      state.segments,
      state.executions,
      latest,
      state.cells,
      engines,
      composite,
    );
    const variables = bindingsOf(state.variables, state.executions);
    const outputs = byExecution(state.outputs);
    const consoles = byExecution(state.consoles);
    const inputs = byExecution(state.inputs);

    const needs = Stale.of(ordered, {
      freshness,
      residency,
      descriptions: described,
      nodes: analysis === null ? null : nodes,
      latest,
    });
    // The cell each skipped one names as its cause, the first the host relates.
    const causes = new Map<string, string>();
    const settled = ordered.map((cell, index): Cell => {
      const node = nodes.get(cell.id);
      const fresh = freshness.get(cell.id);
      const held = residency.get(cell.id);
      const execution = latest.get(cell.id);
      const completed =
        execution?.state.status === "completed" ? execution.state : undefined;
      const outcome = completed?.outcome;
      if (outcome?.kind === "skipped") {
        const cause = outcome.related.find((related) => related.cell_id !== cell.id);
        if (cause !== undefined) {
          causes.set(cell.id, cause.cell_id);
        }
      }
      const defs = node?.defs ?? [];
      const result = results.get(cell.id);
      const currentOutput = execution && outputs.get(execution.id)?.[0];
      const output = currentOutput ?? (result && outputs.get(result.id)?.[0]);
      // Until a queued or running rerun writes its own console, prompt or error, the
      // result it replaces keeps showing them, as it keeps its output.
      const own = execution === undefined ? [] : (consoles.get(execution.id) ?? []);
      const asked = execution === undefined ? [] : (inputs.get(execution.id) ?? []);
      const pending = execution !== undefined && completed === undefined;
      const entries =
        pending && own.length === 0 && asked.length === 0 && result !== undefined
          ? (consoles.get(result.id) ?? [])
          : own;
      const settled =
        pending && result?.state.status === "completed"
          ? result.state.outcome
          : outcome;

      return {
        id: cell.id,
        index,
        name: cell.name,
        code: cell.code,
        config: {
          column: cell.config.column,
          disabled: cell.config.disabled,
          hideCode: cell.config.hide_code,
          expandOutput: cell.config.expand_output,
        },
        etag: cell.etag,
        version: cell.version,
        label: labelOf(cell, defs, index, composite),
        defs,
        refs: node?.refs ?? [],
        parents: node?.parents ?? [],
        children: node?.children ?? [],
        layer: node?.layer ?? 0,
        cyclic: node?.cyclic ?? false,
        diagnostics: node?.diagnostics ?? [],
        status: statusOf(fresh),
        reason: fresh?.status === "outdated" ? fresh.reason : null,
        residency: held ?? null,
        needsRun: needs.needed.has(cell.id),
        detail:
          fresh?.status === "outdated"
            ? fresh.detail
            : outcome?.kind === "cancelled"
              ? `It was cancelled before it ${completed?.started_at === null ? "started" : "finished"}`
              : held === "ended"
                ? "It ran in a runtime that has ended"
                : held === "restored"
                  ? "It shows a result kept from an earlier session"
                  : outcome?.kind === "skipped"
                    ? outcome.message
                    : null,
        ended: outcome?.kind === "unknown" ? outcome.name : null,
        execution: execution?.id ?? null,
        output: mediaOf(state, output),
        console: [...entries]
          .sort((a, b) => a.seq - b.seq)
          .map((entry): ConsoleEntry =>
            entry.content.kind === "text"
              ? {
                  id: entry.id,
                  seq: entry.seq,
                  stream: entry.content.stream,
                  text: entry.content.text,
                  media: null,
                }
              : {
                  id: entry.id,
                  seq: entry.seq,
                  stream: "media",
                  text: "",
                  media: entry.content.media,
                },
          ),
        inputs: [...asked].sort((a, b) => a.seq - b.seq).map(inputOf),
        error:
          settled?.kind === "failed"
            ? { name: settled.error.name, message: settled.error.message }
            : null,
        startedAt:
          execution === undefined || execution.state.status === "queued"
            ? null
            : millis(execution.state.started_at),
        completedAt: completed === undefined ? null : millis(completed.completed_at),
        waitsFor: needs.held.get(cell.id) ?? null,
        stale: needs.stale.includes(cell.id),
        ...(described.get(cell.id) ?? {
          language: state.syntax?.language ?? MarimoSyntax.language,
          parameters: [],
          sql: null,
          manual: false,
          engine: null,
        }),
      };
    });
    const cells = settled.map((cell) =>
      cell.status === "skipped"
        ? { ...cell, detail: skippedBecause(cell, settled, causes.get(cell.id)) }
        : cell,
    );

    const runtime = state.runtime;
    const document = state.document;

    return {
      phase: state.phase,
      connection: state.status,
      name: state.notebook?.name ?? null,
      path: state.notebook?.path ?? null,
      operations: state.notebook?.operations ?? [],
      document:
        document === null
          ? null
          : {
              etag: document.etag,
              version: document.version,
              order: document.order,
              orderEtag: document.order_etag,
              savedEtag: document.saved_etag,
              saved: document.saved_etag === document.etag,
            },
      appConfigEtag: document?.app_config_etag ?? null,
      canvas: Canvas.read(document?.app_config ?? {}),
      guide:
        typeof document?.app_config[Guide.key] === "string"
          ? document.app_config[Guide.key]
          : null,
      composite,
      engine: state.syntax?.engine ?? null,
      language: state.syntax?.language ?? MarimoSyntax.language,
      prompts: [...state.inputs.values()].flatMap((input) => {
        const execution = state.executions.get(input.execution_id);
        return input.status === "pending" &&
          execution?.state.status === "running" &&
          execution.runtime_id === runtime?.id
          ? [
              {
                input: inputOf(input),
                cell: execution.cell_id,
              },
            ]
          : [];
      }),
      bindings: [...state.bindings.values()].filter(
        (binding) => binding.runtime_id === runtime?.id,
      ),
      links: Session.links(state)?.links ?? {},
      cells,
      edges,
      runs,
      executions: executions.map((execution) => {
        if (execution.cell !== null) {
          return execution;
        }
        const stateOfRun = state.executions.get(execution.id)?.state;
        if (stateOfRun === undefined) {
          return execution;
        }
        const output = outputs.get(execution.id)?.[0];
        const outcome =
          stateOfRun.status === "completed" ? stateOfRun.outcome : undefined;
        const error =
          outcome?.kind === "failed"
            ? { name: outcome.error.name, message: outcome.error.message }
            : null;
        return {
          ...execution,
          scratch: {
            output: mediaOf(state, output),
            error,
          },
        };
      }),
      variables,
      attachments: [...state.attachments.values()]
        .map((attachment): Attachment => ({
          id: attachment.id,
          kind: attachment.kind,
          name: attachment.name,
          identity: attachment.identity,
          createdAt: millis(attachment.created_at) ?? 0,
        }))
        .sort((a, b) => a.createdAt - b.createdAt),
      runtime:
        runtime === null
          ? null
          : {
              id: runtime.id,
              status: runtime.state.status,
              message:
                runtime.state.status === "starting"
                  ? runtime.state.message
                  : runtime.state.status === "ended" &&
                      runtime.state.outcome.kind === "failed"
                    ? runtime.state.outcome.message
                    : null,
              failed:
                runtime.state.status === "ended" &&
                runtime.state.outcome.kind === "failed",
            },
      custom: state.custom
        .map((event, index): CustomEvent => ({
          id: event.cursor ?? `${event.time}:${index}`,
          type: event.type,
          time: millis(event.time) ?? 0,
          data: JSON.stringify(event.data),
        }))
        .reverse()
        .slice(0, 30),
    };
  };
  return (state: State): Snapshot => {
    previous = share(previous, project(state));
    return previous;
  };
}

/** Folds a notebook session's state into a {@link Snapshot}. */
export function fromState(state: State): Snapshot {
  return projector()(state);
}

/**
 * The etags this snapshot shows, which is what a person editing it has seen. An edit
 * planned against it fails with `412` when another client changed what it names.
 */
export function read(snapshot: Snapshot): EditPlan.Read {
  return {
    cells: Object.fromEntries(snapshot.cells.map((cell) => [cell.id, cell.etag])),
    order: snapshot.document?.orderEtag ?? null,
    appConfig: snapshot.appConfigEtag,
  };
}

/**
 * Where a cell created after `cell` goes, as a create change's anchor: after it while
 * the document order lists it, and last otherwise.
 */
export const placement = (
  snapshot: Snapshot,
  cell: string | null,
): { readonly after?: string } =>
  cell !== null && snapshot.document?.order.includes(cell) === true
    ? { after: cell }
    : {};

/** The cells Run stale runs. */
export const stale = (snapshot: Snapshot): ReadonlyArray<Cell> =>
  snapshot.cells.filter((cell) => cell.stale);

/**
 * Whether a control may run `cell` on its own after changing it, as a parameter edit
 * does: never for a manual cell, which runs only when someone runs it, nor for a
 * disabled one.
 */
export const runsOnEdit = (cell: Cell): boolean =>
  !cell.manual && !cell.config.disabled;

const cellsById = memo(
  (cells: Snapshot["cells"]) => new Map(cells.map((cell) => [cell.id, cell])),
);

/** The cell with `id`, if the notebook has it. */
export function cell(snapshot: Snapshot, id: string | null): Cell | undefined {
  return id === null ? undefined : cellsById(snapshot.cells).get(id);
}

const namesOf = memo((variables: Snapshot["variables"]) =>
  variables.map((variable) => variable.name),
);

/** The names the notebook's cells bound, in the order of its variables. */
export const names = (snapshot: Snapshot): ReadonlyArray<string> =>
  namesOf(snapshot.variables);

/** The cells upstream of `id`, which its result depends on, not including itself. */
export function upstream(snapshot: Snapshot, id: string): ReadonlySet<string> {
  return reach(snapshot, id, (cell) => cell.parents);
}

/** The cells downstream of `id`, which read its result, not including itself. */
export function downstream(snapshot: Snapshot, id: string): ReadonlySet<string> {
  return reach(snapshot, id, (cell) => cell.children);
}

function reach(
  snapshot: Snapshot,
  id: string,
  next: (cell: Cell) => ReadonlyArray<string>,
): ReadonlySet<string> {
  const byId = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
  const seen = new Set<string>();
  const start = byId.get(id);
  const queue = start === undefined ? [] : [...next(start)];

  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];

    if (current === undefined || seen.has(current) || current === id) {
      continue;
    }
    seen.add(current);
    const found = byId.get(current);

    if (found) {
      queue.push(...next(found));
    }
  }

  return seen;
}

/**
 * The parameter a guide should offer to nudge first, in a cell that runs after the
 * edit, as {@link runsOnEdit} says.
 *
 * Rates and shares, floats below one such as `growth = 0.08`, show propagation best,
 * then any float, then any integer.
 */
export function featured(
  snapshot: Snapshot,
): { readonly cell: Cell; readonly parameter: NumberParameter } | undefined {
  if (!snapshot.operations.includes("notebook.edit")) {
    return undefined;
  }
  const all = snapshot.cells.flatMap((cell) =>
    cell.code === null || !runsOnEdit(cell)
      ? []
      : cell.parameters.flatMap((parameter) =>
          parameter.literal.kind === "number"
            ? [{ cell, parameter: { ...parameter, literal: parameter.literal } }]
            : [],
        ),
  );
  const rank = ({ parameter }: { readonly parameter: NumberParameter }) =>
    parameter.literal.integer ? 2 : Math.abs(parameter.literal.value) < 1 ? 0 : 1;

  const cells = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
  const reach = (cell: Cell) => {
    const seen = new Set([cell.id]);
    const pending = [...cell.children];
    for (const id of pending) {
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      for (const child of cells.get(id)?.children ?? []) {
        pending.push(child);
      }
    }
    return seen.size - 1;
  };
  const reaches = new Map(all.map(({ cell }) => [cell.id, reach(cell)]));
  return [...all].sort(
    (a, b) =>
      (reaches.get(b.cell.id) ?? 0) - (reaches.get(a.cell.id) ?? 0) ||
      rank(a) - rank(b),
  )[0];
}

/**
 * The execution behind each cell's settled result, by cell id: current, outdated, or
 * failed.
 *
 * A view that keeps the previous answer can tell which cells just got a new result,
 * with {@link ran}, without timestamps from the host's clock. Cell ids come from the
 * host, so they key a `Map`, where an id such as `constructor` is just a key.
 */
export function results(snapshot: Snapshot): ReadonlyMap<string, string> {
  return new Map(
    snapshot.cells.flatMap((cell) =>
      cell.execution !== null &&
      (cell.status === "current" ||
        cell.status === "outdated" ||
        cell.status === "failed" ||
        cell.status === "skipped")
        ? [[cell.id, cell.execution] as const]
        : [],
    ),
  );
}

/** The cells whose settled result changed between two {@link results}. */
export function ran(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  return new Map(
    [...after].filter(([cell, execution]) => before.get(cell) !== execution),
  );
}

/**
 * The keys of the requests whose run is still queued or running, by which a page tells
 * whether the notebook followed its own change.
 */
export function awaited(snapshot: Snapshot): ReadonlyArray<string> {
  return snapshot.runs.flatMap((run) =>
    run.status === "completed" ? [] : run.requests,
  );
}

/** Whether a run is still queued or running. */
export function active(snapshot: Snapshot): boolean {
  return snapshot.runs.some((run) => run.status !== "completed");
}
