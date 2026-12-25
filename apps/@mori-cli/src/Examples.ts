/**
 * Writes the example documents that `mori demo` serves.
 *
 * One directory per registered engine with a host of its own, named for its kind, such
 * as `sql` for the DuckDB and SQLite databases or `lua` for the Lua documents, then
 * marimo notebooks for marimo's Python host and composite documents for the composite
 * host. A directory that already has files is left as it is, so edits made in the
 * browser survive the next `mori demo`.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import * as Compose from "@mori/compose";
import type * as Engine from "@mori/core/Engine";
import * as FileHost from "@mori/core/FileHost";

/** The marimo notebooks in the repository's `examples/python`. */
const pythonExamples = NodeUrl.fileURLToPath(
  new URL("../../../examples/python", import.meta.url),
);

/** An engine with its implementation loaded and the directory of its examples. */
interface Served {
  readonly engine: Engine.Engine;
  readonly implementation: Engine.Implementation;
  readonly directory: string;
}

/** Where each engine's examples live under one root. */
export interface Layout {
  /** Every registered engine with a host of its own, in registration order. */
  readonly engines: ReadonlyArray<Served>;
  readonly python: string;
  readonly compose: string;
}

/**
 * Writes the examples under `root` and answers where each engine's files are. The
 * directories are written side by side, so the largest one decides how long it takes.
 */
export async function write(root: string): Promise<Layout> {
  await NodeFs.mkdir(root, { recursive: true });
  const real = await NodeFs.realpath(root);
  const engine = async (
    declared: Engine.Engine,
    load: NonNullable<Engine.Engine["load"]>,
  ): Promise<Served> => {
    const implementation = await load();

    return {
      engine: declared,
      implementation,
      directory: await FileHost.examples(
        NodePath.join(real, declared.kind),
        implementation.examples,
      ),
    };
  };
  const [engines, python, compose] = await Promise.all([
    Promise.all(
      Compose.Engines.engines.flatMap((declared) =>
        declared.load === undefined ? [] : [engine(declared, declared.load)],
      ),
    ),
    FileHost.examples(NodePath.join(real, "python"), (directory) =>
      NodeFs.cp(pythonExamples, directory, { recursive: true }),
    ),
    FileHost.examples(NodePath.join(real, "compose"), Compose.examples),
  ]);

  return { engines, python, compose };
}
