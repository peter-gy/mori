/**
 * Keeps two Mojo workers busy until this process is killed, for `Killed.integration.test.ts`.
 *
 * ```sh
 * bun Killed.worker.ts <directory> <source of the busy cell>
 * ```
 *
 * @module
 */
import * as Served from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const [directory, source] = process.argv.slice(2);

if (directory === undefined || source === undefined) {
  throw new Error("Usage: Killed.worker.ts <directory> <source>");
}
const file = Served.cellFile("#");
const served = await Served.open(implementation, {
  "a.mojo": file({ busy: source.replaceAll("REPORT", `${directory}/a`) }),
  "b.mojo": file({ busy: source.replaceAll("REPORT", `${directory}/b`) }),
});

await Promise.all(
  ["a.mojo", "b.mojo"].map(async (path) => {
    const notebook = await served.notebook(path);

    await notebook.start();
    await notebook.run("busy");
  }),
);
