/**
 * The backend of one Hurl notebook: plans runs, runs each cell's entries with one
 * `hurl` process, and keeps the values cells capture for the cells that read them.
 *
 * A run evaluates the requested cells, the cells that read from them when the notebook
 * runs dependents automatically, and every ancestor whose result is not current, in
 * dependency order. A manual cell, one that changes something on the server, runs only
 * when the run names it: it joins no run as a dependent or an ancestor. A dependent
 * whose manual ancestor needs a run stays out of the run and keeps its last result, as
 * the protocol lets a runtime leave dependents out, and a requested cell that needs
 * one completes `skipped` with the reason `manual`.
 *
 * Each cell's process passes the values its templates read as variables and shares
 * the runtime's cookie jar, so a session cookie a login sets reaches every later
 * request until the runtime stops. Secret values never leave the host: they reach Hurl
 * through a private file, and mori replaces them by `***` in every text it keeps from
 * a run, such as captured values, error messages, and response bodies. Before a cell
 * runs, its requests and options pass the host's policy, as `policy.ts` describes.
 * Cancelling a run interrupts its fiber, which ends the process.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import * as Value from "@mori/core/Value";
import * as Bundle from "@mori/protocol/Bundle";
import * as Query from "@mori/relations/Query";
import type * as Rows from "@mori/relations";
import { Effect, Fiber, FileSystem, Result, Schema, Scope, Semaphore } from "effect";
import type { Context, Duration, Path } from "effect";
import type { ChildProcessSpawner } from "effect/process";
import { marked } from "marked";
import * as Graph from "@mori/core/Graph";
import * as Analysis from "../Analysis.ts";
import * as Hurl from "../Hurl.ts";
import * as Policy from "./policy.ts";
import * as Response from "./response.ts";

/** Whether running a cell runs the cells that read from it, as in marimo. */
type OnCellChange = "autorun" | "lazy";

/** The services a run needs on Node. */
type Platform =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

/** Identifies Hurl source exactly, under a scheme of its own. */
export const fingerprint = (code: string): string =>
  "hurl-v1:" + NodeCrypto.createHash("sha256").update(code).digest("hex");

/** What a notebook's backend needs from its host. */
export interface Options {
  readonly binaries: Hurl.Binaries;
  readonly platform: Context.Context<Platform>;
  readonly onCellChange: OnCellChange;
  /** The directory request body files resolve against: the notebook's own. */
  readonly root: () => string;
  /** Reads a cell's code, sharing parses across the host's notebooks. */
  readonly cell: (code: string) => Effect.Effect<Analysis.Cell>;
  /** Values every cell reads by name, such as the base URL of an API. */
  readonly variables: ReadonlyMap<string, Hurl.Json>;
  /** Secret values every cell reads by name, which mori never shows. */
  readonly secrets: ReadonlyMap<string, string>;
  /** The URL prefixes requests may reach, or undefined for any HTTP or HTTPS URL. */
  readonly allow: ReadonlyArray<Policy.Prefix> | undefined;
  /** Whether a cell may set the `[Options]` that read files of the host. */
  readonly hostFiles: boolean;
  readonly timeout: Duration.Duration;
  readonly save?: Backend.Backend["save"];
  readonly spool?: Transfer.Spool | undefined;
}

/** The inputs a cell's last successful execution read, to tell whether it is current. */
interface Current {
  readonly fingerprint: string;
  readonly inputs: Readonly<Record<string, Protocol.Revision | null>>;
}

/** The run the backend is working on, and the fiber that works on it. */
interface Active {
  readonly runId: Protocol.RunId;
  fiber: Fiber.Fiber<void> | undefined;
}

interface Skip {
  readonly reason: "upstream-failed" | "disabled" | "manual";
  readonly cause: Protocol.CellId;
}

/** A failure a cell reports. */
class CellFailure extends Schema.TaggedError<CellFailure>()("CellFailure", {
  name: Schema.String,
  kind: Schema.String,
  message: Schema.String,
  line: Schema.NullOr(Schema.Number),
  traceback: Schema.NullOr(Schema.String),
}) {}

const fail = (
  name: string,
  kind: string,
  message: string,
  line: number | null = null,
  traceback: string | null = null,
) => new CellFailure({ name, kind, message, line, traceback });

const failed = (failure: CellFailure, code: string): Protocol.ExecutionOutcome => {
  const text = failure.line === null ? undefined : code.split("\n")[failure.line];

  return {
    kind: "failed",
    error: {
      kind: failure.kind,
      source: "hurl",
      severity: "error",
      message: failure.message,
      range:
        failure.line === null || text === undefined
          ? null
          : {
              start: { line: failure.line, character: 0 },
              end: { line: failure.line, character: text.length },
            },
      name: failure.name,
      traceback:
        failure.traceback === null
          ? null
          : { mimetype: "text/plain", data: failure.traceback },
      related: [],
    },
  };
};

const diagnosed = (diagnostic: Graph.Diagnostic): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: { ...diagnostic, name: null, traceback: null },
});

const same = (a: Protocol.Revision | null | undefined, b: Protocol.Revision | null) =>
  (a ?? null) === null
    ? b === null
    : b !== null && a?.execution_id === b.execution_id && a.update === b.update;

/** The JSON type of a value, as the variables view shows it. */
const typeOf = (value: Hurl.Json) =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? Table.isRecords(value)
        ? "table"
        : "list"
      : typeof value === "object"
        ? "object"
        : typeof value;

/** A short JSON preview of a value. */
const previewOf = (value: Hurl.Json) => {
  if (Array.isArray(value)) {
    return (
      value.length.toLocaleString("en-US") + (value.length === 1 ? " item" : " items")
    );
  }
  const text = JSON.stringify(value);

  return text.length > 120 ? text.slice(0, 119) + "…" : text;
};

/**
 * A value as Hurl infers it from `[Options]` variable text: a boolean, null, a
 * number, a quoted string without its quotes, or the text itself.
 */
function inferred(text: string): Hurl.Json {
  if (text === "true" || text === "false") {
    return text === "true";
  }
  if (text === "null") {
    return null;
  }
  if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(text) && Number.isFinite(Number(text))) {
    return Number(text);
  }
  return text.length >= 2 && text.startsWith('"') && text.endsWith('"')
    ? text.slice(1, -1)
    : text;
}

const template = /\{\{\s*([\p{L}\p{N}_-]+)\s*\}\}/gu;

/** Text with each template that names a known value replaced by that value's text. */
const render = (text: string, known: (name: string) => Hurl.Json | undefined) =>
  text.replaceAll(template, (whole, name: string) => {
    const value = known(name);

    return value === undefined
      ? "\u0000"
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
  });

const refused = (error: Transfer.TransferError) =>
  fail("TransferError", "transfer", error.message);

const isJson = Schema.is(Schema.Json);

/**
 * What Hurl's functions write, in a URL mori checks: a UUID and a date of the shapes
 * Hurl writes.
 */
const functionValues: ReadonlyMap<string, string> = new Map([
  ["newUuid", "00000000-0000-4000-8000-000000000000"],
  ["newDate", "2000-01-01T00:00:00.000000Z"],
]);

/** The outcome of a cell a run skips. */
const skipOutcome = (skip: Skip, cell: Document.Cell): Protocol.ExecutionOutcome => ({
  kind: "skipped",
  reason: skip.reason,
  message:
    skip.cause === cell.id
      ? "This cell is disabled."
      : skip.reason === "manual"
        ? `Cell ${skip.cause} changes the server, so it runs only when you run it. Run it first.`
        : skip.reason === "disabled"
          ? "A cell this one reads from is disabled."
          : "A cell this one reads from did not complete.",
  related:
    skip.cause === cell.id
      ? []
      : [
          {
            cell_id: skip.cause,
            range: null,
            message:
              skip.reason === "manual"
                ? "Runs only when you run it"
                : "Did not complete",
          },
          { cell_id: cell.id, range: null, message: "Reads from it" },
        ],
});

/** Builds the backend of one notebook. */
export const make = (options: Options): Backend.Make =>
  Effect.fnUntraced(function* (ctx) {
    const scope = yield* Scope.Scope;
    const permit = yield* Semaphore.make(1);
    const report = (event: Backend.Event) => Effect.runSync(ctx.report(event));
    const provided = new Set([...options.variables.keys(), ...options.secrets.keys()]);
    const secretValues = [...options.secrets.values()]
      .filter((value) => value !== "")
      .sort((a, b) => b.length - a.length);
    /** Replaces every secret value in text with `***`, as Hurl does in its logs. */
    const redact = (text: string) =>
      secretValues.reduce((done, secret) => done.replaceAll(secret, "***"), text);
    const redactJson = (value: Hurl.Json): Hurl.Json =>
      typeof value === "string"
        ? redact(value)
        : Array.isArray(value)
          ? value.map(redactJson)
          : value !== null && typeof value === "object"
            ? Object.fromEntries(
                Object.entries(value).map(([key, item]) => [
                  redact(key),
                  redactJson(item),
                ]),
              )
            : value;

    /** Which cell's execution bound each name, the revision, and the value. */
    const owners = new Map<string, Protocol.CellId>();
    const revisions = new Map<string, Protocol.Revision>();
    const values = new Map<string, Hurl.Json>();
    const currents = new Map<string, Current>();
    const relations = new Map<
      string,
      { readonly runId: string; readonly rows: Rows.Snapshot }
    >();
    let runtime: {
      readonly id: Protocol.RuntimeId;
      readonly directory: string;
    } | null = null;
    let active: Active | null = null;
    let committed = ctx.document;

    const platformed = <A, E>(effect: Effect.Effect<A, E, Platform>) =>
      Effect.provide(effect, options.platform);

    const graphOf = Effect.fnUntraced(function* (document: Document.State) {
      const sources = new Map<string, Analysis.Cell>();

      for (const cell of document.cells.values()) {
        sources.set(cell.id, yield* options.cell(cell.code));
      }
      return Graph.analyze(document, sources, {
        source: "hurl",
        spool: options.spool !== undefined,
        transfer: "mori.load and mori.export",
        provided: (name) => provided.has(name),
        isPrivate: () => false,
      });
    });

    const forget = (names: Iterable<string>) => {
      for (const name of names) {
        owners.delete(name);
        revisions.delete(name);
        values.delete(name);
      }
    };

    /** Forgets names whose cell left `document` or no longer defines them. */
    const prune = (document: Document.State, graph: Graph.Graph<Analysis.Cell>) => {
      const gone = [...owners].flatMap(([name, owner]) =>
        document.cells.has(owner) && (graph.cells[owner]?.defs ?? []).includes(name)
          ? []
          : [name],
      );

      forget(gone);
      for (const name of gone) {
        if (runtime !== null) {
          report(Backend.Event.VariableUnbound({ runtimeId: runtime.id, name }));
        }
      }
      for (const id of currents.keys()) {
        if (!document.cells.has(id)) {
          currents.delete(id);
        }
      }
    };

    /** Whether a cell's last result still holds once the run evaluates `rerun`. */
    const currency = (
      document: Document.State,
      graph: Graph.Graph<Analysis.Cell>,
      rerun: ReadonlySet<string>,
    ) => {
      const memo = new Map<string, boolean>();

      const check = (id: string): boolean => {
        const known = memo.get(id);

        if (known !== undefined) {
          return known;
        }
        memo.set(id, false);
        const cell = document.cells.get(id);
        const last = currents.get(id);
        const analysis = graph.cells[id];
        const refs = analysis?.refs ?? [];
        const valid =
          !rerun.has(id) &&
          cell !== undefined &&
          last !== undefined &&
          analysis !== undefined &&
          !cell.config.disabled &&
          Graph.blocking(analysis) === undefined &&
          last.fingerprint === cell.code_fingerprint &&
          Object.keys(last.inputs).length === refs.length &&
          refs.every((name) => same(revisions.get(name), last.inputs[name] ?? null)) &&
          analysis.defs.every((name) => owners.get(name) === id) &&
          (analysis.parents ?? []).every(check);

        memo.set(id, valid);
        return valid;
      };

      return check;
    };

    /**
     * The cells a run evaluates, in order, and the cells a manual ancestor keeps from
     * running, each with that ancestor.
     */
    const plan = (run: Backend.CellRun, graph: Graph.Graph<Analysis.Cell>) => {
      const manual = (id: string) => graph.sources.get(id)?.manual === true;
      const requested = new Set<string>(run.cellIds);
      const selected = new Set<string>(requested);
      const waiting = new Map<string, Protocol.CellId>();
      const settled = currency(run.document, graph, requested);
      const holding = new Map<string, boolean>();
      /** Whether a manual cell the run does not name needs a run before `id` can run. */
      const held = (id: string): boolean => {
        const known = holding.get(id);

        if (known !== undefined) {
          return known;
        }
        holding.set(id, false);
        const found = (graph.cells[id]?.parents ?? []).some(
          (parent) =>
            !requested.has(parent) &&
            !settled(parent) &&
            (manual(parent) || held(parent)),
        );

        holding.set(id, found);
        return found;
      };

      if (options.onCellChange === "autorun") {
        const children = new Map<string, Array<string>>();

        for (const [id, cell] of Object.entries(graph.cells)) {
          for (const parent of cell.parents ?? []) {
            children.set(parent, [...(children.get(parent) ?? []), id]);
          }
        }
        for (const id of selected) {
          for (const child of children.get(id) ?? []) {
            if (!manual(child) && !held(child)) {
              selected.add(child);
            }
          }
        }
      }
      const check = currency(run.document, graph, selected);

      for (const id of selected) {
        for (const parent of graph.cells[id]?.parents ?? []) {
          if (selected.has(parent) || check(parent)) {
            continue;
          }
          if (manual(parent)) {
            if (!waiting.has(id)) {
              waiting.set(id, Protocol.Schemas.CellId.make(parent));
            }
          } else {
            selected.add(parent);
          }
        }
      }

      return {
        cells: Graph.topological(graph, selected, [
          ...run.document.cells.keys(),
        ]).flatMap((id) => run.document.cells.get(id) ?? []),
        waiting,
      };
    };

    /** The value a template of the cell reads, from a cell, the host, or a secret. */
    const known = (name: string): Hurl.Json | undefined =>
      owners.has(name) ? values.get(name) : options.variables.get(name);

    /**
     * Refuses an option the host does not allow, and with `allow`, a request outside
     * the allowed URLs or whose URL reads a name the cell itself sets, before any is
     * sent.
     */
    const permitted = Effect.fnUntraced(function* (cell: Analysis.Cell) {
      const { allow, hostFiles } = options;
      const option = Policy.refused(cell.entries, { allow, hostFiles });

      if (option !== undefined) {
        return yield* fail("BlockedRequest", "blocked", option);
      }
      if (allow === undefined) {
        return;
      }
      const listed = allow.map((prefix) => prefix.text).join(", ");

      for (const { request } of cell.entries) {
        const local = [...request.url.matchAll(template)]
          .map((match) => match[1] ?? "")
          .find((name) => cell.defs.includes(name));

        if (local !== undefined) {
          return yield* fail(
            "BlockedRequest",
            "blocked",
            `This host allows requests to ${listed} only, and ${request.url} reads ${local}, which the cell sets after mori checks the URL`,
          );
        }
        const url = render(
          request.url,
          (name) =>
            known(name) ?? options.secrets.get(name) ?? functionValues.get(name),
        );

        if (!Policy.permits(allow, url)) {
          return yield* fail(
            "BlockedRequest",
            "blocked",
            `This host allows requests to ${listed} only, and ${request.url} is not under one`,
          );
        }
      }
    });

    /** The variables a cell's process receives, failing for a name nothing binds. */
    const inputs = Effect.fnUntraced(function* (
      cell: Analysis.Cell,
      graph: Graph.Graph<Analysis.Cell>,
    ) {
      const variables = new Map(options.variables);

      for (const name of cell.reads) {
        const value = known(name);

        if (value !== undefined) {
          variables.set(name, value);
        } else if (!options.secrets.has(name)) {
          const definer = Object.entries(graph.cells).find(([, analysis]) =>
            analysis.defs.includes(name),
          )?.[0];

          return yield* fail(
            "UndefinedVariable",
            "undefined-variable",
            definer === undefined
              ? `{{${name}}} is not defined by any cell or by the host`
              : `{{${name}}} has no value yet: run cell ${definer}, which defines it`,
          );
        }
      }
      return variables;
    });

    /** Runs the entries of a request cell and reports what it shows. */
    const request = Effect.fnUntraced(function* (
      cell: Document.Cell,
      parsed: Analysis.Cell,
      graph: Graph.Graph<Analysis.Cell>,
      executionId: Protocol.ExecutionId,
      runId: Protocol.RunId,
      directory: string,
    ) {
      yield* permitted(parsed);
      const variables = yield* inputs(parsed, graph);
      const ran = yield* platformed(
        Hurl.run(options.binaries, {
          code: cell.code,
          root: options.root(),
          directory,
          variables,
          secrets: options.secrets,
          timeout: options.timeout,
        }),
      ).pipe(
        Effect.mapError((error) =>
          fail("HurlError", "exception", redact(error.message)),
        ),
      );
      const file = /-->\s+(\S+?cell\.hurl):/.exec(ran.stderr)?.[1];
      // The runtime's directory holds the cookie jar the commands name, which is
      // mori's own detail, so console lines show the jar by its file name.
      const clean = (text: string) =>
        redact(file === undefined ? text : text.replaceAll(file, cell.id)).replaceAll(
          directory + "/",
          "",
        );
      const entries = ran.entries.map((entry) => ({
        ...entry,
        calls: entry.calls.map((call) => ({
          ...call,
          request: { ...call.request, url: redact(call.request.url) },
        })),
        captures: entry.captures.map((capture) => ({
          name: capture.name,
          value: redactJson(capture.value),
        })),
      }));

      for (const entry of entries) {
        report(
          Backend.Event.ConsoleAppended({
            executionId,
            content: {
              kind: "text",
              stream: "stdout",
              text: clean(entry.curl_cmd) + "\n",
            },
          }),
        );
      }
      const calls = entries.flatMap((entry) => entry.calls);
      const last = calls.at(-1);

      if (last !== undefined) {
        const body =
          last.response.body === undefined
            ? undefined
            : ran.bodies.get(last.response.body);
        const shown = Response.show(last, body, calls.length, redact);

        if (shown.rows !== undefined) {
          relations.set(executionId, { runId, rows: shown.rows });
        }
        report(
          Backend.Event.OutputDisplayed({
            executionId,
            media: shown.media,
            relation:
              shown.rows === undefined
                ? undefined
                : {
                    revision: executionId,
                    columns: shown.rows.columns,
                    rows: shown.rows.data.length,
                  },
          }),
        );
      }

      const assert = entries
        .flatMap((entry) => entry.asserts)
        .find((item) => !item.success);

      if (ran.code !== 0) {
        if (assert !== undefined) {
          const message = clean(assert.message ?? "An assert failed");

          return yield* fail(
            "AssertError",
            "assert",
            Hurl.problem(message).message,
            assert.line - 1,
            message,
          );
        }
        const found = Hurl.problem(clean(ran.stderr));
        const timeout = /timed out|\(28\)/i.test(found.message);

        return yield* fail(
          timeout ? "TimeoutError" : "HttpError",
          timeout ? "timeout" : "exception",
          found.message,
          found.line,
          clean(ran.stderr).trim() || null,
        );
      }

      const bound = new Map<string, Hurl.Json>();

      for (const variable of Analysis.optionVariables(parsed.entries)) {
        bound.set(
          variable.name,
          inferred(
            render(variable.value, (name) => bound.get(name) ?? variables.get(name)),
          ),
        );
      }
      for (const capture of entries.flatMap((entry) => entry.captures)) {
        bound.set(capture.name, capture.value);
      }
      return [...bound].flatMap(([name, value]) =>
        parsed.defs.includes(name) ? [{ name, value }] : [],
      );
    });

    /** Runs a load or export form. */
    const transfer = Effect.fnUntraced(function* (
      form: Analysis.Form,
      executionId: Protocol.ExecutionId,
    ) {
      const spool = options.spool;

      if (spool === undefined) {
        return yield* fail(
          "TransferError",
          "transfer",
          "This host has no spool, so mori.load and mori.export cannot run here",
        );
      }
      if (form.kind === "load") {
        if (form.handle === null) {
          return yield* fail(
            "TransferError",
            "transfer",
            "mori has not transferred " + form.name + " to hurl",
          );
        }
        const text = yield* spool
          .load({ notebookId: ctx.notebookId, handle: form.handle })
          .pipe(Effect.mapError(refused));
        const decoded = Transfer.decode(text);

        if (Result.isFailure(decoded)) {
          return yield* fail("TransferError", "transfer", decoded.failure);
        }
        const value = decoded.success;

        if (!isJson(value)) {
          return yield* fail("TransferError", "transfer", "The value is not JSON");
        }

        report(
          Backend.Event.OutputDisplayed({
            executionId,
            media: { mimetype: "text/plain", data: previewOf(value) },
          }),
        );
        return [{ name: form.name, value }];
      }
      const value = values.get(form.name);

      if (value === undefined) {
        return yield* fail(
          "TransferError",
          "transfer",
          form.name + " is not bound in hurl",
        );
      }
      const target = { notebookId: ctx.notebookId, name: form.name };
      let receipt: Effect.Effect<Protocol.Media, Transfer.TransferError>;

      if (Table.isRecords(value) && spool.captureTable !== undefined) {
        const chunks = yield* Effect.try({
          try: () => Table.records(value).chunks,
          catch: (error) => fail("TransferError", "transfer", String(error)),
        });

        receipt = spool.captureTable({ ...target, chunks });
      } else {
        const encoded = Transfer.encode(value, spool.limit);

        if (Result.isFailure(encoded)) {
          return yield* fail("TransferError", "transfer", encoded.failure);
        }
        receipt = spool.capture({ ...target, json: encoded.success });
      }
      const media = yield* receipt.pipe(Effect.mapError(refused));

      report(Backend.Event.OutputDisplayed({ executionId, media }));
      return [];
    });

    /** Evaluates one cell and answers the names it binds with their values. */
    const evaluate = (
      cell: Document.Cell,
      parsed: Analysis.Cell,
      graph: Graph.Graph<Analysis.Cell>,
      executionId: Protocol.ExecutionId,
      runId: Protocol.RunId,
    ): Effect.Effect<
      ReadonlyArray<{ readonly name: string; readonly value: Hurl.Json }>,
      CellFailure
    > => {
      const directory = runtime?.directory;

      if (directory === undefined) {
        return Effect.fail(
          fail("RuntimeError", "exception", "The runtime has stopped"),
        );
      }
      if (parsed.form !== null) {
        return transfer(parsed.form, executionId);
      }
      if (parsed.markdown !== null) {
        report(
          Backend.Event.OutputDisplayed({
            executionId,
            media: Bundle.make({
              "text/html": `<div class="markdown">${marked.parse(parsed.markdown, { async: false })}</div>`,
              "text/markdown": parsed.markdown,
            }),
          }),
        );
        return Effect.succeed([]);
      }
      if (parsed.entries.length === 0) {
        return Effect.succeed([]);
      }
      return request(cell, parsed, graph, executionId, runId, directory);
    };

    const runCells = Effect.fnUntraced(function* (run: Backend.CellRun) {
      const graph = yield* graphOf(run.document);

      prune(run.document, graph);
      const { cells, waiting } = plan(run, graph);
      const executions = cells.map((cell) => ({
        id: Ids.execution(),
        cellId: cell.id,
        codeFingerprint: cell.code_fingerprint,
      }));
      const planned = new Set(cells.map((cell) => cell.id));

      forget(
        [...owners].flatMap(([name, owner]) => (planned.has(owner) ? [name] : [])),
      );
      for (const id of planned) {
        currents.delete(id);
      }
      report(Backend.Event.Planned({ runId: run.runId, executions }));
      const skipped = new Map<string, Skip>();
      let outcome: "succeeded" | "failed" = "succeeded";

      for (const [index, cell] of cells.entries()) {
        const executionId = executions[index]?.id;

        if (executionId === undefined) {
          continue;
        }
        const analysis = graph.cells[cell.id];
        const parsed = graph.sources.get(cell.id);
        const refs = analysis?.refs ?? [];
        const dependsOn = Object.fromEntries(
          refs.map((name) => [name, revisions.get(name) ?? null]),
        );
        const blocked = Graph.blocking(analysis);
        const held = waiting.get(cell.id);
        const upstream = (analysis?.parents ?? []).flatMap(
          (parent) => skipped.get(parent) ?? [],
        );
        const skip: Skip | undefined = cell.config.disabled
          ? { reason: "disabled", cause: cell.id }
          : held !== undefined
            ? { reason: "manual", cause: held }
            : blocked === undefined
              ? upstream[0]
              : undefined;

        if (skip !== undefined) {
          skipped.set(cell.id, skip);
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: skipOutcome(skip, cell),
            }),
          );
          continue;
        }

        report(Backend.Event.Started({ executionId }));

        if (blocked !== undefined || parsed === undefined) {
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: diagnosed(
                blocked ?? {
                  source: "hurl",
                  kind: "syntax-error",
                  severity: "error",
                  message: "The cell does not parse",
                  range: null,
                  related: [],
                },
              ),
            }),
          );
          outcome = "failed";
          skipped.set(cell.id, { reason: "upstream-failed", cause: cell.id });
          continue;
        }

        const ended = yield* Effect.result(
          evaluate(cell, parsed, graph, executionId, run.runId),
        );

        if (Result.isFailure(ended)) {
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: failed(ended.failure, cell.code),
            }),
          );
          outcome = "failed";
          skipped.set(cell.id, { reason: "upstream-failed", cause: cell.id });
          continue;
        }

        for (const { name, value } of ended.success) {
          owners.set(name, cell.id);
          revisions.set(name, { execution_id: executionId, update: 0 });
          values.set(name, value);
          report(
            Backend.Event.VariableBound({
              executionId,
              name,
              type: typeOf(value),
              preview: previewOf(value),
            }),
          );
        }
        currents.set(cell.id, {
          fingerprint: cell.code_fingerprint,
          inputs: dependsOn,
        });
        report(
          Backend.Event.Completed({
            executionId,
            dependsOn,
            outcome: { kind: "succeeded" },
          }),
        );
      }

      report(Backend.Event.RunDone({ runId: run.runId, outcome }));
    });

    /** Runs scratch Hurl against every value the runtime holds, binding nothing. */
    const execute = Effect.fnUntraced(function* (run: Backend.CodeRun) {
      const executionId = Ids.execution();
      const scratch = Protocol.Schemas.CellId.make("scratch");

      report(
        Backend.Event.Planned({
          runId: run.runId,
          executions: [
            {
              id: executionId,
              cellId: null,
              codeFingerprint: Protocol.Schemas.CodeFingerprint.make(
                fingerprint(run.code),
              ),
            },
          ],
        }),
      );
      report(Backend.Event.Started({ executionId }));
      const parsed = yield* options.cell(run.code);
      const graph = yield* graphOf(committed);
      const cell: Document.Cell = {
        id: scratch,
        code: run.code,
        name: "scratch",
        config: {
          column: null,
          disabled: false,
          hide_code: false,
          expand_output: false,
        },
        etag: Protocol.Schemas.Etag.make("scratch"),
        version: 0,
        code_fingerprint: Protocol.Schemas.CodeFingerprint.make(fingerprint(run.code)),
      };
      const ended = yield* Effect.result(
        parsed.error === null
          ? evaluate(cell, parsed, graph, executionId, run.runId)
          : Effect.fail(
              fail(
                "SyntaxError",
                "syntax-error",
                parsed.error.message,
                parsed.error.range?.start.line ?? null,
              ),
            ),
      );

      report(
        Backend.Event.Completed({
          executionId,
          outcome: Result.isFailure(ended)
            ? failed(ended.failure, run.code)
            : { kind: "succeeded" },
        }),
      );
      report(
        Backend.Event.RunDone({
          runId: run.runId,
          outcome: Result.isFailure(ended) ? "failed" : "succeeded",
        }),
      );
    });

    /** Runs `work` as the active run, one at a time, without blocking the command. */
    const activate = (runId: Protocol.RunId, work: Effect.Effect<void>) =>
      Effect.suspend(() => {
        const state: Active = { runId, fiber: undefined };

        active = state;
        return work.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() =>
              report(Backend.Event.RunDone({ runId, outcome: "cancelled" })),
            ),
          ),
          permit.withPermits(1),
          Effect.ensuring(
            Effect.sync(() => {
              if (active === state) {
                active = null;
              }
            }),
          ),
          Effect.forkIn(scope),
          Effect.tap((fiber) =>
            Effect.sync(() => {
              state.fiber = fiber;
            }),
          ),
          Effect.asVoid,
        );
      });

    /** Interrupts the active run and waits until its process ended. */
    const halt = Effect.suspend(() => {
      const fiber = active?.fiber;

      return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
    });

    const close = Effect.suspend(() => {
      const open = runtime;

      runtime = null;
      owners.clear();
      revisions.clear();
      values.clear();
      currents.clear();
      return open === null
        ? Effect.void
        : platformed(
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;

              yield* fs.remove(open.directory, { recursive: true, force: true });
            }),
          ).pipe(Effect.ignore);
    });

    yield* Effect.addFinalizer(() => Effect.andThen(halt, close));

    const backend: Backend.Backend = {
      queryRelation: (executionId, revision, query) =>
        Effect.sync(() => {
          const entry = relations.get(executionId);

          return entry && revision === executionId
            ? Query.query(entry.rows, query)
            : null;
        }),
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const version = yield* Hurl.version(options.binaries);

          // The directory belongs to the runtime from the moment it exists, so `close`
          // removes it whatever ends the runtime.
          yield* Effect.uninterruptible(
            Effect.map(
              fs.makeTempDirectory({
                directory: NodeOs.tmpdir(),
                prefix: "mori-hurl-",
              }),
              (directory) => {
                runtime = { id: runtimeId, directory };
              },
            ),
          );
          report(Backend.Event.Running({ runtimeId, version: "Hurl " + version }));
        }).pipe(
          platformed,
          Effect.catch((error) =>
            Effect.sync(() =>
              report(Backend.Event.Exited({ runtimeId, reason: error.message })),
            ),
          ),
        ),
      stop: (runtimeId) =>
        Effect.gen(function* () {
          yield* halt;
          yield* permit.withPermits(1)(close);
          report(Backend.Event.Stopped({ runtimeId }));
        }).pipe(Effect.forkIn(scope), Effect.asVoid),
      runCells: (run) => activate(run.runId, runCells(run)),
      execute: (run) => activate(run.runId, execute(run)),
      cancel: (runId) => (active?.runId === runId ? halt : Effect.void),
      interrupt: halt,
      replyInput: (inputId) =>
        Effect.fail(
          new Protocol.Problems.NotFoundProblem({ detail: `No input ${inputId}` }),
        ),
      forget: (runId) =>
        Effect.sync(() => {
          for (const [executionId, entry] of relations) {
            if (entry.runId === runId) {
              relations.delete(executionId);
            }
          }
        }),
      analyze: (document) =>
        Effect.map(graphOf(document), (graph) => {
          committed = document;
          return graph.cells;
        }),
      syntax: { language: "hurl", describe: Analysis.describe },
      readValue: (name, revision, accept) =>
        Effect.sync(() => {
          const value = values.get(name);

          if (value === undefined || !same(revisions.get(name), revision)) {
            return null;
          }
          const records = Table.isRecords(value);
          const encoding: Value.Capture["encoding"] = records ? "arrow" : "json";

          if (!Value.accepts(accept, encoding)) {
            return { encoding, mode: "sample" as const };
          }
          return records ? Table.records(value) : Value.json(value);
        }).pipe(
          Effect.catchDefect((error) =>
            Effect.fail(new Backend.BackendError({ message: String(error) })),
          ),
        ),
      save: options.save,
    };

    return backend;
  });

/** The path of a notebook's directory, which its request body files resolve against. */
export const directoryOf = (root: string, path: string | null | undefined) =>
  path === null || path === undefined
    ? root
    : NodePath.dirname(NodePath.join(root, path));
