/**
 * Runs the SQL engine: a host serves one database or tabular file, or every one
 * directly inside a directory, as documents whose cells are queries, and adds scratch
 * documents on databases of their own.
 *
 * {@link Workspace} builds a host from a list of files and its own polling interval,
 * as the SQL engine's tests and tools that watch several files need.
 *
 * @example
 * ```ts
 * import * as Http from "@mori/core/Http";
 * import { make } from "@mori/sql/host";
 *
 * const app = Http.toWebHandler(make({ readWrite: true }).host({ root: "shop.duckdb" }), {
 *   token: "secret",
 * });
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs";
import type * as Engine from "@mori/core/Engine";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Layer } from "effect";
import * as Examples from "./Examples.ts";
import type { Settings } from "./index.ts";
import { parseSqlCell, describeSqlCell } from "./SqlCell.ts";
import * as Workspace from "./Workspace.ts";

export * as Workspace from "./Workspace.ts";
export * as Features from "./Features.ts";
export * as Render from "./Render.ts";
export * as DuckDbResults from "./DuckDbResults.ts";
export { checkSqliteNode } from "./SqliteBackend.ts";
export {
  describeSqlCell,
  formatMarkdownCell,
  formatSqlCell,
  parseSqlCell,
  type CellFormat,
} from "./SqlCell.ts";

const literal = (handle: string | null) =>
  handle === null ? "null" : JSON.stringify(handle);

/** How a composite host writes SQL's import and export cells. */
const forms: Engine.Forms = {
  accepts: (name) => {
    const parsed = parseSqlCell(`${name} = mori.load(null)`);

    return parsed.kind === "import" && parsed.name === name;
  },
  load: (name, handle) => `${name} = mori.load(${literal(handle)})`,
  export: (name) => `mori.export(${name})`,
  isForm: (code) => {
    const kind = parseSqlCell(code).kind;

    return kind === "import" || kind === "export";
  },
  declares: () => [],
};

/** Whether `path` names a directory, whose files the host serves, or one file. */
const target = (path: string) =>
  NodeFs.statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
    ? { directory: path }
    : { files: [path] };

/** The SQL engine's implementation with `settings`. */
export const make = (settings: Settings = {}): Engine.Implementation => ({
  host: (options) =>
    Layer.effect(
      Host.Service,
      Effect.suspend(() =>
        Host.build(
          Workspace.layer({
            ...target(options.root),
            ...settings,
            onCellChange: options.onCellChange,
            spool: options.spool,
          }),
        ),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new Protocol.Problems.InternalProblem({
              detail: "detail" in cause ? cause.detail : cause.message,
            }),
        ),
      ),
    ),
  create: (name) => ({ project_id: Protocol.Schemas.ProjectId.make("sql"), name }),
  describe: describeSqlCell,
  operations: Workspace.operationsOf(settings),
  forms,
  examples: Examples.write,
});

/** The SQL engine's implementation with its default settings. */
export const implementation: Engine.Implementation = make();
