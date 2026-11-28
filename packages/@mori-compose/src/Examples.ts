/**
 * Writes the example composite notebook that `mori demo` serves.
 *
 * `tier.mori` holds a threshold in DuckDB and a JavaScript cell that reads it, so
 * editing the SQL literal outdates the JavaScript result until the threshold runs
 * again.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as Format from "./Format.ts";

const tier: ReadonlyArray<readonly [name: string, code: string]> = [
  [
    "intro",
    `%%md
# Customer tiers

DuckDB holds the threshold and a JavaScript worker assigns the tier. Change
\`threshold\` and the tier goes outdated until the threshold runs again.`,
  ],
  ["threshold", "%%sql\nthreshold = 500"],
  ["tier", '%%js\nconst tier = threshold > 400 ? "premium" : "standard";\ntier'],
];

/**
 * Writes `tier.mori` into `directory`, creating the directory when it is missing and
 * refusing to replace a file already there. Answers the paths it wrote.
 */
export async function writeExamples(directory: string): Promise<ReadonlyArray<string>> {
  const path = NodePath.join(directory, "tier.mori");
  const text = Format.encode({
    cells: tier.map(([name, code]) => ({
      id: Protocol.Schemas.CellId.make(name),
      name,
      code,
      config: Document.defaultConfig,
    })),
  });

  await NodeFs.mkdir(directory, { recursive: true });
  await NodeFs.writeFile(path, text, { flag: "wx" });

  return [path];
}
