import { Effect } from "effect";
import { table } from "@mori/core/testing/ValueContract";
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { document, open } from "./host.ts";

it("publishes each notebook's engines in the catalog and follows their runtime state", async () => {
  const host = await open({ "single.mori": document({ rate: "%%sql\nrate = 8" }) });
  const session = new Session.HostSession(
    Session.connect({ url: host.client.url, token: "compose" }),
  );
  try {
    const nb = await host.notebook("single.mori");
    const idle = await session.waitFor(
      (s) => s.composites.get(nb.id)?.engines.sql?.status === "idle",
    );
    expect(Object.keys(idle.composites.get(nb.id)?.engines ?? {})).toEqual(["sql"]);
    await nb.start();
    await nb.run("rate");
    await session.waitFor(
      (s) => s.composites.get(nb.id)?.engines.sql?.status === "ready",
    );
  } finally {
    session.close();
    await host.close();
  }
});

it("serves a captured relation and materializes its rows in a JavaScript consumer", async () => {
  const host = await open({
    "table.mori": document({
      source: '%%sql\nsource = mo.sql(f"""SELECT 7 AS x UNION ALL SELECT 11 AS x""")',
      total: "%%js\nconst total = source.reduce((n,row)=>n+row.x,0);",
    }),
  });
  const client = Session.connect({ url: host.client.url, token: "compose" });
  try {
    const nb = await host.notebook("table.mori");
    const session = new Session.NotebookSession(client.notebook(nb.id));
    try {
      await session.ready;
      await nb.start();
      expect((await nb.run("source", "total")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const state = await session.waitFor((s) =>
        [...s.variables.values()].some((v) => v.name === "total"),
      );
      for (const variable of state.variables.values()) {
        const response = await Effect.runPromise(
          session.client.readValue(variable.name, variable.revision),
        );
        if (variable.name === "source") {
          expect(response.headers.get("mori-capture")).toBe("snapshot");
          expect((await table(response)).numRows).toBe(2);
        }
        if (variable.name === "total") {
          expect(await response.json()).toBe(18);
        }
      }
    } finally {
      session.close();
    }
  } finally {
    await host.close();
  }
});
