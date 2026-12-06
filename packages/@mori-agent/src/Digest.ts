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
import { Predicate, Schema } from "effect";
import * as Freshness from "@mori/clients/Freshness";
import * as Graph from "@mori/clients/Graph";
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import * as Session from "@mori/clients/Session";
import * as Bundle from "@mori/protocol/Bundle";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import * as Svg from "@mori/render/Svg";
import type * as Http from "@mori/protocol/Http";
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

/** The media types an agent reads best, most readable first. */
const readableTypes = ["text/markdown", "text/plain", "text/html", "image/svg+xml"];

/** The one representation of a bundle an agent reads best, or the output itself. */
function readable(value: MediaOutput): {
  readonly mimetype: string;
  readonly data: string;
} {
  const all = Bundle.representations(value);
  if (all === undefined) {
    return value;
  }
  const type =
    readableTypes.find((candidate) => all.has(candidate)) ?? [...all.keys()][0];
  return type === undefined ? value : { mimetype: type, data: all.get(type) ?? "" };
}

/** What an output shows, as text an agent can read. */
export function media(value: MediaOutput | null, limit = textLimit) {
  if (value === null) {
    return null;
  }
  const { mimetype, data } = readable(value);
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

/**
 * What one execution produced: its output, a table's identity, console, and inputs,
 * and `http`, the `mori.http` exchange its output describes, or null.
 */
export function results(state: State, execution: ExecutionOutput) {
  const produced = Session.results(state, execution.id);
  const output = produced.output;
  const shown = output === null ? undefined : Session.shown(output);
  const relation = shown?.relation;
  const preview = shown?.preview;
  const exchange = shown?.exchange;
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
        : media(shown?.media ?? null, relation === undefined ? textLimit : tableLimit),
    http: exchange ?? null,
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
            export: relation.export ?? [],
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
        manual: false,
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

/**
 * The ids of the cells a reference names: the cell with that id, else the cells with
 * that name, else the cells whose code defines a variable of that name.
 */
export function named(state: State, reference: string): ReadonlyArray<string> {
  if (state.cells.has(reference)) {
    return [reference];
  }
  const cells = Session.cells(state);
  const byName = cells.filter((cell) => cell.name === reference);
  if (byName.length > 0) {
    return byName.map((cell) => cell.id);
  }
  return cells.flatMap((cell) =>
    state.analysis?.cells[cell.id]?.defs.includes(reference) === true ? [cell.id] : [],
  );
}

/** How many single-character edits turn one name into another. */
const distance = (from: string, to: string) => {
  let previous = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (let row = 0; row < from.length; row++) {
    const next = [row + 1];
    for (let column = 0; column < to.length; column++) {
      next.push(
        Math.min(
          (previous[column + 1] ?? 0) + 1,
          (next[column] ?? 0) + 1,
          (previous[column] ?? 0) + (from[row] === to[column] ? 0 : 1),
        ),
      );
    }
    previous = next;
  }
  return previous[to.length] ?? 0;
};

/**
 * Says what a reference that names no cell could have meant: the closest cell name or
 * defined variable and the cell that defines it, or the cells there are.
 */
export function unmatched(state: State, reference: string): string {
  const cells = Session.cells(state);
  const candidates = cells.flatMap((cell) => [
    ...(cell.name === "_" ? [] : [{ text: cell.name, cell, variable: false }]),
    ...(state.analysis?.cells[cell.id]?.defs ?? []).map((text) => ({
      text,
      cell,
      variable: true,
    })),
  ]);
  const lower = reference.toLowerCase();
  const scored = candidates
    .map((candidate) => ({
      ...candidate,
      score: distance(lower, candidate.text.toLowerCase()),
    }))
    .toSorted((left, right) => left.score - right.score);
  const best = scored[0];
  const label = (cell: (typeof cells)[number]) =>
    cell.name === "_" ? `cell ${cell.id}` : `cell \`${cell.name}\``;
  if (
    best !== undefined &&
    best.score <= Math.max(2, Math.floor(reference.length / 3))
  ) {
    return best.variable
      ? `No cell is named \`${reference}\` or defines it. The closest match is \`${best.text}\`, which ${label(best.cell)} defines.`
      : `No cell is named \`${reference}\` or defines it. The closest match is ${label(best.cell)}.`;
  }
  const names = cells.map((cell) => (cell.name === "_" ? cell.id : cell.name));
  return `No cell is named \`${reference}\` or defines it. The cells are ${names.slice(0, 30).join(", ")}${names.length > 30 ? ", …" : ""}.`;
}

/** What to read of a notebook. */
export interface Options {
  /** The ids of the cells to read in full. */
  readonly cells?: ReadonlyArray<string> | undefined;
  /** Whether to read every cell in full. */
  readonly full?: boolean | undefined;
}

/**
 * How many characters of cells one read returns in full. The cells after the budget
 * runs out are named for the next read, and the first cell always comes whole.
 */
export const budget = 12_000;

/** The first line of a text, clipped to a line an overview can show. */
const line = (text: string, limit = 120) => {
  const first = text.trim().split("\n", 1)[0] ?? "";
  return first.length > limit || text.trim().includes("\n")
    ? `${first.slice(0, limit)}…`
    : first;
};

/** `1 row` or `4 rows`. */
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Whether a media type is a Vega or Vega-Lite spec, as marimo sends Altair charts. */
const vega = /^application\/vnd\.vega(?:-?lite)?\.v\d+\+json$/;

/** The mark and title of a Vega or Vega-Lite spec, which is all an overview names. */
const decodeSpec = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      mark: Schema.optionalKey(
        Schema.Union([
          Schema.String,
          Schema.Struct({ type: Schema.optionalKey(Schema.String) }),
        ]),
      ),
      title: Schema.optionalKey(
        Schema.Union([
          Schema.String,
          Schema.Struct({ text: Schema.optionalKey(Schema.String) }),
        ]),
      ),
    }),
  ),
);

/** What a chart spec or drawing shows, as `bar chart: Cups by hour`, or null for neither. */
function picture(value: MediaOutput): string | null {
  const all = Bundle.representations(value) ?? new Map([[value.mimetype, value.data]]);
  const spec = [...all.entries()].find(([mimetype]) => vega.test(mimetype))?.[1];
  if (spec !== undefined) {
    const parsed = decodeSpec(spec);
    if (parsed._tag === "None") {
      return "chart: a Vega spec that does not parse";
    }
    const { mark, title } = parsed.value;
    const type = typeof mark === "string" ? mark : mark?.type;
    const text = typeof title === "string" ? title : title?.text;
    return `${type === undefined ? "chart" : `${type} chart`}: ${text ?? "untitled"}`;
  }
  const html = all.get("text/html");
  const svg =
    all.get("image/svg+xml") ?? (html === undefined ? undefined : Svg.only(html));
  if (svg === undefined) {
    return null;
  }
  const declared = Svg.metadata(svg);
  const named = [declared.title, declared.description]
    .filter((part) => part !== undefined)
    .join(". ");
  return `${declared.kind ?? "drawing"}: ${named === "" ? htmlText(svg.replaceAll("<", " <")).replaceAll(/\s+/g, " ") : named}`;
}

/**
 * One line that says what an execution shows and names it, so an agent can tell cells
 * apart before it reads or renders one: `table: 4 rows × 3 columns (region, orders,
 * revenue)`, `line chart: Monthly recurring revenue`, `text: Subscription pricing`, the
 * error, the input it waits for, or its console's last line.
 */
export function summary(state: State, execution: ExecutionOutput): string | null {
  const error = failure(execution);
  if (error !== null) {
    return line(
      `error: ${error.name === null || error.name === "" ? error.message : `${error.name}: ${error.message}`}`,
    );
  }
  const produced = Session.results(state, execution.id);
  const waiting = produced.inputs.find((input) => input.status === "pending");
  if (waiting !== undefined) {
    return line(`waiting for input: ${waiting.prompt}`);
  }
  const output = produced.output;
  const exchange = output === null ? undefined : Session.shown(output).exchange;
  const shown = shownLine(state, execution);
  return exchange === undefined
    ? shown
    : line(
        shown === null ? exchanged(exchange) : `${exchanged(exchange)}; ${shown}`,
        200,
      );
}

/** An HTTP exchange in a few words: `GET 200, fresh until <time>`. */
const exchanged = (exchange: Http.Exchange) =>
  [
    `${exchange.method} ${exchange.status}`,
    ...(exchange.cache.revalidated ? ["revalidated"] : []),
    ...(exchange.cache.expires_at === null
      ? []
      : [`fresh until ${exchange.cache.expires_at}`]),
  ].join(", ");

/** The one line an execution's summary shows of its output and console. */
function shownLine(state: State, execution: ExecutionOutput): string | null {
  const produced = Session.results(state, execution.id);
  const output = produced.output;
  const read = output === null ? undefined : Session.shown(output);
  const relation = read?.relation;
  if (relation !== undefined) {
    const names = relation.columns.map((column) => column.name);
    return line(
      `table: ${relation.truncated === true ? `${relation.rows}+ rows` : count(relation.rows, "row")} × ${count(names.length, "column")} (${names.join(", ")})`,
    );
  }
  const drawn = read === undefined || read.media === null ? null : picture(read.media);
  if (drawn !== null) {
    return line(drawn);
  }
  const shown = read === undefined ? null : media(read.media);
  if (shown !== null && shown.text === null) {
    return `image: ${shown.mimetype}, ${"bytes" in shown ? shown.bytes : 0} bytes`;
  }
  if (shown !== null && shown.text.trim() !== "") {
    return line(`text: ${shown.text.trim().replace(/^#+\s*/, "")}`);
  }
  const console = produced.console
    .flatMap((entry) => (entry.content.kind === "text" ? [entry.content.text] : []))
    .join("")
    .trim();
  return console === "" ? null : line(`console: ${console.split("\n").at(-1) ?? ""}`);
}

/**
 * What a run of the stale cells needs to know of each cell: whether it needs a run,
 * and the manual cell it waits for, as `Freshness.held` finds it.
 */
const needs = (state: State) => {
  const freshness = Freshness.compute(state);
  const residency = Freshness.residency(state);
  const descriptions = syntax(state);
  const analysis = Session.analysis(state);
  const pending = (id: string) => {
    const fresh = freshness.get(id) ?? { status: "unexecuted" as const };
    return Freshness.needsRun(fresh, residency.get(id)) || Freshness.isFailed(fresh);
  };
  const waiting = Freshness.held(
    Session.cells(state).map((cell) => ({
      id: cell.id,
      parents: analysis?.cells[cell.id]?.parents ?? [],
      manual: descriptions.get(cell.id)?.manual === true,
      pending: pending(cell.id),
    })),
  );
  return { freshness, residency, descriptions, pending, waiting };
};

/** The cells in document order with what each needs, read once for the whole notebook. */
const described = (state: State) => {
  const { freshness, residency, descriptions, waiting } = needs(state);
  const executions = Freshness.cellExecutions(state.executions);
  const label = (id: string) => {
    const cell = state.cells.get(id);
    return cell === undefined || cell.name === "_" ? id : cell.name;
  };
  return Session.cells(state).map((cell) => {
    const description = descriptions.get(cell.id);
    const analysis = state.analysis?.cells[cell.id];
    const fresh = freshness.get(cell.id) ?? { status: "unexecuted" as const };
    const latest = executions.current.get(cell.id);
    const holder = waiting.get(cell.id);
    return {
      cell,
      description,
      defines: analysis?.defs ?? [],
      reads: analysis?.refs ?? [],
      fresh,
      held: residency.get(cell.id),
      waitsFor: holder === undefined ? null : label(holder),
      latest,
      result: executions.completed.get(cell.id) ?? latest,
    };
  });
};

type Described = ReturnType<typeof described>[number];

const parameters = (entry: Described) =>
  (entry.description?.parameters ?? []).map((parameter) => ({
    name: parameter.name,
    value: parameter.literal.value,
    kind: parameter.literal.kind,
  }));

/**
 * Marks a manual cell, which runs only when a run names it, as `manual: true`, and a
 * cell that waits for one with `waits_for` and its name, leaving other cells' entries
 * as they are.
 */
const marked = <A extends object>(entry: Described, shown: A) => {
  const manual =
    entry.description?.manual === true ? { ...shown, manual: true } : shown;
  return entry.waitsFor === null ? manual : { ...manual, waits_for: entry.waitsFor };
};

/** A cell as the overview lists it: what it is, what it defines and reads, and what its result is. */
const outline = (state: State, entry: Described) =>
  marked(entry, {
    id: entry.cell.id,
    name: entry.cell.name,
    language: entry.description?.language ?? MarimoSyntax.language,
    status: Freshness.describe(entry.fresh, entry.held),
    defines: entry.defines,
    reads: entry.reads,
    parameters: parameters(entry),
    output: entry.result === undefined ? null : summary(state, entry.result),
  });

/** A cell read in full: its code, etag, settings, parameters, and latest result. */
const detail = (state: State, entry: Described) =>
  marked(entry, {
    id: entry.cell.id,
    name: entry.cell.name,
    language: entry.description?.language ?? MarimoSyntax.language,
    embeds_sql: entry.description?.sql !== null && entry.description?.sql !== undefined,
    code: entry.cell.code,
    etag: entry.cell.etag,
    config: entry.cell.config,
    status: Freshness.describe(entry.fresh, entry.held),
    outdated_because: entry.fresh.status === "outdated" ? entry.fresh.detail : null,
    defines: entry.defines,
    reads: entry.reads,
    parameters: parameters(entry),
    result: entry.result === undefined ? null : results(state, entry.result),
    running:
      entry.latest !== undefined && entry.latest !== entry.result
        ? { execution_id: entry.latest.id, status: entry.latest.state.status }
        : null,
  });

/**
 * Takes items in order until their JSON outgrows {@link budget}, always taking the
 * first, and returns the rest.
 */
export function page<A>(items: ReadonlyArray<A>, limit = budget) {
  const taken: Array<A> = [];
  let size = 0;
  for (const [index, item] of items.entries()) {
    size += JSON.stringify(item).length;
    if (index > 0 && size > limit) {
      return { taken, rest: items.slice(index) };
    }
    taken.push(item);
  }
  return { taken, rest: [] as ReadonlyArray<A> };
}

/**
 * The cells a read returns. Without `cells` or `full`, an overview of every cell. With
 * them, those cells in full, as many as {@link budget} allows, with the ids of the
 * cells left for the next read in `more`.
 */
export function cells(state: State, options: Options = {}) {
  const all = described(state);
  const wanted = new Set(options.cells ?? []);
  if (options.full !== true && wanted.size === 0) {
    return {
      overview: true,
      cells: all.map((entry) => outline(state, entry)),
      more: [] as ReadonlyArray<string>,
    };
  }
  const chosen = all.filter(
    (entry) => options.full === true || wanted.has(entry.cell.id),
  );
  const { taken, rest } = page(chosen.map((entry) => detail(state, entry)));
  return { overview: false, cells: taken, more: rest.map((cell) => cell.id) };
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

/**
 * The cells a run of the stale cells reaches, in document order: those that never ran,
 * are outdated, failed, or hold values the live runtime does not, other than manual
 * cells, which run only when the caller names them, and the cells that wait for one.
 */
export function stale(state: State): ReadonlyArray<string> {
  const { descriptions, pending, waiting } = needs(state);
  return Session.cells(state).flatMap((cell) =>
    descriptions.get(cell.id)?.manual !== true &&
    !waiting.has(cell.id) &&
    pending(cell.id)
      ? [cell.id]
      : [],
  );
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

/**
 * The cells that define `name` and every cell downstream of them, in document order,
 * other than manual cells, which run only when the caller names them, and the cells
 * that read one of those.
 */
export function downstream(state: State, name: string): ReadonlyArray<string> {
  const graph = Graph.build(state.document?.order ?? [], state.analysis);
  const described = syntax(state);
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const reached = new Set(
    graph.nodes.flatMap((node) => (node.defs.includes(name) ? [node.id] : [])),
  );
  for (const id of reached) {
    if (described.get(id)?.manual !== true) {
      for (const child of nodes.get(id)?.children ?? []) {
        reached.add(child);
      }
    }
  }
  const left = new Set([...reached].filter((id) => described.get(id)?.manual === true));
  for (let changed = true; changed;) {
    changed = false;
    for (const id of reached) {
      if (
        !left.has(id) &&
        (nodes.get(id)?.parents ?? []).some((parent) => left.has(parent))
      ) {
        left.add(id);
        changed = true;
      }
    }
  }
  return graph.nodes.flatMap((node) =>
    reached.has(node.id) && !left.has(node.id) ? [node.id] : [],
  );
}

/** The canvas the notebook keeps in its app config, or the default arrangement. */
export function canvas(state: State): Canvas.Canvas {
  return Canvas.read(state.document?.app_config ?? {});
}

/** What to call next after a read that left cells out or gave only the overview. */
const next = (read: ReturnType<typeof cells>) =>
  read.overview
    ? "Pass `cells` with ids or names for their code, etag, and full result, which notebook_edit needs, or `full: true` for every cell."
    : read.more.length === 0
      ? null
      : `${read.more.length} more ${read.more.length === 1 ? "cell" : "cells"} did not fit. Call notebook_read with \`cells\` set to \`more\` for them.`;

/** The whole notebook as an agent reads it. */
export function notebook(state: State, options: Options = {}) {
  const document = state.document;
  const read = cells(state, options);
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
    cells: read.cells,
    more: read.more,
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
    next: next(read),
  };
}
