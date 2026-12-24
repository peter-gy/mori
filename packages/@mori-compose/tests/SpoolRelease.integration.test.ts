/** A blob the disk lost, which the next run that needs it captures again. */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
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
