/**
 * Writes the example workspaces that `mori demo` serves.
 *
 * One directory per engine: DuckDB and SQLite databases for the SQL host, JavaScript
 * notebooks for the JavaScript host, marimo notebooks for marimo's Python host, and
 * composite notebooks whose cells run in DuckDB, Python, JavaScript, and Lua for the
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
import * as FileHost from "@mori/core/FileHost";
import { implementation as Js } from "@mori/js/host";
import * as Sql from "@mori/sql";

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
    await Sql.writeExamples(paths.sql);
  }

  await FileHost.examples(paths.js, async (directory) => {
    await Js.examples?.(directory);
  });

  if (await isEmpty(paths.python)) {
    await NodeFs.cp(pythonExamples, paths.python, { recursive: true });
  }

  if (await isEmpty(paths.compose)) {
    await Compose.writeExamples(paths.compose);
  }

  return paths;
}
