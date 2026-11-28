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
import { Composite } from "@mori/protocol/Composite";
import { OutputPreview } from "@mori/protocol/Output";
import { Schemas } from "@mori/protocol/Schemas";
import * as Freshness from "@mori/clients/Freshness";
import * as Graph from "@mori/clients/Graph";
import * as Session from "@mori/clients/Session";
import { DateTime, Option, Schema } from "effect";
import { Attachment, Runtime } from "./Presence.ts";

export { Attachment, Runtime } from "./Presence.ts";

/** How current a cell's latest result is, with a failed result told apart. */
export const Status = Schema.Literals([
  "unexecuted",
  "queued",
  "running",
  "current",
  "outdated",
  "failed",
]);
export type Status = typeof Status.Type;

/** Why an outdated result no longer describes the notebook, from most to least severe. */
export const Reason = Schema.Literals(["replaced", "updated", "edited"]);
export type Reason = typeof Reason.Type;

/** Rendered data with its media type, such as `text/html` or `image/png` in base64. */
export const Media = Schema.Struct({
  mimetype: Schema.String,
  data: Schema.String,
  preview: Schema.optional(OutputPreview),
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

/** A numeric literal a parameter cell binds, such as `growth = 0.08`. */
export const Parameter = Schema.Struct({
  name: Schema.String,
  value: Schema.Number,
  /** The literal as written, such as `0.08`. */
  literal: Schema.String,
  integer: Schema.Boolean,
});
export type Parameter = typeof Parameter.Type;

/** A cell, its place in the graph, and its latest result. */
export const Cell = Schema.Struct({
  id: Schema.String,
  /** The cell's position in the document order. */
  index: Schema.Number,
  name: Schema.String,
  /** The source, or null when the host withholds it. */
  code: Schema.NullOr(Schema.String),
  /** Source passed to the engine, after the composite marker. */
  body: Schema.NullOr(Schema.String),
  /**
   * The first-line marker kind, or `python` for unmarked composite code.
   * Null when the source is withheld or the engine is implicit in a single-engine host.
   */
  engine: Schema.NullOr(Schema.String),
  config: CellConfig,
  etag: Schema.String,
  /** A short label: the cell's name, the names it defines, or its first line. */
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
  /** Set while the result is outdated. */
  reason: Schema.NullOr(Reason),
  /** A sentence naming what made the result outdated, or why it was skipped. */
  detail: Schema.NullOr(Schema.String),
  /** The latest execution, or null before the cell ran. */
  execution: Schema.NullOr(Schema.String),
  output: Schema.NullOr(Media),
  console: Schema.Array(ConsoleEntry),
  /** The inputs the latest execution asked for, in `seq` order. */
  inputs: Schema.Array(Input),
  error: Schema.NullOr(CellError),
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
  /** The numeric literals a parameter cell binds. Empty for any other cell. */
  parameters: Schema.Array(Parameter),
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
  outcome: Schema.NullOr(
    Schema.Literals(["succeeded", "failed", "cancelled", "skipped"]),
  ),
  createdAt: Schema.NullOr(Schema.Number),
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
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

/** A stretch of a composite run that one engine evaluated, as the host reported it. */
export const Segment = Schema.Struct({
  id: Schema.String,
  /** `sql`, `js`, `python`, `link`, `md`, or another kind the host names. */
  engine: Schema.String,
  /** The private child run that evaluated the segment, or null for none. */
  childRun: Schema.NullOr(Schema.String),
  /** The public executions the segment evaluated, in plan order. */
  executions: Schema.Array(Schema.String),
  status: Progress,
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
  inputs: Schema.Array(Transfer),
});
export type Segment = typeof Segment.Type;

/** A cycle of work and the executions it caused. */
export const Run = Schema.Struct({
  id: Schema.String,
  origin: Schema.Literals(["cells", "code", "runtime"]),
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
  etag: Schema.String,
  orderEtag: Schema.String,
  /** The etag of the document that last reached storage, or null before any did. */
  savedEtag: Schema.NullOr(Schema.String),
  /** Whether the current document has reached storage. */
  saved: Schema.Boolean,
});
export type Document = typeof Document.Type;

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
  /** Whether the notebook uses the composite cell grammar. */
  composite: Schema.Boolean,
  /** Source notebooks and sampled revisions, keyed by link cell id. */
  links: Schema.toEncoded(Composite.fields.links),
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

/** A snapshot of a notebook the stream has not described yet. */
export const empty: Snapshot = {
  phase: "snapshot",
  connection: "connecting",
  name: null,
  path: null,
  operations: [],
  document: null,
  composite: false,
  links: {},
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

const literalLine =
  /^\s*(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*=\s*(-?(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*;?\s*(?:(?:#|\/\/).*)?$/;

/** The code after a first-line engine marker, or all of it without one. */
const bodyOf = (code: string) =>
  Graph.engine(code) === null
    ? code
    : code.slice(code.indexOf("\n") + 1 || code.length);

/**
 * The numeric literals a cell binds, when every statement of it is one.
 *
 * `growth = 0.08`, `const growth = 0.08;` and `limit = 10` are parameters. A cell
 * with any other statement has none, so a view can offer to nudge a value without
 * rewriting code it does not understand. A first-line engine marker, such as `%%sql`,
 * is not a statement.
 */
export function parameters(code: string | null): ReadonlyArray<Parameter> {
  if (code === null) {
    return [];
  }
  const found: Array<Parameter> = [];

  for (const line of bodyOf(code).split("\n")) {
    const trimmed = line.trim();

    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("//")) {
      continue;
    }
    const match = literalLine.exec(line);

    if (match?.[1] === undefined || match[2] === undefined) {
      return [];
    }
    const literal = match[2];
    found.push({
      name: match[1],
      value: Number(literal.replaceAll("_", "")),
      literal,
      integer: /^-?[\d_]+$/.test(literal),
    });
  }

  return found;
}

/**
 * The code with the literal bound to `name` replaced by `value`.
 *
 * Integers stay integers, and floats keep four significant digits, so a
 * nudged `0.045` reads `0.0495` rather than `0.049499999999999995`.
 */
export function withParameter(code: string, name: string, value: number): string {
  const lines = code.split("\n");

  return lines
    .map((line) => {
      const match = literalLine.exec(line);

      if (match?.[1] !== name || match[2] === undefined) {
        return line;
      }
      const integer = /^-?[\d_]+$/.test(match[2]);
      const text = integer
        ? String(Math.round(value))
        : String(Number(value.toPrecision(4)));
      const at = line.indexOf(match[2], line.indexOf("=") + 1);

      return line.slice(0, at) + text + line.slice(at + match[2].length);
    })
    .join("\n");
}

/**
 * The value one step away from a parameter's, for a nudge control.
 *
 * Direction `1` always raises the value and `-1` lowers it, whatever its sign. A
 * float moves by a tenth of its magnitude, and a step back undoes a step forward.
 */
export function step(parameter: Parameter, direction: 1 | -1): number {
  if (parameter.integer) {
    // A tenth of the value, so `customers = 400` moves by 40. Past 1000 the value is
    // more likely an identity, such as a year, than a quantity, and moves by one.
    const magnitude = Math.abs(parameter.value);
    const delta = magnitude > 1000 ? 1 : Math.max(1, Math.round(magnitude * 0.1));

    return parameter.value + direction * delta;
  }

  if (parameter.value === 0) {
    return direction * 0.1;
  }

  // Growing the magnitude raises a positive value and lowers a negative one.
  const grow = parameter.value > 0 === (direction === 1);

  return grow ? parameter.value * 1.1 : parameter.value / 1.1;
}

// Lines that only open or close a Markdown string, such as `mo.md(r"""` or `"""`.
const wrapper = /^(?:[\w.]+\()?[rf]*(?:"""|'''|`)?\)?;?$/;

const firstLine = (code: string | null) =>
  code
    ?.split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !wrapper.test(line))
    .map((line) =>
      line
        .replace(/^[\w.]*\(?[rf]*(?:"""|`)/, "")
        .replace(/^(?:#+|\/\/)\s*/, "")
        .trim(),
    )
    .find((line) => line !== "") ?? "";

function labelOf(name: string, defs: ReadonlyArray<string>, code: string | null) {
  if (name !== "_" && name !== "") {
    return name;
  }
  const visible = defs.filter((def) => !def.startsWith("_"));

  if (visible.length > 0) {
    return visible.join(", ");
  }
  const line = firstLine(code === null ? null : bodyOf(code));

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
    outcome: state.status === "completed" ? state.outcome.kind : null,
    createdAt: millis(execution.created_at),
    startedAt: state.status === "queued" ? null : millis(state.started_at),
    completedAt: state.status === "completed" ? millis(state.completed_at) : null,
  };
}

function statusOf(freshness: Freshness.Freshness | undefined): Status {
  if (freshness === undefined) {
    return "unexecuted";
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
    markers: new Map(ordered.map((cell) => [cell.id, Graph.engine(cell.code)])),
    nodes: new Map(graph.nodes.map((node) => [node.id, node])),
    edges: graph.edges,
  };
}

type SegmentOutput =
  Session.NotebookState["segments"] extends ReadonlyMap<string, infer S> ? S : never;

function segmentOf(segment: SegmentOutput): Segment {
  return {
    id: segment.id,
    engine: segment.engine,
    childRun: segment.child_run_id,
    executions: segment.execution_ids,
    status: segment.state,
    startedAt: millis(segment.started_at),
    completedAt: millis(segment.completed_at),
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

  /** The engine each execution's segment ran it in. */
  const evaluatedBy = new Map<string, string>();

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
        .map(segmentOf);

      for (const segment of segments) {
        for (const id of segment.executions) {
          evaluatedBy.set(id, segment.engine);
        }
      }

      return {
        id: run.id,
        origin: origin.kind,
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
    const engine =
      evaluatedBy.get(id) ??
      (cell !== undefined && cell.code_fingerprint === item?.code_fingerprint
        ? (engines.get(cell.id) ?? null)
        : (previous?.engine ?? null));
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

/** Projects successive states of one session, reusing results while their input resources are unchanged. */
export function projector() {
  const graph = memoizeLast(topology);
  const compute = memoizeLast(
    (
      cells: State["cells"],
      executions: State["executions"],
      variables: State["variables"],
      runtime: State["runtime"],
    ) => Freshness.compute({ cells, executions, variables, runtime }),
  );
  const latestOf = memoizeLast(Freshness.latestExecutions);
  const enginesOf = memoizeLast(
    (
      cells: State["cells"],
      markers: ReadonlyMap<string, string | null>,
      composite: boolean,
    ) =>
      new Map(
        [...markers].map(([id, marker]) => {
          const code = cells.get(id)?.code;

          return [
            id,
            marker ?? (composite && typeof code === "string" ? "python" : null),
          ];
        }),
      ),
  );
  let observed: ReadonlyMap<string, Execution> = new Map();
  const historyOf = memoizeLast(
    (
      runs: State["runs"],
      segments: State["segments"],
      executions: State["executions"],
      latest: ReadonlyMap<string, ExecutionOutput>,
      cells: State["cells"],
      engines: ReadonlyMap<string, string | null>,
      composite: boolean,
    ) => {
      const history = projectHistory(
        runs,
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
  return (state: State): Snapshot => {
    const { ordered, markers, nodes, edges } = graph(
      state.cells,
      state.document,
      Session.analysis(state),
    );
    const freshness = compute(
      state.cells,
      state.executions,
      state.variables,
      state.runtime,
    );
    const latest = latestOf(state.executions);
    const composite =
      state.composite !== null ||
      /\.mori$/i.test(state.notebook?.path ?? state.notebook?.name ?? "") ||
      [...markers.values()].some((marker) => marker !== null);
    const engines = enginesOf(state.cells, markers, composite);
    const { runs, executions } = historyOf(
      state.runs,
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

    const cells = ordered.map((cell, index): Cell => {
      const node = nodes.get(cell.id);
      const fresh = freshness.get(cell.id);
      const execution = latest.get(cell.id);
      const completed =
        execution?.state.status === "completed" ? execution.state : undefined;
      const outcome = completed?.outcome;
      const defs = node?.defs ?? [];
      const output =
        execution === undefined ? undefined : outputs.get(execution.id)?.[0];

      return {
        id: cell.id,
        index,
        name: cell.name,
        code: cell.code,
        body: cell.code === null ? null : bodyOf(cell.code),
        engine: engines.get(cell.id) ?? null,
        config: {
          column: cell.config.column,
          disabled: cell.config.disabled,
          hideCode: cell.config.hide_code,
          expandOutput: cell.config.expand_output,
        },
        etag: cell.etag,
        label: labelOf(cell.name, defs, cell.code),
        defs,
        refs: node?.refs ?? [],
        parents: node?.parents ?? [],
        children: node?.children ?? [],
        layer: node?.layer ?? 0,
        cyclic: node?.cyclic ?? false,
        diagnostics: node?.diagnostics ?? [],
        status: statusOf(fresh),
        reason: fresh?.status === "outdated" ? fresh.reason : null,
        detail:
          fresh?.status === "outdated"
            ? fresh.detail
            : outcome?.kind === "skipped"
              ? outcome.message
              : null,
        execution: execution?.id ?? null,
        output:
          output?.media === undefined || output.media === null
            ? null
            : { ...output.media, preview: state.outputPreviews.get(output.id) },
        console:
          execution === undefined
            ? []
            : [...(consoles.get(execution.id) ?? [])]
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
        inputs:
          execution === undefined
            ? []
            : [...(inputs.get(execution.id) ?? [])]
                .sort((a, b) => a.seq - b.seq)
                .map((input): Input => ({
                  id: input.id,
                  seq: input.seq,
                  prompt: input.prompt,
                  password: input.password,
                  status: input.status,
                })),
        error:
          outcome?.kind === "failed"
            ? { name: outcome.error.name, message: outcome.error.message }
            : null,
        startedAt:
          execution === undefined || execution.state.status === "queued"
            ? null
            : millis(execution.state.started_at),
        completedAt: completed === undefined ? null : millis(completed.completed_at),
        parameters: parameters(cell.code),
      };
    });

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
              orderEtag: document.order_etag,
              savedEtag: document.saved_etag,
              saved: document.saved_etag === document.etag,
            },
      composite,
      links:
        state.composite?.document_etag === document?.etag
          ? (state.composite?.links ?? {})
          : {},
      cells,
      edges,
      runs,
      executions,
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
}

/** Folds a notebook session's state into a {@link Snapshot}. */
export function fromState(state: State): Snapshot {
  return projector()(state);
}

/** The cells whose results need a run: outdated ones and ones that never ran. */
export function stale(snapshot: Snapshot): ReadonlyArray<Cell> {
  return snapshot.cells.filter(
    (cell) => cell.status === "outdated" || cell.status === "unexecuted",
  );
}

/** The cell with `id`, if the notebook has it. */
export function cell(snapshot: Snapshot, id: string | null): Cell | undefined {
  return id === null
    ? undefined
    : snapshot.cells.find((candidate) => candidate.id === id);
}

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
 * The parameter a guide should offer to nudge first.
 *
 * Rates and shares, floats below one such as `growth = 0.08`, show propagation best,
 * then any float, then any integer.
 */
export function featured(
  snapshot: Snapshot,
): { readonly cell: Cell; readonly parameter: Parameter } | undefined {
  if (!snapshot.operations.includes("notebook.edit")) {
    return undefined;
  }
  const all = snapshot.cells.flatMap((cell) =>
    cell.code === null ? [] : cell.parameters.map((parameter) => ({ cell, parameter })),
  );
  const rank = ({ parameter }: { readonly parameter: Parameter }) =>
    parameter.integer ? 2 : Math.abs(parameter.value) < 1 ? 0 : 1;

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
        cell.status === "failed")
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

/** Whether a run is still queued or running. */
export function active(snapshot: Snapshot): boolean {
  return snapshot.runs.some((run) => run.status !== "completed");
}
