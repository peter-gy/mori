import type * as Arrow from "apache-arrow";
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
      const scalar = await read(host.url, "local-sql", host.handle.id, price);
      expect(scalar.headers.get("mori-capture")).toBe("sample");
      expect(scalar.headers.get("mori-captured-at")).toMatch(/^\d{4}-.*Z$/);
      expect(scalar.headers.get("mori-digest")).toBe(
        "73475cb40a568e8da8a045ced110137e159f890ac4da883b6b17dc651b3a8049",
      );
      expect(await scalar.json()).toBe(42);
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

it("preserves nested DuckDB fields, scaled decimals, and microsecond timestamps in IPC", async () => {
  const host = await setup("duckdb");
  try {
    await host.add(
      "typed",
      `typed = mo.sql(f"""SELECT [1,NULL,3] AS xs, struct_pack(label := 'a', ok := true) AS meta, 12.34::DECIMAL(8,2) AS amount, TIMESTAMP '2300-03-01 12:01:02.123457' AS stamp, [NULL, struct_pack(t := stamp)] AS events""")`,
    );
    await host.run("typed");
    const variable = (await snapshot(host.notebook)).variables.find(
      (v) => v.name === "typed",
    );
    if (!variable) {
      throw new Error("Missing typed relation");
    }
    const result = await table<{
      xs: Arrow.List<Arrow.Int64>;
      meta: Arrow.Struct<{ label: Arrow.Utf8; ok: Arrow.Bool }>;
      amount: Arrow.Decimal;
      stamp: Arrow.TimestampMicrosecond;
      events: Arrow.List<Arrow.Struct<{ t: Arrow.TimestampMicrosecond }>>;
    }>(await read(host.url, "local-sql", host.handle.id, variable));
    expect(result.getChild("amount")?.type.toString()).toContain("Decimal");
    expect(result.getChild("meta")?.get(0)?.toJSON()).toEqual({ label: "a", ok: true });
    expect(Array.from(result.getChild("xs")?.get(0) ?? [])).toEqual([1n, null, 3n]);
    expect(result.getChild("stamp")?.data[0].values[0]).toBe(10_418_932_862_123_457n);
    const events = result.getChild("events")?.get(0);
    expect(events?.get(0)).toBeNull();
    expect(events?.getChild("t")?.data[0].values[1]).toBe(10_418_932_862_123_457n);
  } finally {
    await host.close();
  }
});

it("negotiates a relation before converting its columns to Arrow", async () => {
  const host = await setup("duckdb");
  try {
    await host.add("rows", 'rows = mo.sql(f"""SELECT 1::HUGEINT AS wide""")');
    await host.run("rows");
    const variable = (await snapshot(host.notebook)).variables.find(
      (v) => v.name === "rows",
    );
    if (!variable) {
      throw new Error("Missing relation");
    }
    const response = await read(
      host.url,
      "local-sql",
      host.handle.id,
      variable,
      "application/json",
    );
    expect(response.status).toBe(406);
    expect(await response.json()).toMatchObject({ encodings: ["arrow"] });
    const rejected = await read(host.url, "local-sql", host.handle.id, variable);
    expect(await rejected.json()).toMatchObject({
      encodings: [],
      detail: "Cast SQL type HUGEINT to VARCHAR in the query to transfer it as text.",
    });
  } finally {
    await host.close();
  }
});

it("transfers full-width DuckDB integers and nanosecond timestamps as text after a cast", async () => {
  const host = await setup("duckdb");
  try {
    await host.add(
      "measurements",
      `measurements = mo.sql(f"""SELECT '170141183460469231731687303715884105727'::HUGEINT AS large_id, TIMESTAMP_NS '2026-11-28 12:00:00.123456789' AS observed_at""")`,
    );
    await host.add(
      "text",
      'text = mo.sql(f"""SELECT CAST(large_id AS VARCHAR) AS large_id, CAST(observed_at AS VARCHAR) AS observed_at FROM measurements""")',
    );
    await host.run("measurements", "text");
    const vars = (await snapshot(host.notebook)).variables;
    const text = vars.find((v) => v.name === "text");
    if (!text) {
      throw new Error("Missing measurements");
    }

    const result = await table(await read(host.url, "local-sql", host.handle.id, text));
    expect(result.get(0)?.toJSON()).toEqual({
      large_id: "170141183460469231731687303715884105727",
      observed_at: "2026-11-28 12:00:00.123456789",
    });
  } finally {
    await host.close();
  }
});
