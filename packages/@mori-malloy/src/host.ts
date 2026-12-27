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
import * as Cells from "@mori/core/Cells";
import type * as Engine from "@mori/core/Engine";
import * as Analysis from "./Analysis.ts";
import * as Format from "./Format.ts";
import { engine } from "./index.ts";
import * as Examples from "./internal/examples.ts";
import * as Session from "./internal/session.ts";

/** What is particular to Malloy. */
export const spec: Cells.Spec<
  Analysis.Cell,
  Cells.Session<Analysis.Cell>,
  Session.Opened
> = {
  // Notebooks, then models, whose cells are their top-level statements.
  formats: [
    { encode: Format.format, decode: Format.parse, extension: ".malloynb" },
    { encode: Format.formatModel, decode: Format.parseModel, extension: ".malloy" },
  ],
  parse: Analysis.parseCell,
  open: Session.open,
  exportTable: Session.exportTable,
  describe: Analysis.describe,
  isPrivate: () => false,
  forms: {
    // Malloy keeps a given from taking a function's name, so `floor` stays in its engine.
    accepts: Analysis.accepts,
    load: (name, handle) =>
      `${name} = mori.load(${handle === null ? "null" : JSON.stringify(handle)})`,
  },
};

/** The Malloy engine's implementation. */
export const implementation: Engine.Implementation = {
  ...Cells.implement(engine, spec),
  examples: Examples.write,
};
