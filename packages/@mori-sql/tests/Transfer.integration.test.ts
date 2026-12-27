import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import { parseSqlCell } from "../src/host.ts";
import { data, setup, snapshot } from "./host.ts";

/** A spool that holds one staged value. */
const spool: Transfer.Spool = {
  load: ({ handle }) =>
    handle === "sha256-staged.json"
      ? Effect.succeed("7.5")
      : Effect.fail(new Transfer.TransferError({ message: `${handle} is not staged` })),
};

it("parses import forms, and leaves other cells alone", () => {
  expect(parseSqlCell('rate = mori.load("sha256-staged.json")')).toMatchObject({
    kind: "import",
    name: "rate",
    handle: "sha256-staged.json",
  });
  expect(parseSqlCell("rate = mori.load(null)")).toMatchObject({
    kind: "import",
    handle: null,
  });
  expect(parseSqlCell("SELECT mori.load(null)").kind).toBe("sql");
});

it("binds an import as a typed parameter", async () => {
  const s = await setup("duckdb", { spool });

  try {
    await s.add("rate", 'rate = mori.load("sha256-staged.json")');
    await s.add("doubled", 'doubled = mo.sql(f"""SELECT {rate} * 2 AS v""")');

    expect(await s.run("rate", "doubled")).toMatchObject({
      outcome: { kind: "succeeded" },
    });

    const state = await snapshot(s.notebook);

    expect(state.variables.find((item) => item.name === "rate")).toMatchObject({
      type: "float",
      preview: "7.5",
    });
    expect(state.analysis?.cells["doubled"]?.parents).toEqual(["rate"]);
  } finally {
    await s.close();
  }
}, 60_000);

it("fails an import whose handle is not staged", async () => {
  const s = await setup("duckdb", { spool });

  try {
    await s.add("missing", 'missing = mori.load("sha256-other.json")');
    expect(await s.run("missing")).toMatchObject({ outcome: { kind: "failed" } });

    const state = await snapshot(s.notebook);

    expect(
      state.executions.find((item) => item.cell_id === "missing")?.state,
    ).toMatchObject({ outcome: { kind: "failed", error: { kind: "transfer" } } });
  } finally {
    await s.close();
  }
}, 60_000);

it("refuses an import on a host without a spool", async () => {
  const s = await setup("duckdb");

  try {
    await s.add("threshold", "threshold = mori.load(null)");
    expect(await s.run("threshold")).toMatchObject({ outcome: { kind: "failed" } });

    const state = await snapshot(s.notebook);

    expect(
      state.analysis?.cells["threshold"]?.diagnostics.map((item) => item.kind),
    ).toContain("spool-unavailable");
  } finally {
    await s.close();
  }
}, 60_000);

it("runs only the requested cells and their stale parents when lazy", async () => {
  const s = await setup("duckdb", { onCellChange: "lazy" });

  try {
    await s.add("a", "a = 1");
    await s.add("b", 'b = mo.sql(f"""SELECT {a} AS v""")');
    expect(await s.run("a")).toMatchObject({ outcome: { kind: "succeeded" } });

    const first = await snapshot(s.notebook);

    expect(first.executions.some((item) => item.cell_id === "b")).toBe(false);

    data(
      await s.notebook.edit([
        { kind: "replace_cell", base_etag: "*", cell: { id: "a", code: "a = 2" } },
      ]),
    );
    expect(await s.run("b")).toMatchObject({ outcome: { kind: "succeeded" } });

    const second = await snapshot(s.notebook);
    const a = second.executions.find((item) => item.cell_id === "a");

    expect(a?.code_fingerprint).toBe(
      second.cells.find((cell) => cell.id === "a")?.code_fingerprint,
    );
  } finally {
    await s.close();
  }
}, 60_000);

it("loads a staged table with its column types and the source's wall-clock times", async () => {
  const trips = new Table.Builder([
    { name: "started_at", type: Table.sqlType("TIMESTAMP") },
    { name: "minutes", type: Table.sqlType("DOUBLE") },
  ]);
  // 2025-04-01 00:15:20, which the SQL host stages as a UTC instant.
  trips.append([1_743_466_520_000_000n, 16]);
  trips.append([1_743_466_520_000_000n, 16.5]);
  const staged = trips.finish().chunks;
  const s = await setup("duckdb", {
    spool: {
      ...spool,
      loadTable: ({ dialect }) =>
        Effect.sync(() => Table.sqlRelation(staged, 1 << 20, dialect)),
    },
  });

  try {
    await s.add("trips", 'trips = mori.load("sha256-trips.arrow")');
    await s.add(
      "described",
      `described = mo.sql(f"""SELECT hour(started_at) || ' ' || typeof(started_at) || ' ' || typeof(minutes) AS line FROM trips LIMIT 1""")`,
    );

    expect(await s.run("trips", "described")).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const state = await snapshot(s.notebook);
    const output = state.outputs.find(
      (item) =>
        state.executions.find((e) => e.id === item.execution_id)?.cell_id ===
        "described",
    );

    expect(output?.media?.data).toContain("0 TIMESTAMP DOUBLE");
  } finally {
    await s.close();
  }
}, 60_000);
