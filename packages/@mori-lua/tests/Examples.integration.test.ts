import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { writeExamples } from "../src/index.ts";
import { open, result } from "./host.ts";

it.each([
  ["physics.lua", "scene", "Bouncing balls at gravity 240"],
  ["automata.lua", "pattern", "Rule 30"],
])("runs every cell of %s and draws %s", async (file, cell, title) => {
  const s = await open(async (root) => {
    await writeExamples(root);

    return NodeFs.readdir(root);
  });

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

it("leaves a directory that already has files as it is", async () => {
  const s = await open({ "mine.lua": "-- @cell a\nlocal a = 1\n" });

  try {
    await writeExamples(s.root);
    expect(await NodeFs.readdir(s.root)).toEqual(["mine.lua"]);
    await NodeFs.rm(NodePath.join(s.root, "mine.lua"));
    await writeExamples(s.root);
    expect((await NodeFs.readdir(s.root)).sort()).toEqual([
      "automata.lua",
      "physics.lua",
    ]);
  } finally {
    await s.close();
  }
});
