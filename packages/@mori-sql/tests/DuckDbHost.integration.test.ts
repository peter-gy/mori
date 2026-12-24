import * as Fs from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { Protocol } from "@mori/core";
import { Effect, Schema, Stream } from "effect";
import { overlay } from "../src/internal/sidecar.ts";
import { Workspace, formatSqlCell } from "../src/host.ts";
import { setup, snapshot, data, interrupted } from "./host.ts";

describe("DuckDB host", () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    s = await setup("duckdb");
  });
  afterEach(async () => {
    await s?.close();
  });
  it("runs a cell an undo brought back again for the cells that read it", async () => {
    const add = async (name: string, code: string) =>
      data(
        await s.notebook.edit([
          { kind: "create_cell", cell: { id: name, name, code } },
        ]),
      );

    await add("source", "SELECT 1 AS n");
    await add("reader", "SELECT n + 1 AS m FROM source");
    expect(await s.run("source")).toMatchObject({ outcome: { kind: "succeeded" } });
    data(
      await s.notebook.edit([{ kind: "delete_cell", id: "source", base_etag: "*" }]),
    );
    await add("source", "SELECT 1 AS n");
    expect(await s.run("reader")).toMatchObject({ outcome: { kind: "succeeded" } });

    // The deletion took the result of `source`, so what `reader` read is a new one.
    const { executions, variables } = await snapshot(s.notebook);
    const read = executions.find((item) => item.cell_id === "reader");
    const source = variables.find((item) => item.name === "source");

    expect(source).toBeDefined();
    expect(read?.state).toMatchObject({ depends_on: { source: source?.revision } });
  });
  it("publishes six tables, five views and direct FK and reporting edges", async () => {
    const { cells, analysis } = await snapshot(s.notebook);
    expect(cells).toHaveLength(12);
    expect(cells[0].code).toContain("mo.md(");
    const byName = new Map(cells.map((c) => [c.name, c]));

    const parents = (name: string) =>
      analysis!.cells[byName.get(name)!.id]
        .parents!.map((id) => cells.find((c) => c.id === id)!.name)
        .sort();

    expect(parents("raw__orders")).toEqual(["raw__customers"]);
    expect(parents("staging__enriched_orders")).toEqual([
      "raw__customers",
      "raw__line_items",
      "raw__orders",
      "raw__products",
    ]);
    expect(parents("analytics__monthly_cohort_revenue")).toEqual([
      "staging__enriched_orders",
    ]);
    expect(parents("analytics__customer_ltv_segments")).toEqual([
      "analytics__monthly_cohort_revenue",
    ]);
    expect(parents("analytics__executive_kpis")).toEqual([
      "analytics__customer_ltv_segments",
    ]);
    expect(parents("analytics__fulfillment_sla")).toEqual([
      "analytics__customer_ltv_segments",
      "raw__orders",
      "raw__shipments",
    ]);
    expect(await s.run(byName.get("raw__customers")!.id)).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const result = await snapshot(s.notebook);
    expect(result.variables.find((v) => v.name === "raw__orders")?.preview).toBe(
      "TABLE (1,600 rows)",
    );
    expect(
      result.outputs.some(
        (o) =>
          o.media?.data.includes("Showing 100 of 1,600 rows") &&
          o.media?.data.includes("FK"),
      ),
    ).toBe(true);
    expect(
      result.variables.find((v) => v.name === "analytics__executive_kpis")?.preview,
    ).toBe("VIEW (2 rows)");
  });
  it("re-evaluates composed query bindings, escapes HTML and persists the query overlay", async () => {
    await s.add("a", formatSqlCell("SELECT '<script>' AS x", "high_value"));
    await s.add("b", formatSqlCell("SELECT x FROM high_value", "report"));
    expect(await s.run("a")).toMatchObject({ outcome: { kind: "succeeded" } });
    const state = await snapshot(s.notebook);
    expect(state.outputs.every((o) => o.media?.data.includes("&lt;script&gt;"))).toBe(
      true,
    );
    expect(state.executions.find((e) => e.cell_id === "b")?.state).toMatchObject({
      depends_on: {
        high_value: state.variables.find((v) => v.name === "high_value")!.revision,
      },
    });
    data(await s.notebook.save());

    const saved = Schema.decodeUnknownSync(Schema.fromJsonString(overlay))(
      await Fs.readFile(s.path + ".mori.json", "utf8"),
    );

    expect(saved.cells.map((c) => c.id)).toEqual(["a", "b"]);
    const fork = await Effect.runPromise(s.sql.forkDatabase(s.handle.id));
    const peer = s.client.notebook(fork.id);
    expect((await snapshot(peer)).cells.some((c) => c.id === "b")).toBe(true);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const other = yield* Workspace.make({ files: [s.path], cellFormat: "raw" });
          const events = yield* other.host.events({});

          const first = yield* Stream.runHead(
            events.pipe(Stream.filter((e) => e.event === "notebook")),
          );

          if (first._tag !== "Some") {
            throw new Error("Missing notebook");
          }

          const notebook = yield* other.host.notebook(
            Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(
              first.value.data.notebook,
            ).id,
          );

          const doc = yield* notebook.document;
          expect(doc.cells.get("b")!.code).toContain("FROM high_value");
          expect(
            [...doc.cells.values()].find((c) => c.name === "raw__orders")!.code,
          ).toMatch(/^CREATE TABLE/);
        }),
      ),
    );
  });
  // Stopping native work and recovering the connection takes longer on a loaded
  // machine than the default timeout allows.
  it("interrupts a native query and keeps the connection usable", async () => {
    await interrupted(
      s,
      "SELECT sum(sin(i+j)) FROM range(1000000) a(i),range(1000000) b(j)",
      "interrupt",
    );
  });
  it("updates bound table revisions on writes to a fork", async () => {
    const fork = await Effect.runPromise(s.sql.forkDatabase(s.handle.id));
    const peer = s.client.notebook(fork.id);
    const before = await snapshot(peer);
    const orders = before.cells.find((c) => c.name === "raw__orders")!;
    const start = data(await peer.start());
    await Effect.runPromise(fork.awaitRuntime(start.id));

    const run = async (id: string) =>
      (
        await Effect.runPromise(
          fork.awaitRun(data(await peer.run({ cells: [{ id }] })).id),
        )
      )?.state;

    expect(await run(orders.id)).toMatchObject({ outcome: { kind: "succeeded" } });
    const bound = await snapshot(peer);
    const revision = bound.variables.find((v) => v.name === "raw__orders")!.revision;
    data(
      await peer.edit([
        {
          kind: "create_cell",
          cell: {
            id: "mutation",
            code: "UPDATE raw.orders SET placed_at = placed_at + INTERVAL '1 day' WHERE id=1",
          },
        },
      ]),
    );
    expect(await run("mutation")).toMatchObject({ outcome: { kind: "succeeded" } });
    const changed = await snapshot(peer);
    expect(changed.variables.find((v) => v.name === "raw__orders")!.revision).toEqual({
      ...revision,
      update: 1,
    });
    const enriched = changed.cells.find((c) => c.name === "staging__enriched_orders")!;
    expect(
      changed.executions.find((e) => e.cell_id === enriched.id)!.state,
    ).toMatchObject({ depends_on: { raw__orders: revision } });
  });
  it("keeps independently requested results when another branch fails", async () => {
    await s.add(
      "broken",
      formatSqlCell("SELECT * FROM missing_source", "broken_result"),
    );
    await s.add("dependent", "SELECT * FROM broken_result");
    await s.add("independent", "SELECT 42");
    expect(await s.run("broken", "independent")).toMatchObject({
      outcome: { kind: "failed" },
    });
    const result = await snapshot(s.notebook);

    const state = (id: string) =>
      result.executions.find((e) => e.cell_id === id)!.state;

    expect(state("dependent")).toMatchObject({ outcome: { kind: "skipped" } });
    expect(state("independent")).toMatchObject({ outcome: { kind: "succeeded" } });
  });
  it("offers reload and overwrite when another writer edits the sidecar", async () => {
    await s.add("saved", "SELECT 1");
    data(await s.notebook.save());
    const path = s.path + ".mori.json";

    const external = Schema.decodeUnknownSync(Schema.fromJsonString(overlay))(
      await Fs.readFile(path, "utf8"),
    );
    const [first, ...rest] = external.cells;
    expect(first?.id).toBe("saved");
    await Fs.writeFile(
      path,
      JSON.stringify({ ...external, cells: [{ ...first, code: "SELECT 2" }, ...rest] }),
    );
    expect(await s.notebook.save()).toMatchObject({ ok: false, status: 409 });
    data(await s.notebook.save({ decisions: { sidecar: "reload" } }));
    expect((await snapshot(s.notebook)).cells.find((c) => c.id === "saved")?.code).toBe(
      "SELECT 2",
    );
  });
  it("checks parameter placeholders as values of the parameter's kind", async () => {
    await s.add("since", "since = '2024-01-01'");
    await s.add("rows", "rows = 5");
    await s.add("typed", 'typed = mo.sql(f"""SELECT DATE {since} AS day""")');
    await s.add("cast", 'cast = mo.sql(f"""SELECT {since}::DATE AS day""")');
    await s.add(
      "sample",
      'sample = mo.sql(f"""SELECT * FROM range(10) USING SAMPLE {rows} ROWS""")',
    );
    await s.add("broken", 'broken = mo.sql(f"""SELECT DATE {since} FRUM orders""")');
    const diagnostics = async (id: string) =>
      (await snapshot(s.notebook)).analysis?.cells[id]?.diagnostics;
    await expect
      .poll(async () => (await diagnostics("broken"))?.[0]?.kind)
      .toBe("syntax");
    expect(await diagnostics("typed")).toEqual([]);
    expect(await diagnostics("cast")).toEqual([]);
    expect(await diagnostics("sample")).toEqual([]);
  });
  it("reports native parse positions and protects file-backed tables", async () => {
    await s.add("broken", formatSqlCell("SELECT '😀' AS x FRUM orders", "bad"));
    await s.add("change", "DELETE FROM raw.orders");
    await expect
      .poll(
        async () =>
          (await snapshot(s.notebook)).analysis?.cells.broken?.diagnostics[0]?.range,
      )
      .toEqual({ start: { line: 2, character: 21 }, end: { line: 2, character: 22 } });
    expect(await s.run("change")).toMatchObject({ outcome: { kind: "failed" } });
    expect(
      (await snapshot(s.notebook)).outputs.some((o) =>
        o.media?.data.includes("read-write"),
      ),
    ).toBe(true);
  });
});
