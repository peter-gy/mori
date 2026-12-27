import * as Transfer from "@mori/core/Transfer";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Analysis from "../src/Analysis.ts";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

/** A spool that holds one staged value. */
const spool: Transfer.Spool = {
  load: ({ handle }) =>
    handle === "sha256-staged.json"
      ? Effect.succeed('{"rate":7.5}')
      : Effect.fail(new Transfer.TransferError({ message: `${handle} is not staged` })),
};

it("parses an import form as syntax a binding named mori cannot intercept", () => {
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
});

it("binds a staged value afresh", async () => {
  const s = await open(
    implementation,
    {
      "a.js": notebookFile({
        mori: "const mori = { load: () => 0 };",
        imported: 'const settings = await mori.load("sha256-staged.json");',
        doubled: "const doubled = settings.rate * 2;",
        missing: 'const missing = await mori.load("sha256-other.json");',
      }),
    },
    { spool },
  );

  try {
    const notebook = await s.notebook("a.js");

    await notebook.start();
    expect((await notebook.run("mori", "imported", "doubled")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    expect(result(await notebook.state(), "doubled").variables[0]?.preview).toBe("15");

    await notebook.run("missing");
    expect(result(await notebook.state(), "missing").outcome).toMatchObject({
      kind: "failed",
      error: { kind: "transfer", message: "sha256-other.json is not staged" },
    });
  } finally {
    await s.close();
  }
}, 60_000);

it("refuses an import on a host without a spool", async () => {
  const s = await open(implementation, {
    "a.js": notebookFile({ plan: "const plan = await mori.load(null);" }),
  });

  try {
    const notebook = await s.notebook("a.js");

    await notebook.start();
    await notebook.run("plan");
    expect(result(await notebook.state(), "plan").outcome).toMatchObject({
      kind: "failed",
      error: { kind: "spool-unavailable" },
    });
  } finally {
    await s.close();
  }
}, 60_000);
