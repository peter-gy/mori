/**
 * Writes the example Lua notebooks that `mori demo` serves.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";

const examples = new URL("../examples/", import.meta.url);

/**
 * Writes the example notebooks into `directory`, creating it when it is missing, and
 * answers the directory.
 *
 * A directory that already has files is left as it is, so edits made in the browser
 * survive the next call. `physics.lua` bounces balls under a live gravity and radius,
 * and `automata.lua` grows cellular automata from a live rule.
 */
export async function writeExamples(directory: string): Promise<string> {
  await NodeFs.mkdir(directory, { recursive: true });

  if ((await NodeFs.readdir(directory)).length === 0) {
    for (const name of await NodeFs.readdir(examples)) {
      await NodeFs.copyFile(new URL(name, examples), NodePath.join(directory, name));
    }
  }

  return directory;
}
