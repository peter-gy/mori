/**
 * One Malloy document: how its cells read with the files they import, and the DuckDB
 * database each of its runtimes evaluates them in.
 *
 * A cell's model is the chain of its ancestors in dependency order, then the cell
 * itself, as Malloy's `extendModel` layers documents, so a cell sees what the cells it
 * reads define and nothing else. Cells whose model annotations (`##`) precede it in
 * the document join every chain, so a flag such as `##! experimental.givens` holds for
 * the cells below it. Imports resolve against the document's own file, and every run
 * reads imported files again, so a rerun sees a model file's latest saved text. What a
 * cell bound keeps the model it was evaluated on, which later reads of it use.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import type { DuckDBConnection, DuckDBResult } from "@duckdb/node-api";
import { DuckDBHostConnection } from "@malloydata/db-duckdb/host";
import * as Malloy from "@malloydata/malloy";
import * as Backend from "@mori/core/Backend";
import type * as Cells from "@mori/core/Cells";
import * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import type * as Retained from "@mori/core/Retained";
import * as Transfer from "@mori/core/Transfer";
import * as Value from "@mori/core/Value";
import type * as Relations from "@mori/protocol/Relations";
import { DuckDbCalls, DuckDbResults, Render } from "@mori/sql/host";
import { Effect, Option, Result, Schema } from "effect";
import malloyPackage from "@malloydata/malloy/package.json" with { type: "json" };
import * as Analysis from "../Analysis.ts";
import * as Describe from "./describe.ts";

type Part = Cells.Part<Analysis.Cell>;

/**
 * The SQL a query compiled to, folded under its result behind a disclosure that the
 * reader opens on demand.
 */
const compiledSql = (sql: string) =>
  "<details><summary>Compiled SQL</summary><pre><code>" +
  sql.trim().replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
  "</code></pre></details>";

/**
 * The Malloy documents a cell was evaluated on, in order and ending with its own, with
 * the files they imported. Edits and saved files reach it with the cell's next run.
 */
interface Model {
  readonly documents: ReadonlyArray<{
    readonly id: string;
    readonly url: string;
    readonly text: string;
  }>;
  /** The text of each imported file by address, kept from its first read. */
  readonly files: Map<string, string>;
}

/** What a name holds, to answer value reads. */
type Held =
  | { readonly kind: "source" | "query"; readonly model: Model }
  /** The value is undefined for a default that is not one literal, such as a date. */
  | { readonly kind: "given"; readonly value: Protocol.Json | undefined }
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

/** What a failed cell reports. */
const failed = (error: unknown): Cells.Result => {
  const { kind, message, range, traceback } = failureOf(error);

  return {
    status: "failed",
    kind,
    name: kind === "compile" ? "MalloyError" : "Error",
    message,
    traceback,
    range,
  };
};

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
 * Runs native work and waits for it to settle, also when the caller is interrupted, so
 * the caller can release what the work used.
 */
const settled = <A>(work: (signal: AbortSignal) => Promise<A>) =>
  Effect.callback<A, Backend.BackendError>((resume, signal) => {
    const running = work(signal).then(
      (value) => resume(Effect.succeed(value)),
      (error: unknown) =>
        resume(
          Effect.fail(
            new Backend.BackendError({
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        ),
    );
    return Effect.promise(() => running);
  });

/** Starts a query on a connection, unless `signal` aborted before DuckDB runs it. */
async function stream(
  connection: DuckDBConnection,
  sql: string,
  signal: AbortSignal,
): Promise<DuckDBResult> {
  signal.throwIfAborted();
  const prepared = await connection.prepare(sql);

  try {
    // An interrupt stops a running query and leaves one that is being prepared alone.
    signal.throwIfAborted();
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

const sqlString = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const identifier = (text: string) => '"' + text.replaceAll('"', '""') + '"';

/** Cells with model annotations, whose flags hold for every cell below them. */
const isAnnotated = ({ body }: Analysis.Cell) => /^##/m.test(body);

/** A given's Malloy declaration and the value it holds. */
interface GivenValue {
  readonly fragment: string;
  readonly value: Protocol.Json;
}

function givenFragment(name: string, value: unknown): GivenValue {
  const literal =
    typeof value === "number"
      ? {
          type: "number",
          text: Number.isSafeInteger(value) ? String(value) : value.toExponential(),
          value,
        }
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

/** The files a document names, which its own path resolves and its project holds. */
function filesOf({ workspace, root: documents, path }: Cells.Place) {
  const root = workspace ?? documents;
  /** The document's URL, which cell fragments and imports resolve against. */
  const home = () =>
    NodeUrl.pathToFileURL(NodePath.join(root, path() ?? "notebook.malloynb"));

  return {
    root,
    cell: (id: string) => new URL("#" + encodeURIComponent(id), home()).href,
    address: (url: string) => URL.parse(url, home())?.href,
    /** Reads a file a Malloy document imports, which must lie inside the root. */
    read: async (url: URL) => {
      const file = await NodeFs.realpath(NodeUrl.fileURLToPath(url));
      const relative = NodePath.relative(root, file);

      if (relative.startsWith("..") || NodePath.isAbsolute(relative)) {
        throw new Error("Imports read files inside the project: " + url.pathname);
      }
      return NodeFs.readFile(file, "utf8");
    },
  };
}
type Files = ReturnType<typeof filesOf>;

/**
 * What `work` answers, unless `signal` aborts first. A file that takes long to read holds
 * nothing of the runtime, so nobody has to wait for it.
 */
const unless = <A>(signal: AbortSignal, work: Promise<A>): Promise<A> =>
  new Promise((resolve, reject) => {
    const stop = () => reject(new Error("The read was stopped"));

    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) {
      stop();
    }
    void work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });

/** Reads the cells of `document` with the names their whole-file imports bring in. */
async function refine(files: Files, document: ReadonlyArray<Part>) {
  const urls = new Set(
    document.flatMap(({ cell }) =>
      cell.imports.flatMap(({ url, names }) =>
        names === null ? (files.address(url) ?? []) : [],
      ),
    ),
  );
  const imported = new Map(
    await Promise.all(
      [...urls].map(async (url) => {
        const text = await files.read(new URL(url)).catch(() => null);

        return [url, text === null ? null : Analysis.definitions(text)] as const;
      }),
    ),
  );

  return new Map(
    document.map(({ id, cell }) => [
      id,
      Analysis.withImports(
        cell,
        (url) => imported.get(files.address(url) ?? "") ?? null,
      ),
    ]),
  );
}

/** A table that DuckDB keeps on disk, where clients page through it. */
const kept = (
  results: DuckDbResults.Store,
  relation: Relations.Descriptor,
): Retained.Kept => ({
  relation,
  query: (query) => settled((signal) => results.query(relation, query, signal)),
  // The store lets go of what a failed release left as it closes.
  release: () => void results.release(relation.revision).catch(() => undefined),
});

/** Work of a launch, which fails the runtime with what went wrong. */
const attempt = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    try: work,
    catch: (error) => new Backend.BackendError({ message: failureOf(error).message }),
  });

/** Starts a runtime's database and evaluates cells in it. */
const launch = Effect.fnUntraced(function* (
  files: Files,
  results: DuckDbResults.Store,
  context: Cells.Launch<Analysis.Cell>,
) {
  const calls = DuckDbCalls.make();
  /** The runtime's database, with the connection of the runs, which nothing else queries. */
  const { instance, connection } = yield* Effect.acquireRelease(
    attempt(async () => {
      const instance = await DuckDBInstance.create(":memory:", {
        allow_persistent_secrets: "false",
        autoinstall_known_extensions: "false",
      });

      try {
        return { instance, connection: await connect(instance, files.root) };
      } catch (error) {
        instance.closeSync();
        throw error;
      }
    }),
    (opened) =>
      calls.close(() => {
        opened.connection.closeSync();
        opened.instance.closeSync();
      }),
  );
  const version = yield* calls.settled(async () =>
    String(
      (await connection.runAndReadAll("SELECT version() AS v")).getRowsJson()[0]?.[0],
    ),
  );

  let document: ReadonlyArray<Part> = [];
  let graph: Graph.Parents = { cells: {} };
  const held = new Map<string, Held>();
  /** What each import bound last, by name: its Malloy fragment, and whether it is a table. */
  const imports = new Map<
    string,
    { readonly fragment: string; readonly table: boolean }
  >();
  /**
   * What the last run of each cell that scratch code can build on was evaluated on, with
   * the names it bound.
   */
  const models = new Map<
    string,
    { readonly model: Model; readonly names: ReadonlyArray<string> }
  >();
  /** Names that were bound and left, which older models may still define. */
  const gone = new Set<string>();

  const interrupt = () => connection.interrupt();
  /** Evaluates in the runtime's database. An interruption ends the query and waits for it. */
  const working = (work: (signal: AbortSignal) => Promise<Cells.Result>) =>
    Effect.callback<Cells.Done>((resume, signal) => {
      const running = calls
        .run(async (stop) => {
          stop.addEventListener("abort", interrupt, { once: true });
          try {
            return await work(stop);
          } finally {
            stop.removeEventListener("abort", interrupt);
          }
        }, signal)
        .catch(failed)
        .then((result) => {
          resume(Effect.succeed({ result, updated: [] }));
        });

      return Effect.promise(() => running);
    });

  /**
   * Reads the database on a connection of its own, which stops with `signal` or the
   * runtime.
   *
   * DuckDB ends the result a connection streams as soon as another statement runs on it,
   * and the stream then looks complete. A read on the runs' connection would cut a run
   * short, and reads would cut each other short.
   */
  const reading = <A>(
    signal: AbortSignal,
    read: (own: DuckDBConnection, signal: AbortSignal) => Promise<A>,
  ) =>
    calls.run(async (stop) => {
      const own = await connect(instance, files.root);
      const stopReading = () => own.interrupt();

      stop.addEventListener("abort", stopReading, { once: true });
      try {
        stop.throwIfAborted();
        return await read(own, stop);
      } finally {
        stop.removeEventListener("abort", stopReading);
        own.closeSync();
      }
    }, signal);

  const dropImport = async (name: string) => {
    const table = imports.get(name)?.table === true;

    imports.delete(name);
    if (table) {
      await connection.run("DROP TABLE IF EXISTS " + identifier(name));
    }
  };

  /** The model of the cell `id` on what its ancestors hold now. */
  const modelOf = (id: string): Model => {
    const parts = new Map(document.map((part) => [part.id, part]));
    const order = [...parts.keys()];
    const above = document.slice(0, order.indexOf(id));
    const needed = new Set([
      ...Graph.ancestors(graph, [id]),
      ...above.flatMap((part) => (isAnnotated(part.cell) ? [part.id] : [])),
      id,
    ]);

    return {
      documents: Graph.topological(graph, needed, order).flatMap((member) => {
        const cell = parts.get(member)?.cell;
        const text =
          cell?.kind !== "malloy"
            ? undefined
            : cell.form?.kind === "load"
              ? imports.get(cell.form.name)?.fragment
              : cell.form === null
                ? cell.body
                : undefined;

        return text === undefined
          ? []
          : [{ id: member, url: files.cell(member), text }];
      }),
      files: new Map(),
    };
  };

  /** The model of every cell that bound something, on which scratch code runs. */
  const everyModel = (): Model => {
    const documents = new Map<string, Model["documents"][number]>();
    const texts = new Map<string, string>();

    for (const { id } of document) {
      const { model, names = [] } = models.get(id) ?? {};

      if (
        model === undefined ||
        (names.length > 0 && names.every((n) => gone.has(n)))
      ) {
        continue;
      }
      for (const member of model.documents) {
        // A cell's ancestor may have run again since, with other code.
        const last = models.get(member.id)?.model.documents.at(-1) ?? member;

        documents.set(member.id, documents.get(member.id) ?? last);
      }
      for (const [url, text] of model.files) {
        texts.set(url, text);
      }
    }

    return { documents: [...documents.values()], files: texts };
  };

  /** Opens a model for translation, which reads each imported file once. */
  const load = (model: Model, own: DuckDBConnection, signal: AbortSignal) => {
    const texts = new Map(model.documents.map(({ url, text }) => [url, text]));
    const urlReader: Malloy.URLReader = {
      readURL: async (url) => {
        const known = texts.get(url.href) ?? model.files.get(url.href);

        if (known !== undefined) {
          return known;
        }
        const text = await unless(signal, files.read(url));

        model.files.set(url.href, text);
        return text;
      },
    };
    const duckdb = new DuckDBHostConnection("duckdb", {
      databaseId: files.cell(""),
      query: async (sql) => {
        signal.throwIfAborted();
        return (await own.runAndReadAll(sql)).getRowObjectsJson();
      },
    });
    const runtime = new Malloy.Runtime({
      urlReader,
      connections: { lookupConnection: async () => duckdb },
    });
    const [first, ...rest] = model.documents;
    let materializer = runtime.loadModel(new URL(first?.url ?? files.cell("empty")));

    for (const { url } of rest) {
      materializer = materializer.extendModel(new URL(url));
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
    const problem = problems.find((found) => found.severity === "error") ?? problems[0];
    const at = problem?.at;
    const here = at?.url === files.cell(id);
    const where =
      at === undefined || here || at.url.includes("#")
        ? ""
        : NodePath.relative(files.root, NodeUrl.fileURLToPath(at.url)) +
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

  /** The value `name` holds, as JSON for a given or Arrow for rows. */
  const capture = async (
    name: string,
    own: DuckDBConnection,
    signal: AbortSignal,
  ): Promise<Value.Capture | null> => {
    const entry = held.get(name);

    if (entry?.kind === "given") {
      if (entry.value === undefined) {
        throw fail(
          name +
            " has a default that no other engine can read. Give it a number up to ±(2⁵³ − 1), a string, or a boolean",
          "transfer",
        );
      }
      return Value.json(entry.value);
    }
    if (entry === undefined || entry.kind === "type") {
      return null;
    }
    const materializer = load(entry.model, own, signal);
    const query =
      entry.kind === "query"
        ? materializer.loadQueryByName(name)
        : materializer.loadQuery(`run: ${name} -> { select: * }`);
    const sql = await transferable(own, (await query.getPreparedResult()).sql);

    return DuckDbResults.table(await stream(own, sql, signal), signal);
  };

  /** Runs a prepared query and keeps its table for clients to read. */
  const show = async (executionId: string, sql: string, signal: AbortSignal) => {
    const started = performance.now();
    const result = await results.capture(
      executionId,
      await stream(connection, sql, signal),
      signal,
    );

    return {
      count: result.count,
      output: Render.resultTable(result, performance.now() - started),
      rows: result.relation && kept(results, result.relation),
    };
  };

  /** Runs scratch code on the model of every cell with a result, and binds nothing. */
  const scratch = async (
    { executionId, cell }: Cells.Execution<Analysis.Cell>,
    signal: AbortSignal,
  ): Promise<Cells.Result> => {
    const id = "scratch-" + executionId;
    const { documents, files: texts } = everyModel();
    const own = { id, url: files.cell(id), text: cell.body };
    const prepared = await load(
      { documents: [...documents, own], files: texts },
      connection,
      signal,
    )
      .loadFinalQuery()
      .getPreparedResult()
      .catch((error: unknown) => {
        throw compileFailure(error, id, cell);
      });
    const left = cell.reads.find((name) => gone.has(name));

    // A name that left is still in the model when a cell that is bound was evaluated on it.
    if (left !== undefined) {
      throw fail(`Reference to undefined object '${left}'`, "compile");
    }
    const { output, rows } = await show(executionId, prepared.sql, signal);

    return { status: "succeeded", output, rows, variables: [] };
  };

  const hold = (name: string, value: Held) => {
    held.set(name, value);
    gone.delete(name);
  };

  /** Evaluates a cell of the document. */
  const evaluate = async (
    id: string,
    { executionId, cell }: Cells.Execution<Analysis.Cell>,
    signal: AbortSignal,
  ): Promise<Cells.Result> => {
    if (cell.kind === "markdown") {
      const output = Render.markdownCell(cell.body);

      return { status: "succeeded", output, variables: [] };
    }
    const model = modelOf(id);
    const materializer = load(model, connection, signal);
    const misplaced = (error: unknown) => {
      throw compileFailure(error, id, cell);
    };
    const built = await materializer.getModel().catch(misplaced);
    const prepared = await translate(materializer, cell).catch(misplaced);

    signal.throwIfAborted();
    const bindings = Describe.bindings(built, cell);
    const shown =
      prepared === null
        ? { output: Describe.describe(built, cell), rows: undefined, count: 0 }
        : await show(executionId, prepared.sql, signal);

    if (prepared !== null) {
      context.show(executionId, {
        mimetype: "text/html",
        data: compiledSql(prepared.sql),
      });
    }
    if (bindings.length > 0 || isAnnotated(cell)) {
      models.set(id, { model, names: bindings.map(({ name }) => name) });
    }
    for (const { name, type } of bindings) {
      hold(
        name,
        type === "given"
          ? {
              kind: "given",
              value: cell.givens.find((given) => given.name === name)?.literal?.value
                .value,
            }
          : type === "type"
            ? { kind: "type" }
            : { kind: type, model },
      );
    }

    return {
      status: "succeeded",
      output: shown.output,
      rows: shown.rows,
      variables: bindings.map((binding) =>
        prepared !== null && binding.name === cell.query
          ? { ...binding, preview: shown.count.toLocaleString("en-US") + " rows" }
          : binding,
      ),
    };
  };

  /** Binds an import to its fragment of Malloy, which the cells that read it build on. */
  const bind = (
    { id, name }: Pick<Cells.Load<Analysis.Cell>, "id" | "name">,
    type: "source" | "given",
    fragment: string,
    preview: string,
    value?: Protocol.Json,
  ): Cells.Result => {
    imports.set(name, { fragment, table: type === "source" });
    const model = modelOf(id);

    models.set(id, { model, names: [name] });
    hold(name, type === "given" ? { kind: type, value } : { kind: type, model });

    return {
      status: "succeeded",
      output: { mimetype: "text/plain", data: preview },
      variables: [{ name, type, preview }],
    };
  };

  const session: Cells.Session<Analysis.Cell> = {
    version: "Malloy " + malloyPackage.version + " · DuckDB " + version,
    // Dropping a table uses the connection, which stays open until that is done.
    plan: (next, cells, parents) =>
      calls
        .settled(async () => {
          document = next;
          graph = parents;
          const parts = new Map(next.map(({ id, cell }) => [id, cell]));
          const loads = new Set(
            next.flatMap(({ cell }) =>
              cell.form?.kind === "load" ? [cell.form.name] : [],
            ),
          );

          for (const id of models.keys()) {
            if (!parts.has(id) || cells.includes(id)) {
              models.delete(id);
            }
          }
          for (const name of imports.keys()) {
            if (!loads.has(name)) {
              await dropImport(name);
            }
          }
        })
        .pipe(Effect.orDie),
    run: (execution) =>
      working((signal) =>
        execution.id === null
          ? scratch(execution, signal)
          : evaluate(execution.id, execution, signal),
      ),
    load: ({ id, name, text }) =>
      working(async () => {
        const decoded = Transfer.decode(text);

        if (Result.isFailure(decoded)) {
          throw fail(decoded.failure, "transfer");
        }
        const { fragment, value } = givenFragment(name, decoded.success);

        await dropImport(name);
        return bind({ id, name }, "given", fragment, JSON.stringify(value), value);
      }),
    tables: {
      dialect: "duckdb",
      load: ({ id, name, sql, count }) =>
        working(async () => {
          await connection.run(
            "CREATE OR REPLACE TABLE " + identifier(name) + " AS " + sql,
          );
          return bind(
            { id, name },
            "source",
            `source: ${name} is duckdb.table(${sqlString(identifier(name))})`,
            count + " rows",
          );
        }),
    },
    forget: (names) =>
      Effect.sync(() => {
        for (const name of names) {
          held.delete(name);
          gone.add(name);
        }
      }),
    read: (name, _revision, accept) =>
      settled(async (signal) => {
        const entry = held.get(name);

        if (entry === undefined || entry.kind === "type") {
          return null;
        }
        const encoding = entry.kind === "given" ? "json" : "arrow";

        if (!Value.accepts(accept, encoding)) {
          return { encoding, mode: "sample" as const };
        }
        return reading(signal, (own, stop) => capture(name, own, stop)).catch(
          (error: unknown) => {
            // The value left with its runtime.
            if (calls.closing()) {
              return null;
            }
            return { refused: error instanceof Error ? error.message : String(error) };
          },
        );
      }),
  };

  return session;
});

/** A document with the store of the tables that its cells showed. */
export interface Opened extends Cells.Opened<Analysis.Cell> {
  readonly results: DuckDbResults.Store;
}

/** Writes a table of a document as a Parquet file. */
export const exportTable = (
  { results }: Opened,
  { relation, selection, destination }: Cells.Exported,
) => settled((signal) => results.export(relation, selection, destination, signal));

/** Opens a document, whose tables clients read after the runtime that showed them ended. */
export const open = Effect.fnUntraced(function* (place: Cells.Place) {
  const files = filesOf(place);
  const results = yield* DuckDbResults.open().pipe(
    Effect.mapError((error) => new Backend.BackendError({ message: error.message })),
  );
  const opened: Opened = {
    refine: (document) => Effect.promise(() => refine(files, document)),
    launch: (context) => launch(files, results, context),
    results,
  };

  return opened;
});
