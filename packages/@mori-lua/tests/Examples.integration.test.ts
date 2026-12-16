import { expect, it } from "@effect/vitest";
import * as FileHost from "@mori/core/FileHost";
import { open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const examples = (root: string) => FileHost.examples(root, implementation.examples);

it.each([
  ["physics.lua", "scene", "Bouncing balls at gravity 240"],
  ["automata.lua", "pattern", "Rule 30"],
])("runs every cell of %s and draws %s", async (file, cell, title) => {
  const s = await open(implementation, examples);

  try {
    const notebook = await s.notebook(file);
    const state = await notebook.state();
    const ids = state.cells.map((item) => item.id);

    await notebook.start();
    const started = performance.now();
    const run = await notebook.run(...ids);
    const elapsed = performance.now() - started;
    const after = await notebook.state();

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    for (const id of ids) {
      expect(result(after, id).outcome, id).toEqual({ kind: "succeeded" });
    }
    expect(result(after, cell).output?.data).toContain(`<title>${title}</title>`);
    expect(elapsed).toBeLessThan(5000);
  } finally {
    await s.close();
  }
});
