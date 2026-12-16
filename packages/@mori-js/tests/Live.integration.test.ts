import { expect, it } from "@effect/vitest";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

it("refuses a live value outside its control", async () => {
  const s = await open(implementation, {
    "bad.js": notebookFile({
      speed: "const speed = mori.live(3);",
      reader: "speed",
    }),
  });

  try {
    const notebook = await s.notebook("bad.js");
    await notebook.start();
    await notebook.run("speed");
    const state = await notebook.state();

    expect(result(state, "speed").outcome).toMatchObject({
      kind: "failed",
      error: { kind: "invalid-live-value" },
    });
  } finally {
    await s.close();
  }
});
