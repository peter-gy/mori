/**
 * Keeps an R worker busy until this process is killed, for `Killed.integration.test.ts`.
 *
 * ```sh
 * bun Killed.worker.ts <source of the busy cell>
 * ```
 *
 * @module
 */
import * as Engine from "../src/internal/engine.ts";

const [source] = process.argv.slice(2);

if (source === undefined) {
  throw new Error("Usage: Killed.worker.ts <source>");
}
const engine = await Engine.spawn(
  { console: () => undefined, reset: () => undefined, exit: () => undefined },
  [],
);

await engine.run({
  kind: "run",
  executionId: "ex-1",
  run: 1,
  source,
  inputs: [],
  outputs: [],
  track: [],
});
