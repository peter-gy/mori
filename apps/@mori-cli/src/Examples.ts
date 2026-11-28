/**
 * Writes the example workspaces that `mori demo` serves.
 *
 * One directory per engine: DuckDB and SQLite databases for the SQL host, JavaScript
 * notebooks for the JavaScript host, marimo notebooks for marimo's Python host, and a
 * composite notebook whose cells run in DuckDB, Python, and JavaScript for the
 * composite host.
 * A directory that already has files is left as it is, so edits made in the browser
 * survive the next `mori demo`.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as Compose from "@mori/compose";
import { writeExamples } from "@mori/js";
import { createEcommerceDuckDb, createResearchGraphSqlite } from "@mori/sql";

/** The marimo notebooks in the repository's `examples/python`. */
const pythonExamples = NodeUrl.fileURLToPath(
  new URL("../../../examples/python", import.meta.url),
);

/** Where each engine's examples live under one root. */
export interface Layout {
  readonly sql: string;
  readonly js: string;
  readonly python: string;
  readonly compose: string;
}

const layout = (root: string): Layout => ({
  sql: NodePath.join(root, "sql"),
  js: NodePath.join(root, "js"),
  python: NodePath.join(root, "python"),
  compose: NodePath.join(root, "compose"),
});

const isEmpty = async (directory: string) => {
  await NodeFs.mkdir(directory, { recursive: true });

  return (await NodeFs.readdir(directory)).length === 0;
};

/** Writes the examples under `root` and returns where each engine's files are. */
export async function write(root: string): Promise<Layout> {
  await NodeFs.mkdir(root, { recursive: true });
  const paths = layout(await NodeFs.realpath(root));

  if (await isEmpty(paths.sql)) {
    await createEcommerceDuckDb(NodePath.join(paths.sql, "ecommerce_analytics.duckdb"));
    await createResearchGraphSqlite(NodePath.join(paths.sql, "research_graph.sqlite"));
  }

  if (await isEmpty(paths.js)) {
    await writeExamples(paths.js);
  }

  if (await isEmpty(paths.python)) {
    await NodeFs.cp(pythonExamples, paths.python, { recursive: true });
  }

  if (await isEmpty(paths.compose)) {
    await Compose.writeExamples(paths.compose);
  }

  return paths;
}
