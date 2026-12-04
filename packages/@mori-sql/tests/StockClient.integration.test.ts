import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as Bundle from "@mori/protocol/Bundle";
import { data, setup, snapshot } from "./host.ts";
import { formatMarkdownCell } from "../src/index.ts";

for (const engine of ["sqlite", "duckdb"] as const) {
  describe(engine + " stock client cells", () => {
    let s: Awaited<ReturnType<typeof setup>>;
    beforeEach(async () => {
      s = await setup(engine);
    });
    afterEach(async () => {
      await s.close();
    });

    it("runs literal parameters, records their revisions, and recomputes a limited query", async () => {
      await s.add("n", "limit = 5");
      await s.add("x", "x = 1");
      await s.add(
        "q",
        'rows = mo.sql(f"""WITH RECURSIVE nums(i) AS (SELECT {x} UNION ALL SELECT i+1 FROM nums WHERE i<10) SELECT * FROM nums LIMIT {limit}""")',
      );
      expect(await s.run("q")).toMatchObject({ outcome: { kind: "succeeded" } });
      const state = await snapshot(s.notebook);
      expect(state.analysis?.cells.q).toMatchObject({
        parents: ["x", "n"],
        refs: ["x", "limit"],
        diagnostics: [],
      });
      expect(state.variables.find((v) => v.name === "limit")).toMatchObject({
        type: "int",
        preview: "5",
      });
      expect(state.variables.find((v) => v.name === "rows")?.preview).toBe(
        "QUERY (5 rows)",
      );
      data(
        await s.notebook.edit([
          {
            kind: "replace_cell",
            base_etag: "*",
            cell: { id: "n", code: "limit = 2" },
          },
        ]),
      );
      expect(await s.run("n")).toMatchObject({ outcome: { kind: "succeeded" } });
      expect(
        (await snapshot(s.notebook)).variables.find((v) => v.name === "rows")?.preview,
      ).toBe("QUERY (2 rows)");
    });

    it("quotes string parameters as single values and preserves doubled braces", async () => {
      await s.add("region", 'region = "O\'Brien"');
      await s.add(
        "query",
        'mo.sql(f"""SELECT {region} AS region, \'{{region}}\' AS label""")',
      );
      expect(await s.run("query")).toMatchObject({ outcome: { kind: "succeeded" } });
      const state = await snapshot(s.notebook);

      const output = state.outputs.find(
        (o) =>
          o.execution_id === state.executions.find((e) => e.cell_id === "query")!.id,
      );

      expect(output?.media?.data).toContain("O&#39;Brien");
      expect(output?.media?.data).toContain("{region}");
      expect(state.analysis?.cells.query?.refs).toEqual(["region"]);
    });

    it("reports missing and invalid f-string parameters before executing a query", async () => {
      await s.add("missing", 'mo.sql(f"SELECT {unbound}")');
      await s.add("expr", 'mo.sql(f"SELECT {1+2}")');
      await s.add("quoted", "mo.sql(f\"SELECT '{name}'\")");
      expect(await s.run("missing", "expr", "quoted")).toMatchObject({
        outcome: { kind: "failed" },
      });
      const graph = (await snapshot(s.notebook)).analysis!.cells;
      expect(graph.missing.diagnostics[0].kind).toBe("unbound-parameter");
      expect(graph.expr.diagnostics[0].kind).toBe("invalid-parameter");
      expect(graph.quoted.diagnostics[0].kind).toBe("invalid-parameter");
    });

    it("keeps editor _df assignments private and binds queries with output=False", async () => {
      await s.add("a", '_df = mo.sql("SELECT 1")');
      await s.add("b", '_df = mo.sql("SELECT 2")');
      await s.add("quiet", 'shared = mo.sql("SELECT 3 AS n", output=False)');
      await s.add("use", "SELECT n FROM shared");
      expect(await s.run("a", "b", "quiet")).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const state = await snapshot(s.notebook);
      expect(state.analysis!.cells.a.defs).toEqual([]);
      expect(state.analysis!.cells.b.defs).toEqual([]);
      expect(state.variables.map((v) => v.name)).toContain("shared");
      expect(state.variables.map((v) => v.name)).not.toContain("_df");

      const media = (id: string) =>
        state.outputs.find(
          (o) => o.execution_id === state.executions.find((e) => e.cell_id === id)?.id,
        )?.media;

      expect(media("quiet") ?? null).toBeNull();
      expect(media("use")?.data).toContain(">3</td>");
      await s.add("private", "SELECT * FROM _df");
      expect(await s.run("private")).toMatchObject({ outcome: { kind: "failed" } });
    });

    it("identifies competing definitions and skips their consumer", async () => {
      await s.add("a", 'shared = mo.sql("SELECT 1")');
      await s.add("b", 'shared = mo.sql("SELECT 2")');
      await s.add("read", "SELECT * FROM shared");
      expect(await s.run("read")).toMatchObject({ outcome: { kind: "failed" } });
      const state = await snapshot(s.notebook);
      expect(state.analysis?.cells.a.diagnostics).toMatchObject([
        { kind: "multiple-definitions", related: [{ cell_id: "b" }] },
      ]);
      expect(state.analysis?.cells.b.diagnostics).toMatchObject([
        { kind: "multiple-definitions", related: [{ cell_id: "a" }] },
      ]);
      expect(state.executions.find((e) => e.cell_id === "read")?.state).toMatchObject({
        outcome: { kind: "skipped" },
      });
    });
  });
}

it("renders Markdown as escaped HTML for stock clients, beside its source", async () => {
  const s = await setup("duckdb");

  try {
    await s.add(
      "doc",
      formatMarkdownCell(
        [
          "# Overview",
          "",
          "**Bold** and *italic* with `<code>` and [docs](https://example.com).",
          "",
          "- item",
          "",
          "```sql",
          "SELECT '<unsafe>'",
          "```",
          "",
          "| A | B |",
          "|---|---|",
          "| one | two |",
          "",
          "<img>",
        ].join("\n"),
      ),
    );
    expect(await s.run("doc")).toMatchObject({ outcome: { kind: "succeeded" } });
    const media = (await snapshot(s.notebook)).outputs[0].media!;
    const shown = Bundle.representations(media);
    expect(shown?.get("text/markdown")).toContain("# Overview");
    const html = shown?.get("text/html") ?? "";

    for (const part of [
      "<h1>Overview</h1>",
      "<strong>Bold</strong>",
      "<em>italic</em>",
      "<code>&lt;code&gt;</code>",
      '<a href="https://example.com">docs</a>',
      "<ul><li>item</li></ul>",
      "<pre><code>SELECT &#39;&lt;unsafe&gt;&#39;</code></pre>",
      "<td>two</td>",
      "<p>&lt;img&gt;</p>",
    ]) {
      expect(html).toContain(part);
    }
  } finally {
    await s.close();
  }
});
