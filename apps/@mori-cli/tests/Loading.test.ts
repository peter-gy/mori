/** What every `mori` command loads before it reads its arguments. */
import * as NodeFs from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { expect, it } from "@effect/vitest";

const main = NodeUrl.fileURLToPath(new URL("../src/main.ts", import.meta.url));

/** Statements that load a module as this one does, so neither types nor `import()`. */
const statement = /^(?:import|export)\s+(?!type\b)(?:[^"';]*?\bfrom\s+)?"([^"]+)";/gm;

/** The files of this workspace that `file` loads, and the packages they load. */
function loads(file: string) {
  const files = new Set([file]);
  const packages = new Set<string>();

  for (const path of files) {
    for (const [, name = ""] of NodeFs.readFileSync(path, "utf8").matchAll(statement)) {
      if (name.startsWith("node:")) {
        continue;
      }
      if (name.startsWith(".")) {
        files.add(NodePath.resolve(NodePath.dirname(path), name));
      } else if (name.startsWith("@mori/")) {
        files.add(NodeFs.realpathSync(NodeModule.createRequire(path).resolve(name)));
      } else {
        packages.add(name.split("/", name.startsWith("@") ? 2 : 1).join("/"));
      }
    }
  }

  return { files, packages };
}

it("loads no host, engine, renderer, or agent tool", () => {
  const { files, packages } = loads(main);

  expect([...packages].toSorted()).toEqual(["@effect/platform-node-shared", "effect"]);
  // The command tree, its helpers, and the declaration of each engine.
  expect(files.size).toBeLessThan(25);
  expect([...files].filter((file) => /host\.ts$|\/Http\.ts$/.test(file))).toEqual([]);
});

it("serves one engine without loading another one's program", () => {
  const serving = NodePath.join(NodePath.dirname(main), "Serving.ts");
  const { packages } = loads(serving);

  expect(packages).not.toContain("@duckdb/node-api");
  expect(packages).not.toContain("wasmoon");
});
