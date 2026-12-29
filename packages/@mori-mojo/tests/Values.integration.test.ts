import * as NodeFs from "node:fs/promises";
import * as Transfer from "@mori/core/Transfer";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { read, table } from "@mori/core/testing/ValueContract";
import { describe, expect, it, onTestFinished } from "@effect/vitest";
import { Effect, Result } from "effect";
import { implementation } from "../src/host.ts";
import * as Toolchain from "../src/Toolchain.ts";

async function resolveToolchain(): Promise<Toolchain.Toolchain | null> {
  const resolved = await Effect.runPromise(Effect.result(Toolchain.resolve()));

  if (Result.isSuccess(resolved)) {
    return resolved.success;
  }
  if (process.env.MORI_REQUIRE_MOJO === "1") {
    throw new Error(
      `MORI_REQUIRE_MOJO=1 is set, but Mojo toolchain resolution failed: ${resolved.failure.message}`,
    );
  }

  return null;
}

const toolchain = await resolveToolchain();
const notebookFile = cellFile("#");

function makeSpool(values: Map<string, unknown>): Transfer.Spool {
  return {
    load: ({ handle }) =>
      Effect.suspend(() => {
        if (!values.has(handle)) {
          return Effect.fail(
            new Transfer.TransferError({ message: `Unknown handle ${handle}` }),
          );
        }
        const encoded = Transfer.encode(values.get(handle), 16 * 1024 * 1024);

        return Result.isFailure(encoded)
          ? Effect.fail(new Transfer.TransferError({ message: encoded.failure }))
          : Effect.succeed(encoded.success);
      }),
  };
}

/** Serves one notebook whose imports take their values from `staged`. */
async function notebook(
  staged: Map<string, unknown>,
  cells: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>> = {},
) {
  const s = await open(
    implementation,
    { "a.mojo": notebookFile(cells), ...files },
    { spool: makeSpool(staged) },
  );

  onTestFinished(s.close);
  const nb = await s.notebook("a.mojo");

  await nb.start();

  return {
    s,
    nb,
    /** Runs cells, and answers how `id` ended: what it shows, or why it failed. */
    ends: async (id: string, ...cellIds: ReadonlyArray<string>) => {
      await nb.run(...cellIds);
      const { outcome, output } = result(await nb.state(), id);

      return outcome?.kind === "failed" ? outcome.error.message : output?.data;
    },
    variable: async (name: string) => {
      const { variables } = await nb.state();

      return variables.find((variable) => variable.name === name)!;
    },
  };
}

describe.skipIf(toolchain === null)("Mojo JSON and Arrow interchange", () => {
  it("judges the readers of an import by the value it holds now", async () => {
    const staged = new Map<string, unknown>([["rows", [{ x: 1 }, { x: 2 }]]]);
    const { nb, ends } = await notebook(staged, {
      rows: 'var rows = mori.load("rows")',
      sum: "var total = 0.0\nfor row in rows:\n    total += row.x\ntotal",
    });

    expect(await ends("sum", "rows")).toBe("3.0");
    staged.set("rows", [{ x: 1 }, { x: null }]);
    expect(await ends("sum", "rows")).toContain("Optional[Float64]");
    staged.set("rows", [{ x: 3 }, { x: 4 }]);
    expect(await ends("sum", "rows")).toBe("7.0");

    // A new runtime knows nothing of the type the last one imported.
    staged.set("rows", [{ x: "text" }]);
    await nb.restart();
    expect(await ends("sum", "sum")).toContain("String");
    staged.set("rows", [{ x: 5 }]);
    expect(await ends("sum", "rows")).toBe("5.0");
  });

  it("fills structs without a constructor, also of a workspace module, and follows their fields", async () => {
    const { nb, ends, variable } = await notebook(
      new Map([["points", [{ x: 1, y: 2.5, label: "a" }]]]),
      {
        imports: "from shapes import Point",
        points: 'var points = mori.load[List[Point]]("points")',
        x: "points[0].x",
        own: 'struct _Own(Copyable, Movable):\n    var y: Float64\n    var z: Optional[Int]\n\nvar own = mori.load[List[_Own]]("points")',
        named: "struct Named(Copyable, Movable):\n    var label: String",
        labels: 'var labels = mori.load[List[Named]]("points")',
        label: "labels[0].label",
      },
      { "shapes.mojo": "struct Point(Copyable, Movable):\n    var x: Int\n" },
    );

    expect(await ends("x", "points")).toBe("1");
    expect(await ends("label", "labels")).toBe("a");
    expect((await variable("labels")).preview).toBe("[Named(label=a)]");
    await nb.replace(
      "named",
      "struct Named(Copyable, Movable):\n    var y: Float64\n    var label: String",
    );
    expect(await ends("label", "named", "labels")).toBe("a");
    expect((await variable("labels")).preview).toBe("[Named(y=2.5, label=a)]");
  });

  it("gives back every value of an import as it came", async () => {
    const value = {
      text: '\u0000\u0001\u001f\t\n"\\ é 🔥 \u2028',
      numbers: [1e308, -0.5, 5e-324, 2 ** 53, 1e19],
      nested: [[{ a: null }, { a: [true] }], []],
      empty: {},
    };
    const { s, nb, variable, ends } = await notebook(
      new Map<string, unknown>([
        ["value", value],
        ["counts", { "a b": [2 ** 64 - 2048], "": [0] }],
      ]),
      {
        value: 'var value = mori.load("value")',
        counts: 'var counts = mori.load[Dict[String, List[UInt64]]]("counts")',
        count: 'counts["a b"][0]',
      },
    );

    expect(await ends("count", "value", "counts")).toBe("18446744073709549568");
    const reply = await read(
      s.url,
      s.token,
      nb.id,
      await variable("value"),
      "application/json",
    );

    expect(await reply.json()).toEqual(value);
    expect((await variable("value")).type).toBe("_value_row");
    expect((await variable("value")).preview).not.toContain("mori");
  });

  it("loads table records with nullable and space-named columns into Mojo and exports computed structs as Arrow", async () => {
    const staged = new Map<string, unknown>([
      [
        "sales.arrow",
        [
          { region: "north", units: 120, "unit price": 1.5 },
          { region: "south", units: 80, "unit price": null },
          { region: "east", units: 150, "unit price": 2.5 },
        ],
      ],
    ]);
    const s = await open(
      implementation,
      {
        "sales.mojo": notebookFile({
          sales: 'var sales = mori.load("sales.arrow")',
          shares: `@fieldwise_init
struct Share(Copyable, Movable):
    var region: String
    var share: Float64
    var priced: Bool

var total = 0.0
for row in sales:
    total += row.units
var shares = List[Share]()
for row in sales:
    shares.append(Share(row.region.copy(), row.units / total, Bool(row.unit_price)))
shares`,
        }),
      },
      { spool: makeSpool(staged) },
    );

    try {
      const nb = await s.notebook("sales.mojo");

      await nb.start();
      expect((await nb.run("sales")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const state = await nb.state();
      const sharesVar = state.variables.find((v) => v.name === "shares")!;
      const reply = await read(s.url, s.token, nb.id, sharesVar);

      expect(reply.status).toBe(200);
      expect(reply.headers.get("content-type")).toContain(
        "application/vnd.apache.arrow.stream",
      );
      const arrow = await table(reply);

      expect(arrow.numRows).toBe(3);
      expect([...(arrow.getChild("region")?.toArray() ?? [])]).toEqual([
        "north",
        "south",
        "east",
      ]);
      expect([...(arrow.getChild("priced")?.toArray() ?? [])]).toEqual([
        true,
        false,
        true,
      ]);
      const shareNums = [...(arrow.getChild("share")?.toArray() ?? [])];

      expect(Number(shareNums[0])).toBeCloseTo(120 / 350, 6);
      expect(Number(shareNums[2])).toBeCloseTo(150 / 350, 6);
    } finally {
      await s.close();
    }
  });

  it("transfers large floats and nested JSON structures cleanly through mori.load", async () => {
    const staged = new Map<string, unknown>([
      [
        "payload.json",
        {
          large: 2 ** 60,
          larger: 1e19,
          largest: 1e21,
          mixed: [2 ** 60, 0.5],
          host: "db.local",
          ports: [5432, 5433],
          tls: true,
        },
      ],
    ]);
    const s = await open(
      implementation,
      {
        "numbers.mojo": notebookFile({
          payload: 'var payload = mori.load("payload.json")',
          check:
            'var held = payload.large == Float64(1 << 60) and payload.larger == 1e19 and payload.largest == 1e21 and payload.mixed[0] == Float64(1 << 60) and payload.mixed[1] == 0.5 and payload.host == "db.local" and len(payload.ports) == 2 and payload.tls',
        }),
      },
      { spool: makeSpool(staged) },
    );

    try {
      const nb = await s.notebook("numbers.mojo");

      await nb.start();
      await nb.run("check");
      expect(result(await nb.state(), "check").variables[0]?.preview).toBe("True");
    } finally {
      await s.close();
    }
  });

  it("refuses unsafe 64-bit integers in JSON reads while preserving them in Arrow table columns", async () => {
    const s = await open(implementation, {
      "bigint.mojo": notebookFile({
        big_int: "var big: Int64 = Int64(1) << 60",
        big_table:
          "@fieldwise_init\nstruct BigRow(Copyable, Movable):\n    var id: Int64\n    var label: String\nvar big_rows = [BigRow(Int64(1) << 60, String('hi')), BigRow(Int64(42), String('lo'))]",
      }),
    });

    try {
      const nb = await s.notebook("bigint.mojo");

      await nb.start();
      await nb.run("big_int", "big_table");
      const state = await nb.state();
      const bigVar = state.variables.find((v) => v.name === "big")!;

      expect(
        (await read(s.url, s.token, nb.id, bigVar, "application/json")).status,
      ).toBe(406);

      const rowsVar = state.variables.find((v) => v.name === "big_rows")!;
      const rowsArrow = await read(s.url, s.token, nb.id, rowsVar);

      expect(rowsArrow.status).toBe(200);
      expect([...((await table(rowsArrow)).getChild("id")?.toArray() ?? [])]).toEqual([
        1n << 60n,
        42n,
      ]);
    } finally {
      await s.close();
    }
  });

  it("loads into explicit mori.load[List[Trade]] user structs including empty Lists", async () => {
    const staged = new Map<string, unknown>([
      [
        "trades.json",
        [
          { symbol: "AAPL", qty: 10, price: 185.5 },
          { symbol: "MSFT", qty: 5, price: null },
        ],
      ],
      ["empty.json", []],
    ]);
    const s = await open(
      implementation,
      {
        "typed.mojo": notebookFile({
          model: `@fieldwise_init
struct Trade(Copyable, Movable):
    var symbol: String
    var qty: Int
    var price: Optional[Float64]`,
          trades: 'var trades = mori.load[List[Trade]]("trades.json")',
          empty: 'var empty = mori.load[List[Trade]]("empty.json")',
          summary:
            "var total_qty = 0\nfor t in trades:\n    total_qty += t.qty\nvar out = total_qty + len(empty)\nout",
        }),
      },
      { spool: makeSpool(staged) },
    );

    try {
      const nb = await s.notebook("typed.mojo");

      await nb.start();
      expect((await nb.run("summary")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const state = await nb.state();

      expect(result(state, "summary").output?.data).toBe("15");
      expect(state.variables.find((v) => v.name === "trades")?.type).toBe(
        "List[Trade]",
      );
    } finally {
      await s.close();
    }
  });

  it("reloads updated data on the same schema without recompiling and handles schema changes under a new handle", async () => {
    const staged = new Map<string, unknown>([
      ["rows-v1.json", [{ x: 10 }, { x: 20 }]],
      [
        "rows-v2.json",
        [
          { x: 3, w: 2 },
          { x: 4, w: 5 },
        ],
      ],
    ]);
    const s = await open(
      implementation,
      {
        "reload.mojo": notebookFile({
          rows: 'var rows = mori.load("rows-v1.json")',
          sum: "var total = 0.0\nfor r in rows:\n    total += r.x\ntotal",
        }),
      },
      { spool: makeSpool(staged) },
    );

    try {
      const nb = await s.notebook("reload.mojo");

      await nb.start();
      await nb.run("rows");
      expect(result(await nb.state(), "sum").output?.data).toBe("30.0");

      // Same schema and handle, updated rows -> skips recompiling.
      staged.set("rows-v1.json", [{ x: 100 }, { x: 250 }]);
      await nb.run("rows");
      expect(result(await nb.state(), "sum").output?.data).toBe("350.0");

      // New handle with an added `w` column -> invalidates stale schema and recompiles downstream.
      await nb.replace("rows", 'var rows = mori.load("rows-v2.json")');
      await nb.replace(
        "sum",
        "var total = 0.0\nfor r in rows:\n    total += r.x * r.w\ntotal",
      );
      await nb.run("rows");
      expect(result(await nb.state(), "sum").output?.data).toBe("26.0");
    } finally {
      await s.close();
    }
  });

  it("runs the cells that do not need an import that fails", async () => {
    const { nb, ends } = await notebook(
      new Map<string, unknown>([
        ["good", [{ a: 1 }]],
        ["mixed", [1, "two"]],
      ]),
      {
        good: 'var good = mori.load("good")',
        mixed: 'var mixed = mori.load("mixed")',
        reader: "len(good)",
        ok: "7",
      },
    );

    expect(await ends("mixed", "good", "mixed", "ok")).toContain(
      "mixes values of different kinds",
    );
    const state = await nb.state();

    expect(result(state, "reader").output?.data).toBe("1");
    expect(result(state, "ok").output?.data).toBe("7");
  });

  it("says which value does not fit the type that an import names", async () => {
    const { nb } = await notebook(
      new Map<string, unknown>([
        ["trades", [{ qty: 1 }, { qty: 1.5 }]],
        ["missing", [{ other: 1 }]],
        ["large", 256],
      ]),
      {
        trade: "struct Trade(Copyable, Movable):\n    var qty: Int",
        trades: 'var trades = mori.load[List[Trade]]("trades")',
        missing: 'var missing = mori.load[List[Trade]]("missing")',
        large: 'var large = mori.load[UInt8]("large")',
        pair: 'var pair = mori.load[Array[Int, 2]]("large")',
      },
    );

    await nb.run("trades", "missing", "large", "pair");
    const state = await nb.state();
    const errors = ["trades", "missing", "large", "pair"].map((id) => {
      const { outcome } = result(state, id);

      return outcome?.kind === "failed" ? outcome.error : null;
    });

    expect(errors.map((error) => error?.message)).toEqual([
      "trades[1].qty is 1.5, which Int cannot hold",
      "missing[0].qty is missing",
      "large is 256, which UInt8 cannot hold",
      expect.stringContaining("Use numbers, Bool, String, Optional[T], List[T]"),
    ]);
    // The error is where the import is written, not in the code it stands for.
    expect(errors.map((error) => error?.range)).toEqual(
      [6, 7, 5, 4].map((length) => ({
        start: { line: 0, character: 4 },
        end: { line: 0, character: 4 + length },
      })),
    );
  });

  it("runs examples/tables.mojo and serves its shares table as Arrow", async () => {
    const tablesCode = await NodeFs.readFile(
      new URL("../examples/tables.mojo", import.meta.url),
      "utf8",
    );
    const s = await open(implementation, { "tables.mojo": tablesCode });

    try {
      const nb = await s.notebook("tables.mojo");

      await nb.start();
      expect((await nb.run("sales")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const state = await nb.state();
      const sharesVar = state.variables.find((v) => v.name === "shares")!;
      const reply = await read(s.url, s.token, nb.id, sharesVar);

      expect(reply.status).toBe(200);
      expect((await table(reply)).numRows).toBe(3);
    } finally {
      await s.close();
    }
  });
});
