/**
 * What the spool keeps on disk once the notebook that captured it is gone: nothing, while
 * the values of the host's other notebooks stay readable. A blob the disk lost is captured
 * again by the next run that needs it.
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { data } from "@mori/core/testing/Served";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vite-plus/test";
import { document, follow, latest, open, until } from "./host.ts";

/** The blobs and captures every instance under `root` holds. */
const filesOf = async (root: string) =>
  (await NodeFs.readdir(NodePath.join(root, ".state"), { recursive: true })).filter(
    (name) => /\/spool\/.*\.(?:json|arrow|part)$/.test(name),
  );

const crossing = (value: number, ms: number) =>
  document({
    base: `%%sql\nbase = ${value}`,
    total: `%%js\nconst total = await new Promise((resolve) => setTimeout(() => resolve(base * 2), ${ms}));`,
  });

it("deletes the blobs of a notebook with the notebook", async () => {
  const compose = await open({
    "gone.mori": crossing(500, 0),
    "kept.mori": crossing(700, 0),
  });
  onTestFinished(() => compose.close());
  const gone = await compose.notebook("gone.mori");
  const kept = await compose.notebook("kept.mori");
  await kept.start();
  await kept.run("base");
  const before = await filesOf(compose.root);
  await gone.start();
  await gone.run("base");
  expect((await filesOf(compose.root)).length).toBeGreaterThan(before.length);

  await gone.client.stop();
  await until(async () => (await gone.client.delete()).ok);

  await until(async () => (await filesOf(compose.root)).length <= before.length, 3000);
  expect(await filesOf(compose.root)).toEqual(before);
  // The kept notebook's value still crosses into its JavaScript cell.
  expect((await kept.run("total")).state).toMatchObject({
    outcome: { kind: "succeeded" },
  });
});

it("deletes the blobs an interrupted cell had staged with its notebook", async () => {
  const compose = await open({ "gone.mori": crossing(500, 60_000) });
  onTestFinished(() => compose.close());
  const gone = await compose.notebook("gone.mori");
  await gone.start();
  data(await gone.client.run({ cells: [{ id: "base" }] }));
  await until(async () => (await filesOf(compose.root)).length > 0);

  // The host drops the notebook itself while its cell runs, as for a file that left.
  await Effect.runPromise(compose.host.removeNotebook(gone.id));

  await until(async () => (await filesOf(compose.root)).length === 0, 3000);
}, 30_000);

it("captures a value again once a read found its blob missing", async () => {
  const compose = await open(
    { "doc.mori": crossing(500, 0) },
    { onCellChange: "lazy" },
  );
  onTestFinished(() => compose.close());
  const notebook = await compose.notebook("doc.mori");
  const stream = follow(notebook.client);
  onTestFinished(stream.close);
  await notebook.start();
  await notebook.run("total");
  await until(() => latest(stream.state, "base").variables.length === 1);
  const [variable] = latest(stream.state, "base").variables;
  for (const file of await filesOf(compose.root)) {
    await NodeFs.rm(NodePath.join(compose.root, ".state", file));
  }
  const handle = await Effect.runPromise(compose.host.notebook(notebook.id));

  // The SQL engine still holds the value, so losing the file loses no value.
  const read = await Effect.runPromise(
    handle.readValue("base", variable?.revision ?? { execution_id: "", update: 0 }),
  );
  expect(Buffer.concat(read.chunks).toString()).toBe("500");
  await notebook.replace("total", "%%js\nconst total = base * 3;");
  expect((await notebook.run("total")).state).toMatchObject({
    outcome: { kind: "succeeded" },
  });
});
