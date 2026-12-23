/**
 * The backend of one Malloy notebook: plans runs, translates each cell with Malloy on
 * the model its ancestors build, and runs the SQL Malloy writes in the runtime's
 * DuckDB database.
 *
 * A cell's model is the chain of its ancestors in dependency order, then the cell
 * itself, as Malloy's `extendModel` layers documents, so a cell sees what the cells it
 * reads define and nothing else. Cells whose model annotations (`##`) precede it in
 * the document join every chain, so a flag such as `##! experimental.givens` holds for
 * the cells below it. Imports resolve against the notebook's own file, and every run
 * reads imported files again, so a rerun sees a model file's latest saved text.
 *
 * A run evaluates the requested cells, the cells that read from them when the
 * notebook runs dependents automatically, and every ancestor whose result is not
 * current, in dependency order, as `@mori/core/Graph` plans it.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import type { DuckDBConnection, DuckDBResult } from "@duckdb/node-api";
import { DuckDBHostConnection } from "@malloydata/db-duckdb/host";
import * as Malloy from "@malloydata/malloy";
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import * as Runner from "@mori/core/Runner";
import * as Transfer from "@mori/core/Transfer";
import * as Value from "@mori/core/Value";
import type * as Relations from "@mori/protocol/Relations";
import { DuckDbResults, Render } from "@mori/sql/host";
import { Effect, Option, Result, Schema, Scope } from "effect";
import malloyPackage from "@malloydata/malloy/package.json" with { type: "json" };
import * as Graph from "@mori/core/Graph";
import * as Analysis from "../Analysis.ts";
import * as Describe from "./describe.ts";

/**
 * The SQL a query compiled to, folded under its result behind a disclosure that the
 * reader opens on demand.
 */
const compiledSql = (sql: string) =>
  "<details><summary>Compiled SQL</summary><pre><code>" +
  sql.trim().replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
  "</code></pre></details>";

/** Whether running a cell also runs the cells that read from it, as in marimo. */
type OnCellChange = "autorun" | "lazy";

/** Identifies Malloy source exactly, under a scheme of its own. */
export const fingerprint = (code: string): string =>
  "malloy-v1:" + NodeCrypto.createHash("sha256").update(code).digest("hex");

/** What a notebook's backend needs from its host. */
export interface Options {
  readonly onCellChange: OnCellChange;
  /**
   * The real path of the directory that the notebook's imports and relative data
   * paths resolve against, and that imports may read from.
   */
  readonly root: string;
  /** The notebook's path relative to `root` for resolving imports, or null for none. */
  readonly path: () => string | null;
  readonly save?: Backend.Backend["save"];
  /** Where import and export forms reach values another engine owns. */
  readonly spool?: Transfer.Spool | undefined;
}

/** What a name holds, to answer value reads and exports. */
type Held =
  | { readonly kind: "source" | "query"; readonly owner: Protocol.CellId }
  | { readonly kind: "given"; readonly value: Protocol.Json }
  | { readonly kind: "type" };

/** A failure a cell reports, with the range in its own code when Malloy gave one. */
class CellFailure extends Schema.TaggedError<CellFailure>()(
  "@mori/malloy/CellFailure",
  {
    message: Schema.String,
    kind: Schema.Literals(["exception", "transfer", "compile"]),
    range: Schema.NullOr(Protocol.Schemas.Range),
    traceback: Schema.NullOr(Schema.String),
  },
) {}

const isFailure = Schema.is(CellFailure);

const fail = (
  message: string,
  kind: CellFailure["kind"],
  range: Graph.Diagnostic["range"] = null,
  traceback: string | null = null,
) => new CellFailure({ message, kind, range, traceback });

/** The failure a thrown value describes, keeping a cell's own failure as it is. */
const failureOf = (error: unknown): CellFailure =>
  isFailure(error)
    ? error
    : fail(error instanceof Error ? error.message : String(error), "exception");

const Position = Schema.Struct({ line: Schema.Number, character: Schema.Number });

/** The problems a `MalloyError` carries, with where Malloy found each. */
const decodeProblems = Schema.decodeUnknownOption(
  Schema.Struct({
    message: Schema.String,
    problems: Schema.Array(
      Schema.Struct({
        message: Schema.String,
        severity: Schema.String,
        at: Schema.optionalKey(
          Schema.Struct({
            url: Schema.String,
            range: Schema.Struct({ start: Position, end: Position }),
          }),
        ),
      }),
    ),
  }),
);

/** A runtime's DuckDB database. */
interface Database {
  readonly instance: DuckDBInstance;
  /** The connection of the runs, which nothing else queries. */
  readonly connection: DuckDBConnection;
  /** Aborts once the runtime ended, which stops the reads in progress. */
  readonly ended: AbortController;
}

/**
 * Opens a connection whose queries resolve files against `root` and read times in UTC.
 * DuckDB keeps both settings for one connection.
 */
async function connect(
  instance: DuckDBInstance,
  root: string,
): Promise<DuckDBConnection> {
  const connection = await instance.connect();

  try {
    await connection.run("SET file_search_path = " + sqlString(root));
    await connection.run("SET TimeZone = 'UTC'");
  } catch (error) {
    connection.closeSync();
    throw error;
  }
  return connection;
}

/**
 * Reads the database on a connection of its own, which stops with `signal` or the
 * runtime.
 *
 * DuckDB ends the result a connection streams as soon as another statement runs on it,
 * and the stream then looks complete. A read on the runs' connection would cut a run
 * short, and reads would cut each other short.
 */
async function reading<A>(
  { instance, ended }: Database,
  root: string,
  signal: AbortSignal,
  read: (connection: DuckDBConnection, signal: AbortSignal) => Promise<A>,
): Promise<A> {
  const connection = await connect(instance, root);
  const stop = AbortSignal.any([signal, ended.signal]);
  const interrupt = () => connection.interrupt();

  stop.addEventListener("abort", interrupt, { once: true });
  try {
    stop.throwIfAborted();
    return await read(connection, stop);
  } finally {
    stop.removeEventListener("abort", interrupt);
    connection.closeSync();
  }
}

/** Starts a query on a connection, after checking that `signal` has not aborted. */
async function stream(
  connection: DuckDBConnection,
  sql: string,
  signal: AbortSignal,
): Promise<DuckDBResult> {
  signal.throwIfAborted();
  const prepared = await connection.prepare(sql);

  try {
    return await prepared.startStream().getResult();
  } finally {
    prepared.destroySync();
  }
}

const wide = /\bU?HUGEINT\b/;

/**
 * Wraps `sql` so its 128-bit integer columns, nested ones included, read as DOUBLE.
 *
 * Malloy reads every number as `number`, and DuckDB sums integers as HUGEINT, which
 * no Arrow integer type holds, so a value crosses engines as a JavaScript number does.
 */
async function transferable(connection: DuckDBConnection, sql: string) {
  const described = (
    await connection.runAndReadAll(`DESCRIBE SELECT * FROM (${sql})`)
  ).getRowObjectsJson();
  const columns = described.map((row) => {
    const name = identifier(String(row["column_name"]));
    const type = String(row["column_type"]);

    return wide.test(type)
      ? `CAST(${name} AS ${type.replaceAll(/\bU?HUGEINT\b/g, "DOUBLE")}) AS ${name}`
      : name;
  });

  return columns.some((column) => column.startsWith("CAST("))
    ? `SELECT ${columns.join(", ")} FROM (${sql})`
    : sql;
}

/** Translates the query a cell runs, or null when it runs none. */
async function translate(
  materializer: Malloy.ModelMaterializer,
  parsed: Analysis.Cell,
) {
  if (parsed.runs) {
    return materializer.loadFinalQuery().getPreparedResult();
  }
  if (parsed.query !== null) {
    return materializer.loadQueryByName(parsed.query).getPreparedResult();
  }
  return null;
}

/** Runs a spool request, failing the cell with the spool's refusal. */
const spooled = <A>(effect: Effect.Effect<A, Transfer.TransferError>) =>
  Effect.runPromise(
    effect.pipe(Effect.mapError((error) => fail(error.message, "transfer"))),
  );

const failed = (failure: CellFailure): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: {
    kind: failure.kind,
    source: "malloy",
    severity: "error",
    message: failure.message,
    range: failure.range,
    name: failure.kind === "compile" ? "MalloyError" : "Error",
    traceback:
      failure.traceback === null
        ? null
        : { mimetype: "text/plain", data: failure.traceback },
    related: [],
  },
});

const sqlString = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const identifier = (text: string) => '"' + text.replaceAll('"', '""') + '"';

/** The Malloy fragment a loaded scalar becomes: a given cells read as `$name`. */
/** A given's Malloy declaration and the value it holds. */
interface GivenValue {
  readonly fragment: string;
  readonly value: Protocol.Json;
}

function givenFragment(name: string, value: unknown): GivenValue {
  const literal =
    typeof value === "number"
      ? { type: "number", text: String(value), value }
      : typeof value === "boolean"
        ? { type: "boolean", text: String(value), value }
        : typeof value === "string"
          ? { type: "string", text: JSON.stringify(value), value }
          : undefined;

  if (literal === undefined) {
    throw fail(
      name +
        " is " +
        (value === null ? "null" : "a list or an object") +
        ", and Malloy reads a number, a string, a boolean, or a table of records",
      "transfer",
    );
  }

  return {
    fragment: `##! experimental.givens\ngiven: ${name} :: ${literal.type} is ${literal.text}`,
    value: literal.value,
  };
}

/** Builds the backend of one notebook. */
export const make = (options: Options): Backend.Make =>
  Effect.fnUntraced(function* (ctx) {
    const scope = yield* Scope.Scope;
    const results = yield* DuckDbResults.open().pipe(
      Effect.mapError((error) => new Backend.BackendError({ message: error.message })),
    );
    const report = (event: Backend.Event) => Effect.runSync(ctx.report(event));
    const runner = yield* Runner.make({ report: ctx.report });
    const cellResults = new Graph.Results();
    const held = new Map<string, Held>();
    /** The Malloy fragment each load form's last run bound, by cell. */
    const loads = new Map<string, string>();
    /** The DuckDB table each load form's last run staged, by cell. */
    const staged = new Map<string, string>();
    const relations = new Map<
      string,
      { readonly runId: string; readonly relation: Relations.Descriptor }
    >();
    /** The files whole-file imports name, with the names each defines. */
    const imported = new Map<string, ReadonlyArray<string> | null>();
    let database: Database | null = null;
    let current: Protocol.RuntimeId | null = null;
    let committed = ctx.document;

    /** The notebook file's URL, which cell fragments and imports resolve against. */
    const notebookUrl = () =>
      NodeUrl.pathToFileURL(
        NodePath.join(options.root, options.path() ?? "notebook.malloynb"),
      );
    const cellUrl = (id: string) =>
      new URL("#" + encodeURIComponent(id), notebookUrl());

    /** Reads a file a Malloy document imports, which must lie inside the root. */
    const readFile = async (url: URL) => {
      const path = await NodeFs.realpath(NodeUrl.fileURLToPath(url));
      const relative = NodePath.relative(options.root, path);

      if (relative.startsWith("..") || NodePath.isAbsolute(relative)) {
        throw new Error("Imports read files inside the project: " + url.pathname);
      }
      return NodeFs.readFile(path, "utf8");
    };

    /** Reads the names each whole-file import of `document` defines. */
    const resolveImports = async (document: Document.State) => {
      const urls = new Set<string>();

      for (const cell of document.cells.values()) {
        for (const entry of Analysis.parseCell(cell.code).imports) {
          if (entry.names === null) {
            urls.add(new URL(entry.url, notebookUrl()).href);
          }
        }
      }
      imported.clear();
      await Promise.all(
        [...urls].map(async (url) => {
          const text = await readFile(new URL(url)).catch(() => null);
          imported.set(url, text === null ? null : Analysis.definitions(text));
        }),
      );
    };

    const analyze = (document: Document.State) =>
      Analysis.analyze(document, {
        spool: options.spool !== undefined,
        resolve: (url) => imported.get(new URL(url, notebookUrl()).href) ?? null,
      });

    const forget = (names: Iterable<string>) => {
      for (const name of names) {
        held.delete(name);
      }
    };

    /** Forgets names whose cell left `document` or no longer defines them. */
    const prune = (document: Document.State, graph: Graph.Graph<Analysis.Cell>) => {
      const gone = cellResults.prune(document, graph);

      forget(gone);
      for (const name of gone) {
        if (current !== null) {
          report(Backend.Event.VariableUnbound({ runtimeId: current, name }));
        }
      }
    };

    /** Drops what the last run of the load form in cell `id` staged. */
    const unload = async (id: string, connection: DuckDBConnection) => {
      const table = staged.get(id);

      loads.delete(id);
      staged.delete(id);
      if (table !== undefined) {
        await connection.run("DROP TABLE IF EXISTS " + identifier(table));
      }
    };

    /** Drops what load forms staged that the document no longer holds. */
    const unloadGone = async (graph: Graph.Graph<Analysis.Cell>) => {
      const open = database;

      for (const id of open === null ? [] : [...loads.keys()]) {
        const form = graph.sources.get(id)?.form;
        const table = staged.get(id);

        if (
          open !== null &&
          (form?.kind !== "load" || (table !== undefined && table !== form.name))
        ) {
          await unload(id, open.connection);
        }
      }
    };

    /** The Malloy documents a cell's model layers, in order, ending with the cell. */
    const chain = (
      document: Document.State,
      graph: Graph.Graph<Analysis.Cell>,
      id: string,
    ) => {
      const order = [...document.cells.keys()];
      const position = order.indexOf(id);
      const needed = Analysis.ancestors(graph, [id]);

      for (const [other, parsed] of graph.sources) {
        if (order.indexOf(other) < position && /^##/m.test(parsed.body)) {
          needed.add(other);
        }
      }
      needed.add(id);

      return Graph.topological(graph, needed, order).flatMap((member) => {
        const parsed = graph.sources.get(member);

        if (parsed === undefined || parsed.kind !== "malloy") {
          return [];
        }
        if (parsed.form?.kind === "load") {
          const fragment = loads.get(member);
          return fragment === undefined ? [] : [{ id: member, text: fragment }];
        }
        return parsed.form === null ? [{ id: member, text: parsed.body }] : [];
      });
    };

    /** A Malloy runtime whose documents are the fragments of `members`. */
    const malloy = (
      members: ReadonlyArray<{ readonly id: string; readonly text: string }>,
      connection: DuckDBConnection,
    ) => {
      const texts = new Map(
        members.map((member) => [cellUrl(member.id).href, member.text]),
      );
      const urlReader: Malloy.URLReader = {
        readURL: async (url) => texts.get(url.href) ?? (await readFile(url)),
      };
      const duckdb = new DuckDBHostConnection("duckdb", {
        databaseId: ctx.notebookId,
        query: async (sql) => (await connection.runAndReadAll(sql)).getRowObjectsJson(),
      });

      return new Malloy.Runtime({
        urlReader,
        connections: { lookupConnection: async () => duckdb },
      });
    };

    /** The model of `members`, or the failure its first problem describes. */
    const model = (
      members: ReadonlyArray<{ readonly id: string; readonly text: string }>,
      connection: DuckDBConnection,
    ) => {
      const runtime = malloy(members, connection);
      const [first, ...rest] = members;
      let materializer = runtime.loadModel(cellUrl(first?.id ?? "empty"));

      for (const member of rest) {
        materializer = materializer.extendModel(cellUrl(member.id));
      }
      return materializer;
    };

    /** A failure for a Malloy error, placed in the cell `id` when the problem lies there. */
    const compileFailure = (error: unknown, id: string, parsed: Analysis.Cell) => {
      const decoded = decodeProblems(error);

      if (Option.isNone(decoded)) {
        return failureOf(error);
      }
      const { message, problems } = decoded.value;
      const problem =
        problems.find((found) => found.severity === "error") ?? problems[0];
      const at = problem?.at;
      const here = at?.url === cellUrl(id).href;
      const where =
        at === undefined || here || at.url.includes("#")
          ? ""
          : NodePath.relative(options.root, NodeUrl.fileURLToPath(at.url)) +
            ":" +
            (at.range.start.line + 1) +
            ": ";
      const range =
        here && at
          ? {
              start: { ...at.range.start, line: at.range.start.line + parsed.offset },
              end: { ...at.range.end, line: at.range.end.line + parsed.offset },
            }
          : null;

      return fail(where + (problem?.message ?? message), "compile", range, message);
    };

    /** The SQL that reads every row `name` holds, for a value read or an export. */
    const rowsOf = async (
      name: string,
      connection: DuckDBConnection,
      document: Document.State,
    ) => {
      const entry = held.get(name);

      if (entry?.kind !== "source" && entry?.kind !== "query") {
        return null;
      }
      const graph = analyze(document);
      const materializer = model(chain(document, graph, entry.owner), connection);
      const query =
        entry.kind === "query"
          ? materializer.loadQueryByName(name)
          : materializer.loadQuery(`run: ${name} -> { select: * }`);

      return transferable(connection, (await query.getPreparedResult()).sql);
    };

    /** The value `name` holds, as JSON for a given or Arrow for rows. */
    const capture = async (
      name: string,
      connection: DuckDBConnection,
      document: Document.State,
      signal: AbortSignal,
    ): Promise<Value.Capture | null> => {
      const entry = held.get(name);

      if (entry?.kind === "given") {
        return Value.json(entry.value);
      }
      const sql = await rowsOf(name, connection, document);

      return sql === null
        ? null
        : DuckDbResults.table(await stream(connection, sql, signal), signal);
    };

    /** Runs a load or export form. */
    const transfer = async (
      cell: Document.Cell,
      form: Analysis.Form,
      connection: DuckDBConnection,
      document: Document.State,
      signal: AbortSignal,
    ): Promise<{ readonly media: Protocol.Media; readonly given?: Protocol.Json }> => {
      const spool = options.spool;

      if (spool === undefined) {
        throw fail(
          "This host has no spool, so mori.load and mori.export cannot run here",
          "transfer",
        );
      }
      if (form.kind === "load") {
        if (form.handle === null) {
          throw fail(
            "mori has not transferred " + form.name + " to malloy",
            "transfer",
          );
        }
        if (form.handle.endsWith(".arrow") && spool.loadTable) {
          const table = await spooled(
            spool.loadTable({
              notebookId: ctx.notebookId,
              handle: form.handle,
              dialect: "duckdb",
            }),
          );

          signal.throwIfAborted();
          await connection.run(
            "CREATE OR REPLACE TABLE " + identifier(form.name) + " AS " + table.sql,
          );
          loads.set(
            cell.id,
            `source: ${form.name} is duckdb.table(${sqlString(identifier(form.name))})`,
          );
          staged.set(cell.id, form.name);
          return { media: { mimetype: "text/plain", data: table.count + " rows" } };
        }
        const decoded = Transfer.decode(
          await spooled(
            spool.load({ notebookId: ctx.notebookId, handle: form.handle }),
          ),
        );

        if (Result.isFailure(decoded)) {
          throw fail(decoded.failure, "transfer");
        }
        const given = givenFragment(form.name, decoded.success);

        await unload(cell.id, connection);
        loads.set(cell.id, given.fragment);
        return {
          media: { mimetype: "text/plain", data: JSON.stringify(given.value) },
          given: given.value,
        };
      }

      const value = await capture(form.name, connection, document, signal);

      if (value === null) {
        throw fail(form.name + " is not bound in malloy", "transfer");
      }
      const request = { notebookId: ctx.notebookId, name: form.name };
      const media =
        value.encoding === "arrow"
          ? spool.captureTable
            ? await spooled(spool.captureTable({ ...request, chunks: value.chunks }))
            : undefined
          : await spooled(
              spool.capture({
                ...request,
                json: new TextDecoder().decode(value.chunks[0]),
              }),
            );

      if (media === undefined) {
        throw fail("The spool cannot capture this table", "transfer");
      }
      return { media };
    };

    /** Evaluates one Malloy cell and reports its outputs and bindings. */
    const evaluate = async (
      cell: Document.Cell,
      parsed: Analysis.Cell,
      graph: Graph.Graph<Analysis.Cell>,
      document: Document.State,
      executionId: Protocol.ExecutionId,
      runId: Protocol.RunId,
      signal: AbortSignal,
    ) => {
      const connection = database?.connection;

      if (connection === undefined) {
        throw fail("The runtime has stopped", "exception");
      }
      if (parsed.kind === "markdown") {
        report(
          Backend.Event.OutputDisplayed({
            executionId,
            media: Render.markdownCell(parsed.body),
          }),
        );
        return [];
      }
      if (parsed.form !== null) {
        const moved = await transfer(cell, parsed.form, connection, document, signal);

        report(Backend.Event.OutputDisplayed({ executionId, media: moved.media }));
        if (parsed.form.kind === "load") {
          held.set(
            parsed.form.name,
            moved.given === undefined
              ? { kind: "source", owner: cell.id }
              : { kind: "given", value: moved.given },
          );
          return [
            {
              name: parsed.form.name,
              type: moved.given === undefined ? "source" : "given",
              preview: moved.media.data,
            },
          ];
        }
        return [];
      }

      const members = chain(document, graph, cell.id);
      const materializer = model(members, connection);
      const built = await materializer.getModel().catch((error: unknown) => {
        throw compileFailure(error, cell.id, parsed);
      });
      const prepared = await translate(materializer, parsed).catch((error: unknown) => {
        throw compileFailure(error, cell.id, parsed);
      });
      const bindings = Describe.bindings(built, parsed);

      for (const binding of bindings) {
        held.set(
          binding.name,
          binding.type === "given"
            ? {
                kind: "given",
                value:
                  parsed.givens.find((given) => given.name === binding.name)?.literal
                    ?.value.value ?? null,
              }
            : binding.type === "type"
              ? { kind: "type" }
              : { kind: binding.type, owner: cell.id },
        );
      }

      if (prepared === null) {
        const media = Describe.describe(built, parsed);

        if (media !== null) {
          report(Backend.Event.OutputDisplayed({ executionId, media }));
        }
        return bindings;
      }

      const started = performance.now();
      const result = await results.capture(
        executionId,
        await stream(connection, prepared.sql, signal),
        signal,
      );

      if (result.relation) {
        relations.set(executionId, { runId, relation: result.relation });
      }
      report(
        Backend.Event.OutputDisplayed({
          executionId,
          media: Render.resultTable(result, performance.now() - started),
          relation: result.relation,
        }),
      );
      report(
        Backend.Event.ConsoleAppended({
          executionId,
          content: {
            kind: "media",
            media: { mimetype: "text/html", data: compiledSql(prepared.sql) },
          },
        }),
      );

      return bindings.map((binding) =>
        binding.name === parsed.query
          ? { ...binding, preview: result.count.toLocaleString("en-US") + " rows" }
          : binding,
      );
    };

    const runCells = Effect.fnUntraced(function* (
      run: Backend.CellRun,
      signal: AbortSignal,
    ) {
      yield* Effect.promise(() => resolveImports(run.document));
      const graph = analyze(run.document);

      prune(run.document, graph);
      yield* Effect.promise(() => unloadGone(graph));
      const cells = Graph.plan(run, graph, cellResults, options.onCellChange);
      const executions = cells.map((cell) => ({
        id: Ids.execution(),
        cellId: cell.id,
        codeFingerprint: cell.code_fingerprint,
      }));

      forget(cellResults.release(new Set(cells.map((cell) => cell.id))));
      report(Backend.Event.Planned({ runId: run.runId, executions }));
      const skips = new Map<string, Graph.Skip>();
      let outcome: Runner.Outcome = "succeeded";

      for (const [index, cell] of cells.entries()) {
        const executionId = executions[index]?.id;

        if (executionId === undefined) {
          continue;
        }
        if (signal.aborted) {
          return "cancelled" as const;
        }
        const analysis = graph.cells[cell.id];
        const parsed = graph.sources.get(cell.id);
        const dependsOn = cellResults.inputs(analysis?.refs ?? []);
        const blocked = Graph.blocking(analysis);
        const skip = Graph.skip(cell, analysis, skips);

        if (skip !== undefined) {
          skips.set(cell.id, skip);
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: Graph.skipped(skip, cell.id),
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
              outcome: Graph.diagnosed(
                blocked ?? {
                  source: "malloy",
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
          skips.set(cell.id, { reason: "upstream-failed", cause: cell.id });
          continue;
        }

        const ended = yield* Effect.tryPromise({
          try: () =>
            evaluate(cell, parsed, graph, run.document, executionId, run.runId, signal),
          catch: failureOf,
        }).pipe(Effect.result);

        if (signal.aborted) {
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: { kind: "cancelled" },
            }),
          );
          return "cancelled" as const;
        }

        if (Result.isFailure(ended)) {
          const failure = ended.failure;

          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: failed(failure),
            }),
          );
          outcome = "failed";
          skips.set(cell.id, { reason: "upstream-failed", cause: cell.id });
          continue;
        }

        for (const binding of ended.success) {
          cellResults.bind(binding.name, cell.id, executionId);
          report(Backend.Event.VariableBound({ executionId, ...binding }));
        }
        cellResults.succeed(cell, dependsOn);
        report(
          Backend.Event.Completed({
            executionId,
            dependsOn,
            outcome: { kind: "succeeded" },
          }),
        );
      }

      return outcome;
    });

    /** Runs scratch Malloy on the model of every cell with a current result. */
    const execute = Effect.fnUntraced(function* (
      run: Backend.CodeRun,
      signal: AbortSignal,
    ) {
      const executionId = Ids.execution();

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
      if (signal.aborted) {
        return "cancelled" as const;
      }
      report(Backend.Event.Started({ executionId }));
      const scratch = Protocol.Schemas.CellId.make("scratch-" + executionId);
      const parsed = Analysis.parseCell(run.code);
      const ended = yield* Effect.tryPromise({
        try: async () => {
          const connection = database?.connection;

          if (connection === undefined) {
            throw fail("The runtime has stopped", "exception");
          }
          if (parsed.error !== null) {
            throw fail(parsed.error.message, "compile", parsed.error.range);
          }
          const graph = analyze(committed);
          const owned = new Set(
            [...committed.cells.keys()].filter((id) => cellResults.has(id)),
          );
          const members = Graph.topological(graph, owned, [
            ...committed.cells.keys(),
          ]).flatMap((id) =>
            chain(committed, graph, id).filter((member) => member.id === id),
          );
          const materializer = model(
            [...members, { id: scratch, text: parsed.body }],
            connection,
          );
          const prepared = await materializer
            .loadFinalQuery()
            .getPreparedResult()
            .catch((error: unknown) => {
              throw compileFailure(error, scratch, parsed);
            });
          const started = performance.now();
          const result = await results.capture(
            executionId,
            await stream(connection, prepared.sql, signal),
            signal,
          );

          if (result.relation) {
            relations.set(executionId, { runId: run.runId, relation: result.relation });
          }
          report(
            Backend.Event.OutputDisplayed({
              executionId,
              media: Render.resultTable(result, performance.now() - started),
              relation: result.relation,
            }),
          );
        },
        catch: failureOf,
      }).pipe(Effect.result);
      const outcome = signal.aborted
        ? "cancelled"
        : Result.isFailure(ended)
          ? "failed"
          : "succeeded";

      report(
        Backend.Event.Completed({
          executionId,
          outcome:
            Result.isFailure(ended) && !signal.aborted
              ? failed(ended.failure)
              : { kind: signal.aborted ? "cancelled" : "succeeded" },
        }),
      );

      return outcome;
    });

    const halt = () => {
      runner.active()?.controller.abort();
      database?.connection.interrupt();
    };

    const close = Effect.sync(() => {
      const open = database;

      database = null;
      open?.ended.abort();
      open?.connection.closeSync();
      open?.instance.closeSync();
      cellResults.clear();
      held.clear();
      loads.clear();
      staged.clear();
    });

    yield* Effect.addFinalizer(() => close);

    const backend: Backend.Backend = {
      queryRelation: (executionId, revision, query) =>
        Effect.tryPromise({
          try: async (signal) => {
            const entry = relations.get(executionId);

            return entry && revision === entry.relation.revision
              ? results.query(entry.relation, query, signal)
              : null;
          },
          catch: (error) =>
            new Backend.BackendError({
              message: error instanceof Error ? error.message : String(error),
            }),
        }),
      exportRelation: (executionId, revision, selection, destination) =>
        Effect.tryPromise({
          try: async (signal) => {
            const entry = relations.get(executionId);

            if (!entry || revision !== entry.relation.revision) {
              return false;
            }
            await results.export(entry.relation, selection, destination, signal);
            return true;
          },
          catch: (error) =>
            new Backend.BackendError({
              message: error instanceof Error ? error.message : String(error),
            }),
        }),
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.tryPromise({
          try: async () => {
            const instance = await DuckDBInstance.create(":memory:", {
              allow_persistent_secrets: "false",
              autoinstall_known_extensions: "false",
            });
            const connection = await connect(instance, options.root);
            const version = (
              await connection.runAndReadAll("SELECT version() AS v")
            ).getRowsJson()[0]?.[0];

            database = { instance, connection, ended: new AbortController() };
            current = runtimeId;
            report(
              Backend.Event.Running({
                runtimeId,
                version:
                  "Malloy " + malloyPackage.version + " · DuckDB " + String(version),
              }),
            );
          },
          catch: (error) => new Backend.BackendError({ message: String(error) }),
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              report(Backend.Event.Exited({ runtimeId, reason: error.message })),
            ),
          ),
        ),
      stop: (runtimeId) =>
        Effect.suspend(() => {
          halt();
          return Effect.gen(function* () {
            yield* runner.whenIdle(close);
            report(Backend.Event.Stopped({ runtimeId }));
          }).pipe(Effect.forkIn(scope), Effect.asVoid);
        }),
      runCells: (run) => runner.accept(run.runId, (signal) => runCells(run, signal)),
      execute: (run) => runner.accept(run.runId, (signal) => execute(run, signal)),
      cancel: (runId) =>
        Effect.sync(() => {
          if (runner.active()?.runId === runId) {
            halt();
          }
        }),
      interrupt: Effect.sync(halt),
      replyInput: (inputId) =>
        Effect.fail(
          new Protocol.Problems.NotFoundProblem({ detail: `No input ${inputId}` }),
        ),
      forget: (runId) =>
        Effect.promise(async () => {
          for (const [executionId, entry] of relations) {
            if (entry.runId === runId) {
              relations.delete(executionId);
              await results.release(entry.relation.revision);
            }
          }
        }),
      analyze: (document) =>
        Effect.promise(async () => {
          committed = document;
          await resolveImports(document);
          return analyze(document).cells;
        }),
      syntax: { language: "malloy", describe: Analysis.describe },
      readValue: (name, revision, accept) =>
        Effect.tryPromise({
          try: async (signal) => {
            const open = database;

            if (
              open === null ||
              !Graph.sameRevision(cellResults.revision(name), revision)
            ) {
              return null;
            }
            const entry = held.get(name);
            const encoding = entry?.kind === "given" ? "json" : "arrow";

            if (entry === undefined || entry.kind === "type") {
              return null;
            }
            if (!Value.accepts(accept, encoding)) {
              return { encoding, mode: "sample" as const };
            }
            const document = committed;

            return reading(open, options.root, signal, (connection, stop) =>
              capture(name, connection, document, stop),
            );
          },
          catch: (error) =>
            new Backend.BackendError({
              message: error instanceof Error ? error.message : String(error),
            }),
        }),
      save: options.save,
    };

    return backend;
  });
