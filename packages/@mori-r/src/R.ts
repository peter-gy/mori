/**
 * Finds the `Rscript` executable that runs R workers.
 *
 * `pixi run` puts the `Rscript` that pixi.lock pins on `PATH`, with the packages the
 * prelude and the example documents use.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";

/** Shown when no `Rscript` is found. */
export const installHint =
  "Run mori through `pixi run` in the mori repository, which provides R with ggplot2, dplyr, and svglite.";

const executable = (path: string): boolean => {
  try {
    NodeFs.accessSync(path, NodeFs.constants.X_OK);
    return NodeFs.statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * The path of `binary` when it is executable, or of the first `Rscript` on `PATH`
 * without one. Answers undefined when there is none.
 */
export function find(binary?: string): string | undefined {
  if (binary !== undefined) {
    return executable(binary) ? binary : undefined;
  }

  return (process.env.PATH ?? "")
    .split(NodePath.delimiter)
    .filter((entry) => entry !== "")
    .map((entry) => NodePath.join(entry, "Rscript"))
    .find(executable);
}
