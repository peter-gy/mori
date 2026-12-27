/**
 * Runs the Malloy engine: every `.malloynb` file under the root is a document in
 * Malloy's notebook format, and every `.malloy` file is a model that opens as a
 * document with a cell for each top-level statement.
 *
 * Documents import models with Malloy's own `import`, so several models compose into
 * one schema. Each document keeps its file's format when it is saved or moved. Each
 * runtime holds an in-memory DuckDB database. A relative file path, such as
 * `duckdb.table('data/orders.parquet')`, resolves against the root, so a model reads
 * the same files whichever document imports it.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { implementation } from "@mori/malloy/host";
 *
 * const app = Http.toWebHandler(implementation.host({ root: "analytics" }), {
 *   token: "secret",
 * });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as Engine from "@mori/core/Engine";
import * as FileHost from "@mori/core/FileHost";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Layer } from "effect";
import * as Analysis from "./Analysis.ts";
import * as Format from "./Format.ts";
import { engine } from "./index.ts";
import * as Examples from "./internal/examples.ts";
import * as Runtime from "./internal/runtime.ts";

/** The operations a Malloy host can offer. */
const operations = Host.operations.filter(
  (operation) =>
    operation !== "notebook.open" &&
    operation !== "input.reply" &&
    operation !== "mori.cell.try" &&
    operation !== "mori.result.solve",
);

/**
 * The operations a host offers with `options`. Only a value loaded from another engine
 * shows as plain text that can outgrow a preview, so a host without a spool caps no
 * output and offers no full-text read.
 */
const operationsOf = (options: Engine.Options) =>
  options.spool === undefined
    ? operations.filter((operation) => operation !== "mori.output.read")
    : operations;

const internal = (cause: unknown) =>
  new Protocol.Problems.InternalProblem({ detail: String(cause) });

const literal = (handle: string | null) =>
  handle === null ? "null" : JSON.stringify(handle);

/** Malloy notebooks, then models, whose cells are their top-level statements. */
const formats = [
  { encode: Format.format, decode: Format.parse, extension: ".malloynb" },
  { encode: Format.formatModel, decode: Format.parseModel, extension: ".malloy" },
] as const;

const make = Effect.fnUntraced(function* (options: Engine.Options) {
  const guide = Engine.hostGuide(engine);
  const host = yield* Host.make({
    operations: operationsOf(options),
    guides: guide ? [guide] : [],
  });
  const root = yield* Effect.tryPromise({
    try: () => NodeFs.realpath(options.root),
    catch: internal,
  });
  const workspace =
    options.workspace === undefined
      ? root
      : yield* Effect.tryPromise({
          try: () => NodeFs.realpath(options.workspace ?? root),
          catch: internal,
        });

  yield* FileHost.serve({
    host,
    project: engine.kind,
    root,
    formats,
    cells: [{ id: Protocol.Schemas.CellId.make("cell-1"), code: "" }],
    fingerprint: Runtime.fingerprint,
    backend: (context, save) =>
      Runtime.make({
        onCellChange: options.onCellChange ?? "autorun",
        root: workspace,
        path: () => host.record(context.notebookId)?.path ?? null,
        save,
        spool: options.spool,
      })(context),
  });

  return host;
});

/** The Malloy engine's implementation. */
export const implementation: Engine.Implementation = {
  host: (options) => Layer.effect(Host.Service, make(options)),
  describe: Analysis.describe,
  operations,
  forms: {
    // Malloy keeps a given from taking a function's name, so `floor` stays in its engine.
    accepts: Analysis.accepts,
    load: (name, handle) => `${name} = mori.load(${literal(handle)})`,
    export: (name) => `mori.export(${name})`,
    isForm: (code) => Analysis.parseCell(code).form !== null,
    declares: () => [],
  },
  examples: Examples.write,
};
