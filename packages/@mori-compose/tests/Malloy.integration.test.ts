import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import * as Malloy from "@mori/malloy/host";
import { open as serve } from "@mori/core/testing/Served";
import { Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

/** A `.malloynb` notebook of Malloy cells, named by their ids. */
const notebookFile = (cells: Readonly<Record<string, string>>): string =>
  Object.entries(cells)
    .map(([name, code]) => ">>>malloy // @cell " + name + "\n" + code + "\n")
    .join("");

/** A CSV of orders that tests read through `duckdb.table('orders.csv')`. */
const ordersCsv = [
  "id,customer,region,total",
  "1,ada,West,120.5",
  "2,bob,East,30",
  "3,ada,West,75",
  "4,cy,East,210",
  "5,dee,West,15",
].join("\n");

const engines = [Engines.sql, Engines.js, Engines.lua, Engines.malloy];

it("models a SQL table in Malloy and hands its query to JavaScript and Lua", async () => {
  const source = await open(
    {
      "sales.mori": document({
        sales:
          "%%sql\nSELECT * FROM (VALUES ('north', 'tea', 120), ('south', 'tea', 80), ('north', 'coffee', 150), ('east', 'coffee', 40)) AS t(region, product, units)",
        minimum: "%%js\nconst minimum = 50;",
        model: [
          "%%malloy",
          "source: sold is sales extend {",
          "  measure: total is units.sum()",
          "  view: by_region is { group_by: region; aggregate: total }",
          "}",
        ].join("\n"),
        busy: [
          "%%malloy",
          "query: busy is sold -> by_region + {",
          "  where: units > $minimum",
          "  order_by: total desc",
          "}",
        ].join("\n"),
        leader: "%%js\nconst leader = `${busy[0].region} ${busy[0].total}`;",
        count: "%%lua\nlocal count = #busy",
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("sales.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    const run = await notebook.run("sales", "minimum");

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    await until(
      () =>
        latest(stream.state, "leader").outcome !== undefined &&
        latest(stream.state, "count").outcome !== undefined,
    );
    expect(latest(stream.state, "model").variables[0]).toMatchObject({
      name: "sold",
      type: "source",
    });
    expect(latest(stream.state, "busy").variables[0]).toMatchObject({
      name: "busy",
      type: "query",
      preview: "2 rows",
    });
    expect(latest(stream.state, "leader").variables[0]?.preview).toBe("'north 270'");
    expect(latest(stream.state, "count").variables[0]?.preview).toBe("2");
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("reads the project's models and data from %%malloy cells", async () => {
  const source = await open(
    {
      "data/orders.csv": ordersCsv,
      "models/orders.malloy":
        "source: orders is duckdb.table('data/orders.csv') extend {\n  measure: revenue is total.sum()\n}\n",
      "report.mori": document({
        model: '%%malloy\nimport "models/orders.malloy"',
        west: "%%malloy\nquery: west is orders -> { where: region = 'West'; aggregate: revenue }",
        doubled: "%%js\nconst doubled = west[0].revenue * 2;",
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("report.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    await notebook.run("model");
    await until(() => latest(stream.state, "doubled").outcome !== undefined);
    expect(latest(stream.state, "doubled").variables[0]?.preview).toBe("421");
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("drops a table from another engine once no cell reads it", async () => {
  const source = await open(
    {
      "rows.mori": document({
        rows: "%%js\nconst rows = [{ a: 1 }, { a: 2 }];",
        count: "%%malloy\nrun: rows -> { aggregate: n is count() }",
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("rows.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    expect((await notebook.run("rows", "count")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });

    await notebook.replace("rows", "%%js\nconst others = 1;");
    await notebook.replace(
      "count",
      "%%malloy\nrun: duckdb.table('rows') -> { aggregate: n is count() }",
    );
    const run = await notebook.run("rows", "count");

    await until(() => stream.state.runs.get(run.id)?.state.status === "completed");
    expect(latest(stream.state, "count").outcome).toMatchObject({
      kind: "failed",
      error: { message: expect.stringMatching(/rows/) },
    });
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("links a query result from a Malloy notebook", async () => {
  const malloy = await serve(Malloy.implementation, {
    "data/orders.csv": ordersCsv,
    "shop.malloynb": notebookFile({
      top: [
        "query: top is duckdb.table('data/orders.csv') -> {",
        "  group_by: customer",
        "  aggregate: spent is total.sum()",
        "  order_by: spent desc",
        "  limit: 2",
        "}",
      ].join("\n"),
    }),
  });

  try {
    const shop = await malloy.notebook("shop.malloynb");

    await shop.start();
    await shop.run("top");
    const path = NodePath.join(malloy.project?.root ?? malloy.root, "shop.malloynb");
    const compose = await open(
      {
        "linked.mori": document({
          link: "%%link malloy:" + path + "\nbest = top",
          names: "%%js\nconst names = best.map((row) => row.customer).join(', ');",
        }),
      },
      {
        engines,
        grants: [
          {
            name: "mori-malloy",
            engine: "malloy",
            paths: [path],
            operations: ["mori.value.read"],
            url: malloy.url,
            token: malloy.token,
          },
        ],
      },
    );

    try {
      const notebook = await compose.notebook("linked.mori");
      const stream = follow(notebook.client);

      try {
        await until(() => stream.state.ready);
        await notebook.start();
        await notebook.run("link");
        await until(() => latest(stream.state, "names").outcome !== undefined);
        expect(latest(stream.state, "names").variables[0]?.preview).toBe("'cy, ada'");
      } finally {
        stream.close();
      }
    } finally {
      await compose.close();
    }
  } finally {
    await malloy.close();
  }
}, 60_000);
