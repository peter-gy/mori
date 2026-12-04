/**
 * Folds a notebook's stream state into the JSON an agent reads.
 *
 * The digest keeps what an agent needs to decide its next step and leaves out what
 * would flood its context: text is capped, HTML is read as text, images are named by
 * type and size, and tables are summarized with the identity `relation_query` pages.
 * Everything comes from the notebook stream, so it shows what every other client sees.
 *
 * @module
 */
import * as Arrow from "apache-arrow";
import { Predicate } from "effect";
import type { Schema } from "effect";
import * as Freshness from "@mori/clients/Freshness";
import * as Graph from "@mori/clients/Graph";
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import * as Session from "@mori/clients/Session";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import type * as Syntax from "@mori/protocol/Syntax";
import type { ExecutionOutput, MediaOutput, RunOutput } from "@mori/protocol/Schemas";

/** How many characters of text one output carries. */
export const textLimit = 3000;

/** How many characters of a table's display an output carries. relation_query pages the rest. */
const tableLimit = 600;

/** How many characters of console output a cell carries, from the end. */
const consoleLimit = 2000;

/**
 * How many characters of console output scratch code carries, from the start, where
 * output such as `help(cm)` puts what matters.
 */
const scratchLimit = 12_000;

const clip = (text: string, limit = textLimit) =>
  text.length > limit
    ? { text: `${text.slice(0, limit)}…`, truncated: true }
    : { text, truncated: false };

const entities = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["#39", "'"],
  ["nbsp", " "],
]);

/** HTML as the text a reader sees, with table rows and cells kept apart. */
export const htmlText = (html: string) =>
  html
    .replaceAll(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replaceAll(/<\/(tr|p|div|li|h[1-6]|br)\s*>|<br\s*\/?>/gi, "\n")
    .replaceAll(/<\/t[dh]\s*>/gi, "\t")
    .replaceAll(/<[^>]*>/g, "")
    .replaceAll(
      /&(amp|lt|gt|quot|#39|nbsp);/g,
      (_, name: string) => entities.get(name) ?? "",
    )
    .replaceAll(/[ \t]*\n[\s]*/g, "\n")
    .replaceAll(/[ ]{2,}/g, " ")
    .trim();

/** What an output shows, as text an agent can read. */
export function media(value: MediaOutput | null, limit = textLimit) {
  if (value === null) {
    return null;
  }
  const { mimetype, data } = value;
  // marimo renders Markdown to HTML and sends it as text/markdown.
  if (
    mimetype === "text/html" ||
    (mimetype === "text/markdown" && /^\s*</.test(data))
  ) {
    return { mimetype, ...clip(htmlText(data), limit) };
  }
  if (
    mimetype.startsWith("text/") ||
    mimetype === "application/json" ||
    mimetype.endsWith("+json")
  ) {
    return { mimetype, ...clip(data, limit) };
  }
  if (mimetype === "image/svg+xml") {
    // A drawing's titles, labels, and legends are text an agent can read.
    return { mimetype, ...clip(htmlText(data), Math.min(limit, 600)) };
  }
  return { mimetype, text: null, truncated: false, bytes: data.length };
}

type State = Session.NotebookState;

/** The error a completed execution ended with, without its rendered traceback. */
const failure = (execution: ExecutionOutput | undefined) => {
  if (execution?.state.status !== "completed") {
    return null;
  }
  const outcome = execution.state.outcome;
  if (outcome.kind === "failed") {
    const traceback =
      outcome.error.traceback === null
        ? null
        : clip(
            outcome.error.traceback.mimetype === "text/html"
              ? htmlText(outcome.error.traceback.data)
              : outcome.error.traceback.data,
            1500,
          ).text;
    return {
      name: outcome.error.name,
      message: outcome.error.message,
      traceback,
    };
  }
  if (outcome.kind === "skipped") {
    return {
      name: "skipped",
      message: `${outcome.reason}: ${outcome.message}`,
      traceback: null,
    };
  }
  return null;
};

/** What one execution produced: its output, a table's identity, console, and inputs. */
export function results(state: State, execution: ExecutionOutput) {
  const produced = Session.results(state, execution.id);
  const output = produced.output;
  const relation = output === null ? undefined : state.relations.get(output.id);
  const preview = output === null ? undefined : state.outputPreviews.get(output.id);
  const console = produced.console
    .map((entry) =>
      entry.content.kind === "text"
        ? entry.content.text
        : `[${entry.content.media.mimetype}]\n`,
    )
    .join("");
  return {
    execution_id: execution.id,
    status: execution.state.status,
    outcome:
      execution.state.status === "completed" ? execution.state.outcome.kind : null,
    output:
      output === null
        ? null
        : media(output.media, relation === undefined ? textLimit : tableLimit),
    full_output:
      preview === undefined || output === null
        ? null
        : { output_id: output.id, revision: preview.revision, bytes: preview.bytes },
    table:
      relation === undefined
        ? null
        : {
            execution_id: relation.execution_id,
            revision: relation.revision,
            columns: relation.columns.map((column) => `${column.name}: ${column.type}`),
            rows: relation.rows,
            truncated: relation.truncated === true,
          },
    console:
      console === ""
        ? null
        : execution.cell_id === null
          ? clip(console, scratchLimit).text
          : console.length > consoleLimit
            ? `…${console.slice(-consoleLimit)}`
            : console,
    error: failure(execution),
    pending_inputs: produced.inputs.flatMap((input) =>
      input.status === "pending"
        ? [{ id: input.id, prompt: input.prompt, password: input.password }]
        : [],
    ),
    binds: produced.variables.map((variable) => ({
      name: variable.name,
      type: variable.type,
      preview: variable.preview === null ? null : clip(variable.preview, 200).text,
    })),
  };
}

/**
 * How to read each cell: its language, source parameters, and embedded SQL.
 *
 * A host describes its cells in `mori.syntax`. Without it, cells follow marimo's
 * convention, where a `mo.sql` call embeds SQL in Python, as the web app reads them.
 */
export function syntax(state: State): ReadonlyMap<string, Syntax.Description> {
  const described = new Map<string, Syntax.Description>();
  for (const cell of state.cells.values()) {
    const held = state.syntax?.cells[cell.id];
    if (cell.code === null || (state.syntax !== null && held?.etag !== cell.etag)) {
      described.set(cell.id, {
        language: state.syntax?.language ?? MarimoSyntax.language,
        parameters: [],
        sql: null,
      });
    } else if (state.syntax === null) {
      described.set(cell.id, MarimoSyntax.describe(cell.code));
    } else if (held !== undefined) {
      described.set(cell.id, held);
    }
  }
  return described;
}

/** The language each composite engine's cells are in. */
const engineLanguages = new Map([
  ["js", "javascript"],
  ["md", "markdown"],
  ["link", "plaintext"],
]);

/**
 * The languages a notebook's cells are written in, counting SQL a cell embeds, which
 * select the guides that apply to it.
 */
export function languages(state: State): ReadonlyArray<string> {
  if (state.composite !== null) {
    // A composite notebook names the engines its cells use.
    return Object.keys(state.composite.engines).map(
      (engine) => engineLanguages.get(engine) ?? engine,
    );
  }
  const found = new Set<string>();
  for (const description of syntax(state).values()) {
    found.add(description.language);
    if (description.sql !== null) {
      found.add("sql");
    }
  }
  if (found.size === 0) {
    found.add(state.syntax?.language ?? MarimoSyntax.language);
  }
  return [...found];
}

/** What to read for each cell. */
export interface Options {
  /** The cells to describe, by id or name. Defaults to every cell. */
  readonly cells?: ReadonlyArray<string> | undefined;
  /** Whether to include each cell's code. Defaults to true. */
  readonly code?: boolean | undefined;
}

/** Each cell in document order with its code, freshness, and latest result. */
export function cells(state: State, options: Options = {}) {
  const wanted =
    options.cells === undefined || options.cells.length === 0
      ? undefined
      : new Set(options.cells);
  const freshness = Freshness.compute(state);
  const { current, completed } = Freshness.cellExecutions(state.executions);
  const descriptions = syntax(state);
  return Session.cells(state).flatMap((cell) => {
    if (wanted !== undefined && !wanted.has(cell.id) && !wanted.has(cell.name)) {
      return [];
    }
    const described = descriptions.get(cell.id);
    const fresh = freshness.get(cell.id) ?? { status: "unexecuted" as const };
    const latest = current.get(cell.id);
    const result = completed.get(cell.id) ?? latest;
    return [
      {
        id: cell.id,
        name: cell.name,
        language: described?.language ?? MarimoSyntax.language,
        embeds_sql: described?.sql !== null && described?.sql !== undefined,
        code: options.code === false ? null : cell.code,
        etag: cell.etag,
        config: cell.config,
        status: Freshness.describe(fresh),
        outdated_because: fresh.status === "outdated" ? fresh.detail : null,
        parameters: (described?.parameters ?? []).map((parameter) => ({
          name: parameter.name,
          value: parameter.literal.value,
          kind: parameter.literal.kind,
        })),
        result: result === undefined ? null : results(state, result),
        running:
          latest !== undefined && latest !== result
            ? { execution_id: latest.id, status: latest.state.status }
            : null,
      },
    ];
  });
}

/** A run with each of its executions' results. */
export function run(state: State, record: RunOutput) {
  const executions = [...state.executions.values()].filter(
    (execution) => execution.run_id === record.id,
  );
  const names = new Map([...state.cells.values()].map((cell) => [cell.id, cell.name]));
  return {
    id: record.id,
    status: record.state.status,
    outcome: record.state.status === "completed" ? record.state.outcome.kind : null,
    message:
      record.state.status === "completed" && record.state.outcome.kind === "failed"
        ? record.state.outcome.message
        : null,
    executions: executions.map((execution) => ({
      cell_id: execution.cell_id,
      cell: execution.cell_id === null ? null : (names.get(execution.cell_id) ?? null),
      ...results(state, execution),
    })),
    engines: [
      ...new Set(
        state.segments
          .values()
          .filter((segment) => segment.run_id === record.id)
          .map((segment) => segment.engine),
      ),
    ],
  };
}

/**
 * The runs one change caused, read as one run: every execution in order, the engines
 * they used, and the worst outcome. Its id is the first run still going, or the last
 * run once all completed, so notebook_follow can wait on it. Null for no runs.
 */
export function combined(state: State, records: ReadonlyArray<RunOutput>) {
  const runs = records.map((record) => run(state, record));
  const going = runs.find((entry) => entry.status !== "completed");
  const last = runs.at(-1);
  if (last === undefined) {
    return null;
  }
  const ended = (kind: string) => runs.some((entry) => entry.outcome === kind);
  return {
    id: (going ?? last).id,
    status: going?.status ?? "completed",
    outcome:
      going !== undefined
        ? null
        : ended("failed")
          ? "failed"
          : ended("cancelled")
            ? "cancelled"
            : "succeeded",
    message: runs.find((entry) => entry.message !== null)?.message ?? null,
    executions: runs.flatMap((entry) => entry.executions),
    engines: [...new Set(runs.flatMap((entry) => entry.engines))],
  };
}

/** The cells whose results are not current, in document order. */
export function stale(state: State): ReadonlyArray<string> {
  const freshness = Freshness.compute(state);
  return Session.cells(state).flatMap((cell) => {
    const fresh = freshness.get(cell.id);
    return fresh === undefined || Freshness.isStale(fresh) || Freshness.isFailed(fresh)
      ? [cell.id]
      : [];
  });
}

/** A cell of an Arrow table as JSON: integers as numbers when exact, dates as text. */
const cellJson = (value: unknown): Schema.Json => {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "bigint") {
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  }
  if (Predicate.isDate(value)) {
    return value.toISOString();
  }
  if (Predicate.isUint8Array(value)) {
    return `<${value.byteLength} bytes>`;
  }
  if (
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return String(value);
};

/** A page of an Arrow IPC stream's rows as JSON objects, with its columns and row count. */
export function arrow(bytes: Uint8Array, offset: number, limit: number) {
  const table = Arrow.tableFromIPC(bytes);
  const fields = table.schema.fields;
  const rows: Array<Record<string, Schema.Json>> = [];
  for (let index = offset; index < Math.min(table.numRows, offset + limit); index++) {
    const row = table.get(index);
    rows.push(
      Object.fromEntries(
        fields.map((field) => [field.name, cellJson(row?.[field.name])]),
      ),
    );
  }
  return {
    columns: fields.map((field) => `${field.name}: ${String(field.type)}`),
    count: table.numRows,
    rows,
  };
}

/** Whether an execution of the notebook's current runtime bound `name`. */
export function boundInRuntime(state: State, name: string): boolean {
  const runtime = state.runtime?.id;
  return state.variables.values().some((variable) => {
    const execution = state.executions.get(variable.revision.execution_id);
    return (
      variable.name === name &&
      runtime !== undefined &&
      state.runs.get(execution?.run_id ?? "")?.runtime_id === runtime
    );
  });
}

/** The cells that define `name` and every cell downstream of them, in document order. */
export function downstream(state: State, name: string): ReadonlyArray<string> {
  const graph = Graph.build(state.document?.order ?? [], state.analysis);
  const children = new Map(graph.nodes.map((node) => [node.id, node.children]));
  const found = new Set(
    graph.nodes.flatMap((node) => (node.defs.includes(name) ? [node.id] : [])),
  );
  for (const id of found) {
    for (const child of children.get(id) ?? []) {
      found.add(child);
    }
  }
  return graph.nodes.flatMap((node) => (found.has(node.id) ? [node.id] : []));
}

/** The canvas the notebook keeps in its app config, or the default arrangement. */
export function canvas(state: State): Canvas.Canvas {
  return Canvas.read(state.document?.app_config ?? {});
}

/** The whole notebook as an agent reads it. */
export function notebook(state: State, options: Options = {}) {
  const document = state.document;
  return {
    notebook: state.notebook,
    document:
      document === null
        ? null
        : {
            etag: document.etag,
            saved: document.saved_etag === document.etag,
            order_etag: document.order_etag,
            app_config_etag: document.app_config_etag,
            app_config: Object.fromEntries(
              Object.entries(document.app_config).filter(
                // The canvas and the guide have fields of their own.
                ([key]) =>
                  key !== Canvas.key &&
                  key !== Guide.key &&
                  !key.startsWith("mori.links"),
              ),
            ),
          },
    runtime:
      state.runtime === null
        ? null
        : { id: state.runtime.id, status: state.runtime.state.status },
    languages: languages(state),
    cells: cells(state, options),
    bindings: [...state.bindings.values()],
    runs: state.runs
      .values()
      .filter((record) => record.state.status !== "completed")
      .map((record) => ({ id: record.id, status: record.state.status }))
      .toArray(),
    links:
      state.links === null
        ? []
        : Object.entries(state.links.links).map(([cell, link]) => ({
            cell,
            locator: link.locator,
            status: link.status,
            message: link.message,
            names: Object.entries(link.names).map(
              ([name, bound]) =>
                `${name} = ${bound.source} (${bound.state}, ${bound.freshness})`,
            ),
          })),
    canvas: canvas(state),
    attachments: [...state.attachments.values()].map((attachment) => ({
      kind: attachment.kind,
      name: attachment.name,
    })),
  };
}
