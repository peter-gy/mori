/**
 * Serves one Hurl document and runs its cell until this process is killed, for
 * `Killed.integration.test.ts`.
 *
 * ```sh
 * bun Killed.worker.ts <source of the cell>
 * ```
 *
 * @module
 */
import * as Served from "@mori/core/testing/Served";
import { Redacted } from "effect";
import { make } from "../src/host.ts";

const [source] = process.argv.slice(2);

if (source === undefined) {
  throw new Error("Usage: Killed.worker.ts <source>");
}
const served = await Served.open(
  make({ secrets: { token: Redacted.make("killed-secret-81c2") } }),
  { "killed.hurl": Served.cellFile("#")({ waits: source }) },
);
const notebook = await served.notebook("killed.hurl");

await notebook.start();
await notebook.run("waits");
