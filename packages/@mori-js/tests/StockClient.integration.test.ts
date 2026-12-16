import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Bundle from "@mori/protocol/Bundle";
import * as CellFile from "@mori/core/CellFile";
import * as FileHost from "@mori/core/FileHost";
import { data, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const format = CellFile.make("//");
const examples = (root: string) => FileHost.examples(root, implementation.examples);

const byText = (a: string, b: string) => a.localeCompare(b);

it("runs every example notebook through the stock client", async () => {
  const s = await open(implementation, examples);

  try {
    expect(s.notebooks.map((record) => record.path ?? "").toSorted(byText)).toEqual([
      "automata.js",
      "orbits.js",
      "pricing.js",
    ]);

    for (const record of s.notebooks) {
      const notebook = await s.notebook(record.path ?? "");
      const state = await notebook.state();
      const ids = state.cells.map((cell) => cell.id);

      expect(ids.length).toBeGreaterThanOrEqual(8);
      await notebook.start();
      expect((await notebook.run(...ids)).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const ran = await notebook.state();

      expect(ran.executions.map((item) => item.cell_id ?? "").toSorted(byText)).toEqual(
        ids.toSorted(byText),
      );
      // A stock client draws a chart from the HTML, alone or in its bundle.
      const html = ran.outputs.map((item) =>
        item.media === null || item.media === undefined
          ? ""
          : (Bundle.representations(item.media)?.get("text/html") ?? item.media.data),
      );
      expect(html.some((markup) => markup.startsWith("<svg"))).toBe(true);
    }
  } finally {
    await s.close();
  }
});

it("reruns a forecast when a parameter changes and saves the change", async () => {
  const s = await open(implementation, examples);

  try {
    const notebook = await s.notebook("pricing.js");

    await notebook.start();
    await notebook.run("growth");
    const before = result(await notebook.state(), "summary").output?.data;

    await notebook.replace("growth", "const growth = 0.12;");
    await notebook.run("growth");
    const after = result(await notebook.state(), "summary").output?.data;

    expect(before).toContain("<strong>6.0%</strong>");
    expect(after).toContain("<strong>12.0%</strong>");
    data(await notebook.client.save());
    const text = await NodeFs.readFile(NodePath.join(s.root, "pricing.js"), "utf8");

    expect(format.decode(text).cells.find((cell) => cell.id === "growth")?.code).toBe(
      "const growth = 0.12;",
    );
  } finally {
    await s.close();
  }
});
