import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { cellFile, open, result, until } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

const scene = notebookFile({
  gravity: "const gravity = mori.live(9.8, { min: 0, max: 20, step: 0.1 });",
  fall: "const fall = gravity * 2;",
  label: "`Fall: ${fall}`",
});

it("declares live values when the runtime starts and runs their readers on commit", async () => {
  const s = await open(implementation, { "scene.js": scene });

  try {
    const notebook = await s.notebook("scene.js");

    await notebook.start();
    await notebook.run("gravity");
    let state = await notebook.state();
    const bound = result(state, "gravity").execution?.id;

    expect(result(state, "label").output?.data).toBe("Fall: 19.6");

    const runtime = await notebook.runtime();
    const committed = await Effect.runPromise(
      s.host.commitBinding({
        key: "adjust-1",
        notebookId: notebook.id,
        body: { id: "gravity", runtime_id: runtime!.id, revision: 0, value: 10 },
      }),
    );

    expect(committed).toMatchObject({ id: "gravity", revision: 1, value: 10 });
    await until(
      async () => result(await notebook.state(), "label").output?.data === "Fall: 20",
    );
    state = await notebook.state();
    expect(result(state, "gravity").execution?.id).toBe(bound);
    expect(state.variables.find((item) => item.name === "gravity")?.revision).toEqual({
      execution_id: bound,
      update: 1,
    });
  } finally {
    await s.close();
  }
});

it("binds the committed value when the live cell runs again and resets on restart", async () => {
  const s = await open(implementation, { "scene.js": scene });

  try {
    const notebook = await s.notebook("scene.js");

    await notebook.start();
    const runtime = await notebook.runtime();

    await Effect.runPromise(
      s.host.commitBinding({
        key: "adjust-before-run",
        notebookId: notebook.id,
        body: { id: "gravity", runtime_id: runtime!.id, revision: 0, value: 5 },
      }),
    );
    await notebook.run("gravity");
    expect(result(await notebook.state(), "label").output?.data).toBe("Fall: 10");

    await notebook.restart();
    await notebook.run("gravity");
    expect(result(await notebook.state(), "label").output?.data).toBe("Fall: 19.6");
  } finally {
    await s.close();
  }
});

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
