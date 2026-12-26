import { expect, it } from "@effect/vitest";
import * as FileHost from "@mori/core/FileHost";
import { open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

it.each([
  ["savings.cpp", "savings", "$1,004,515"],
  ["julia.cpp", "picture", "data:image/png;base64,"],
])("runs every cell of %s", async (file, cell, shown) => {
  const s = await open(implementation, (root) =>
    FileHost.examples(root, implementation.examples),
  );

  try {
    const notebook = await s.notebook(file);
    const ids = (await notebook.state()).cells.map((item) => item.id);

    await notebook.start();
    await notebook.run(...ids);
    const after = await notebook.state();

    for (const id of ids) {
      expect(result(after, id).outcome, id).toEqual({ kind: "succeeded" });
    }
    expect(result(after, cell).output?.data).toContain(shown);
  } finally {
    await s.close();
  }
});
