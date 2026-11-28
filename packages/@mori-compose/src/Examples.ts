/**
 * Writes the example composite notebooks that `mori demo` serves.
 *
 * The notebooks live in the repository's `examples/compose`. `tier.mori` holds a
 * threshold in DuckDB, a Python cell that turns it into a plan, and a JavaScript cell
 * that labels the plan, so editing the SQL literal outdates the Python and JavaScript
 * results until the threshold runs again. A second Python cell asks for its customer
 * with `input()`. `revenue.mori` forecasts revenue from linked DuckDB and JavaScript
 * notebooks, and `outlook.mori` links `revenue.mori`, another composite on the same
 * host, and the stock marimo notebook `queueing.py`.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";

/** The composite notebooks in the repository's `examples/compose`. */
const examples = NodeUrl.fileURLToPath(
  new URL("../../../examples/compose", import.meta.url),
);

/**
 * Writes the example notebooks into `directory`, creating the directory when it is
 * missing and refusing to replace a file already there. Answers the paths it wrote.
 */
export async function writeExamples(directory: string): Promise<ReadonlyArray<string>> {
  const names = (await NodeFs.readdir(examples)).filter((name) =>
    name.endsWith(".mori"),
  );

  await NodeFs.mkdir(directory, { recursive: true });

  return Promise.all(
    names.toSorted().map(async (name) => {
      const path = NodePath.join(directory, name);

      await NodeFs.copyFile(
        NodePath.join(examples, name),
        path,
        NodeFs.constants.COPYFILE_EXCL,
      );

      return path;
    }),
  );
}
