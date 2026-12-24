import { cellFile, open, result } from "@mori/core/testing/Served";
import { read, table } from "@mori/core/testing/ValueContract";
import { expect, it } from "@effect/vitest";
import { implementation } from "../src/host.ts";

it("keeps every digit of a table's integers, and refuses to round one among fractions", async () => {
  const s = await open(implementation, {
    "ids.lua": cellFile("--")({
      ids: "ids = { { id = 7 }, { id = 9007199254740993 }, { id = math.mininteger } }\nreturn ids",
      mixed: "mixed = { { id = 0.5 }, { id = 9007199254740993 } }\nreturn mixed",
    }),
  });

  try {
    const notebook = await s.notebook("ids.lua");

    await notebook.start();
    await notebook.run("ids", "mixed");
    const state = await notebook.state();
    const value = (name: string) => {
      const found = state.variables.find((item) => item.name === name);

      if (found === undefined) {
        throw new Error("Missing " + name);
      }

      return read(s.url, s.token, notebook.id, found);
    };

    expect(result(state, "ids").output?.data).toContain("9007199254740993");
    expect(result(state, "mixed").output?.data).toContain("9007199254740993");
    const ids = await table(await value("ids"));

    expect([...(ids.getChild("id") ?? [])]).toEqual([
      7n,
      9_007_199_254_740_993n,
      -9_223_372_036_854_775_808n,
    ]);
    const refused = await value("mixed");

    expect(refused.status).toBe(406);
    expect(await refused.json()).toMatchObject({
      detail: expect.stringContaining("convert it to a string"),
    });
  } finally {
    await s.close();
  }
});
