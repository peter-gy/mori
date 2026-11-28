import { read, table } from "@mori/core/testing/ValueContract";
import { expect, it } from "vite-plus/test";
import { setup, snapshot } from "./host.ts";

it.each(["duckdb", "sqlite"] as const)(
  "reads every row of a %s relation and JSON scalars",
  async (engine) => {
    const host = await setup(engine);
    try {
      await host.add("price", "price = 42");
      await host.add(
        "rows",
        'rows = mo.sql(f"""WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<130) SELECT x FROM n""")',
      );
      await host.run("price", "rows");
      const vars = (await snapshot(host.notebook)).variables;
      const rows = vars.find((v) => v.name === "rows");
      const price = vars.find((v) => v.name === "price");
      if (!rows || !price) {
        throw new Error("Missing SQL bindings");
      }
      expect(
        await (await read(host.url, "local-sql", host.handle.id, price)).json(),
      ).toBe(42);
      const arrow = await table(
        await read(host.url, "local-sql", host.handle.id, rows),
      );
      expect(arrow.numRows).toBe(130);
      expect(arrow.getChild("x")?.get(129)).toBe(130n);
    } finally {
      await host.close();
    }
  },
);
