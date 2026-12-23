/**
 * Moves nodes on one canvas file from a process of its own, so a test can race it
 * against writers in other processes. It makes `count` edits, each placing a node named
 * after `writer`, and prints how many landed.
 *
 * ```sh
 * bun LayoutFile.worker.ts <project> <notebook> <writer> <count>
 * ```
 */
import { Effect } from "effect";
import * as LayoutFile from "../src/LayoutFile.ts";

const [project, notebook, writer, count] = process.argv.slice(2);

if (project === undefined || notebook === undefined || writer === undefined) {
  throw new Error("Usage: LayoutFile.worker.ts <project> <notebook> <writer> <count>");
}

let landed = 0;

for (let at = 0; at < Number(count); at++) {
  await Effect.runPromise(
    LayoutFile.edit(project, notebook, (canvas) => ({
      ...canvas,
      positions: { ...canvas.positions, [`${writer}-${at}`]: { x: at, y: 0 } },
    })),
  );
  landed += 1;
}

process.stdout.write(String(landed));
