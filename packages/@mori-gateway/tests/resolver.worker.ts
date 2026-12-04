/**
 * Resolves one bookmark over and over in a process of its own, so a test can race
 * resolutions in another runtime against saves. It prints `ready` once it resolves,
 * resolves until its standard input ends, and then prints how often each status came
 * back, as JSON.
 *
 * ```sh
 * bun resolver.worker.ts <state directory> <project root> <locator>
 * ```
 */
import * as NodeTimers from "node:timers/promises";
import type { CatalogState } from "@mori/clients/Session";
import * as NotebookLinks from "../src/NotebookLinks.ts";

const [stateDir, root, source] = process.argv.slice(2);
const locator = source === undefined ? undefined : NotebookLinks.parse(source);

if (stateDir === undefined || root === undefined || locator === undefined) {
  throw new Error(
    "Usage: resolver.worker.ts <state directory> <project root> <locator>",
  );
}

const catalog: CatalogState = {
  phase: "live",
  status: "connected",
  host: null,
  composites: new Map(),
  guides: new Map(),
  runtimes: new Map(),
  attachments: new Map(),
  projects: new Map([
    [
      "p1",
      {
        id: "p1",
        name: "project",
        root,
        status: "indexed",
        message: null,
        operations: [],
      },
    ],
  ]),
  notebooks: new Map([
    [
      "n1",
      {
        id: "n1",
        project_id: "p1",
        name: "book.js",
        path: "book.js",
        modified_at: null,
        operations: [],
      },
    ],
  ]),
};

let open = true;
process.stdin.on("end", () => {
  open = false;
});
process.stdin.resume();

const counts: Record<string, number> = {};
process.stdout.write("ready\n");

while (open) {
  const resolved = await NotebookLinks.resolve(
    catalog,
    locator.host,
    stateDir,
    locator,
  );
  counts[resolved.status] = (counts[resolved.status] ?? 0) + 1;
  await NodeTimers.setImmediate();
}

process.stdout.write(JSON.stringify(counts) + "\n");
