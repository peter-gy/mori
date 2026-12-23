import { describe, expect, it } from "@effect/vitest";
import * as Protocol from "@mori/core/Protocol";
import * as Bundle from "@mori/protocol/Bundle";
import { Effect } from "effect";
import { open, result } from "@mori/core/testing/Served";
import * as ValueContract from "@mori/core/testing/ValueContract";
import { implementation } from "../src/host.ts";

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

const models = {
  "data/orders.csv": ordersCsv,
  "models/base.malloy": [
    "source: orders is duckdb.table('data/orders.csv') extend {",
    "  measure: revenue is total.sum()",
    "  measure: order_count is count()",
    "  view: by_customer is { group_by: customer; aggregate: revenue }",
    "}",
    "",
  ].join("\n"),
  "models/west.malloy": [
    'import "base.malloy"',
    "",
    "source: west is orders extend { where: region = 'West' }",
    "",
  ].join("\n"),
};

describe("models", () => {
  it("composes model files through imports and runs a query on the result", async () => {
    const s = await open(implementation, {
      ...models,
      "report.malloynb": notebookFile({
        model: 'import "models/west.malloy"',
        totals: "run: west -> { aggregate: revenue, order_count }",
      }),
    });

    try {
      const notebook = await s.notebook("report.malloynb");

      await notebook.start();
      await notebook.run("totals");
      const state = await notebook.state();
      const totals = result(state, "totals");

      expect(state.analysis?.cells["totals"]?.parents).toEqual(["model"]);
      expect(totals.outcome).toEqual({ kind: "succeeded" });
      expect(totals.output?.data).toContain("1 rows");
      expect(totals.console).toContain("WHERE base.\"region\"='West'");
      // The compiled SQL waits behind a closed disclosure.
      expect(totals.console).toMatch(/^<details><summary>Compiled SQL<\/summary>/);

      const execution = totals.execution!.id;
      const page = await Effect.runPromise(
        s.host.queryRelation(
          Protocol.Schemas.NotebookId.make(notebook.id),
          execution,
          execution,
          {
            kind: "page",
            offset: 0,
            limit: 10,
          },
        ),
      );

      expect(page).toMatchObject({ kind: "page", total: 1, rows: [["210.5", "3"]] });
    } finally {
      await s.close();
    }
  });

  it("opens a model file as a notebook whose source cells show their schema", async () => {
    const s = await open(implementation, models);

    try {
      expect(s.notebooks.map((record) => record.path)).toEqual([
        "models/base.malloy",
        "models/west.malloy",
      ]);
      const notebook = await s.notebook("models/west.malloy");

      await notebook.start();
      await notebook.run("west");
      const west = result(await notebook.state(), "west");

      expect(
        west.variables.map(({ name, type, preview }) => ({ name, type, preview })),
      ).toEqual([
        { name: "west", type: "source", preview: "4 dimensions · 2 measures · 1 view" },
      ]);
      expect(west.output?.data).toContain("<code>by_customer</code></td><td");
    } finally {
      await s.close();
    }
  });
});

describe("runs", () => {
  it("reruns the cells that read a given when its default changes", async () => {
    const s = await open(implementation, {
      "data/orders.csv": ordersCsv,
      "orders.malloynb": notebookFile({
        params: "##! experimental.givens\ngiven: threshold :: number is 50",
        large: [
          "run: duckdb.table('data/orders.csv') -> {",
          "  where: total > $threshold",
          "  aggregate: n is count()",
          "}",
        ].join("\n"),
      }),
    });

    try {
      const notebook = await s.notebook("orders.malloynb");

      await notebook.start();
      await notebook.run("large");
      const first = result(await notebook.state(), "large").execution!.id;

      await notebook.replace(
        "params",
        "##! experimental.givens\ngiven: threshold :: number is 100",
      );
      await notebook.run("params");
      const state = await notebook.state();
      const large = result(state, "large");

      expect(large.execution!.id).not.toBe(first);
      expect(large.variables).toEqual([]);
      const page = await Effect.runPromise(
        s.host.queryRelation(
          Protocol.Schemas.NotebookId.make(notebook.id),
          large.execution!.id,
          large.execution!.id,
          { kind: "page", offset: 0, limit: 1 },
        ),
      );

      expect(page).toMatchObject({ rows: [["2"]] });
    } finally {
      await s.close();
    }
  });

  it("fails a cell where Malloy finds the problem and skips the cells that read it", async () => {
    const s = await open(implementation, {
      "data/orders.csv": ordersCsv,
      "broken.malloynb": notebookFile({
        orders:
          "source: orders is duckdb.table('data/orders.csv') extend {\n  dimension: big is nope > 1\n}",
        reader: "run: orders -> { aggregate: n is count() }",
      }),
    });

    try {
      const notebook = await s.notebook("broken.malloynb");

      await notebook.start();
      await notebook.run("reader");
      const state = await notebook.state();

      expect(result(state, "orders").outcome).toMatchObject({
        kind: "failed",
        error: {
          kind: "compile",
          message: "'nope' is not defined",
          range: { start: { line: 1, character: 20 } },
        },
      });
      expect(result(state, "reader").outcome).toMatchObject({
        kind: "skipped",
        reason: "upstream-failed",
      });
    } finally {
      await s.close();
    }
  });

  it("renders Markdown cells and runs scratch Malloy on the notebook's model", async () => {
    const s = await open(implementation, {
      "data/orders.csv": ordersCsv,
      "notes.malloynb": [
        ">>>markdown // @cell intro",
        "# Orders",
        ">>>malloy // @cell orders",
        "source: orders is duckdb.table('data/orders.csv')",
        "",
      ].join("\n"),
    });

    try {
      const notebook = await s.notebook("notes.malloynb");

      await notebook.start();
      await notebook.run("intro", "orders");
      const run = await notebook.execute(
        "run: orders -> { group_by: region; order_by: region }",
      );
      const state = await notebook.state();
      const scratch = state.executions.find((item) => item.run_id === run.id);

      expect(result(state, "intro").output).toEqual(
        Bundle.make({ "text/html": "<h1>Orders</h1>", "text/markdown": "# Orders" }),
      );
      expect(scratch?.state).toMatchObject({ outcome: { kind: "succeeded" } });
      const page = await Effect.runPromise(
        s.host.queryRelation(
          Protocol.Schemas.NotebookId.make(notebook.id),
          scratch!.id,
          scratch!.id,
          { kind: "page", offset: 0, limit: 5 },
        ),
      );

      expect(page).toMatchObject({ rows: [["East"], ["West"]] });
    } finally {
      await s.close();
    }
  });

  it("keeps every row of a run while clients read values", async () => {
    const rows = 300_000;
    const s = await open(implementation, {
      "data/orders.csv": ordersCsv,
      "reads.malloynb": notebookFile({
        orders: "source: orders is duckdb.table('data/orders.csv')",
        many: `run: duckdb.sql("""SELECT range AS n FROM range(${rows})""") -> { select: * }`,
      }),
    });

    try {
      const notebook = await s.notebook("reads.malloynb");

      await notebook.start();
      await notebook.run("orders");
      const orders = (await notebook.state()).variables.find(
        (variable) => variable.name === "orders",
      );
      const read = async () => {
        const reply = await ValueContract.read(s.url, s.token, notebook.id, orders!);

        return (await ValueContract.table(reply)).numRows;
      };
      let running = true;
      const run = notebook.run("many").finally(() => {
        running = false;
      });
      const counts: Array<number> = [];

      while (running) {
        counts.push(...(await Promise.all([read(), read()])));
      }
      await run;
      const many = result(await notebook.state(), "many");

      expect(many.outcome).toEqual({ kind: "succeeded" });
      expect(many.relation).toMatchObject({ rows });
      expect(new Set(counts)).toEqual(new Set([5]));
    } finally {
      await s.close();
    }
  });
});
