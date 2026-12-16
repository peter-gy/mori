import * as Transfer from "@mori/core/Transfer";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Analysis from "../src/Analysis.ts";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

/** A spool that records captures and holds one staged value. */
function spool() {
  const captured: Array<{ readonly name: string; readonly json: string }> = [];
  const stand: Transfer.Spool = {
    limit: 1024,
    capture: ({ name, json }) =>
      Effect.sync(() => {
        captured.push({ name, json });

        return {
          mimetype: "application/json",
          data: JSON.stringify({ receipt: name }),
        };
      }),
    load: ({ handle }) =>
      handle === "sha256-staged.json"
        ? Effect.succeed('{"rate":7.5}')
        : Effect.fail(
            new Transfer.TransferError({ message: `${handle} is not staged` }),
          ),
  };

  return { captured, stand };
}

it("parses import and export forms as syntax a binding named mori cannot intercept", () => {
  expect(
    Analysis.parseCell('const plan = await mori.load("sha256-staged.json");').form,
  ).toEqual({
    kind: "load",
    name: "plan",
    handle: "sha256-staged.json",
  });
  expect(Analysis.parseCell("const plan = await mori.load(null);").form).toEqual({
    kind: "load",
    name: "plan",
    handle: null,
  });
  expect(Analysis.parseCell("mori.export(plan);")).toMatchObject({
    form: { kind: "export", name: "plan" },
    reads: ["plan"],
    defs: [],
  });
  expect(Analysis.parseCell("mori.export(plan); print(1);").form).toBeNull();
});

it("captures the value a name holds and binds a staged value afresh", async () => {
  const { captured, stand } = spool();
  const s = await open(
    implementation,
    {
      "a.js": notebookFile({
        mori: "const mori = { export: () => 0 };",
        plan: 'const plan = { tier: "premium", sizes: [1, 2] };',
        exported: "mori.export(plan);",
        imported: 'const settings = await mori.load("sha256-staged.json");',
        doubled: "const doubled = settings.rate * 2;",
      }),
    },
    { spool: stand },
  );

  try {
    const notebook = await s.notebook("a.js");

    await notebook.start();
    expect((await notebook.run("plan", "exported")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    expect(captured).toEqual([
      { name: "plan", json: '{"tier":"premium","sizes":[1,2]}' },
    ]);

    expect((await notebook.run("imported", "doubled")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    expect(result(await notebook.state(), "doubled").variables[0]?.preview).toBe("15");
  } finally {
    await s.close();
  }
}, 60_000);

it("fails an export of a value the JSON contract refuses", async () => {
  const { captured, stand } = spool();
  const s = await open(
    implementation,
    {
      "a.js": notebookFile({
        rows: "const rows = new Map();",
        exported: "mori.export(rows);",
      }),
    },
    { spool: stand },
  );

  try {
    const notebook = await s.notebook("a.js");

    await notebook.start();
    await notebook.run("rows", "exported");
    expect(result(await notebook.state(), "exported").outcome).toMatchObject({
      kind: "failed",
      error: {
        kind: "transfer",
        message: "$ is a Map, so convert it with Object.fromEntries",
      },
    });
    expect(captured).toEqual([]);
  } finally {
    await s.close();
  }
}, 60_000);

it("refuses forms on a host without a spool", async () => {
  const s = await open(implementation, {
    "a.js": notebookFile({ exported: "mori.export(plan);" }),
  });

  try {
    const notebook = await s.notebook("a.js");

    await notebook.start();
    await notebook.run("exported");
    expect(result(await notebook.state(), "exported").outcome).toMatchObject({
      kind: "failed",
      error: { kind: "spool-unavailable" },
    });
  } finally {
    await s.close();
  }
}, 60_000);
