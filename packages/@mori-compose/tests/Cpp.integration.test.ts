import * as Served from "@mori/core/testing/Served";
import * as Session from "@mori/clients/Session";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, open } from "./host.ts";

const engines = [Engines.sql, Engines.js, Engines.cpp, Engines.lua];

const checkout = process.env["MARIMO_CHECKOUT"];

const start = async (
  cells: Readonly<Record<string, string>>,
  options: Parameters<typeof open>[1] = { engines },
) => {
  const source = await open({ "notebook.mori": document(cells) }, options);
  const notebook = await source.notebook("notebook.mori");
  const client = Session.connect({
    url: source.client.url,
    token: "compose",
  }).notebook(notebook.id);
  const session = new Session.NotebookSession(client);

  await session.ready;
  const runtime = await notebook.start();

  return {
    client,
    notebook,
    session,
    runtime,
    close: async () => {
      session.close();
      await source.close();
    },
  };
};

const variable = (state: Session.NotebookState, name: string) =>
  [...state.variables.values()].find((item) => item.name === name);

it("takes a SQL table as structs and hands structs to SQL, JavaScript and Lua", async () => {
  const { notebook, session, close } = await start({
    sales:
      "%%sql\nSELECT * FROM (VALUES ('north', 120, 1.5::DOUBLE), ('south', 80, NULL), ('east', 150, 2.5)) AS t(region, units, \"unit price\")",
    shares: `%%cpp
struct Share { string region; double share; bool priced; };
double total = 0;
for (auto& row : sales) total += row.units;
vector<Share> shares;
for (auto& row : sales) shares.push_back({row.region, row.units / total, row.unit_price.has_value()});`,
    ranked: "%%sql\nSELECT region FROM shares WHERE priced ORDER BY share DESC",
    top: "%%js\nconst top = shares.reduce((a, b) => (a.share > b.share ? a : b)).region;",
    count: "%%lua\nlocal count = #shares",
    back: '%%cpp\nauto text = top + " of " + to_string((int)count);',
  });

  try {
    await notebook.run("sales");
    await session.waitFor((state) => variable(state, "text")?.preview === "east of 3");
    expect(variable(session.state, "sales")?.type).not.toBe("");
    expect(variable(session.state, "shares")).toMatchObject({ type: "vector<Share>" });
    await session.waitFor((state) => variable(state, "ranked") !== undefined);
  } finally {
    await close();
  }
});

it("takes a large number as the number it is", async () => {
  const { notebook, session, close } = await start({
    sizes: `%%js
const large = 2 ** 60;
const larger = 1e19;
const largest = 1e21;
const mixed = [2 ** 60, 0.5];`,
    held: `%%cpp
bool held = large == 0x1p60 && larger == 1e19 && largest == 1e21 && mixed[0] == 0x1p60 && mixed[1] == 0.5;`,
  });

  try {
    await notebook.run("held");
    await session.waitFor((state) => variable(state, "held") !== undefined);
    expect(variable(session.state, "held")?.preview).toBe("true");
  } finally {
    await close();
  }
});

it.skipIf(checkout === undefined)(
  "takes rows from Python and hands structs back",
  async () => {
    const { notebook, session, close } = await start(
      {
        orders:
          "%%python\norders = [{'item': 'tea', 'price': 2.5}, {'item': 'cake', 'price': 4.0}]",
        taxed: `%%cpp
struct Taxed { string item; double gross; };
vector<Taxed> taxed;
for (auto& order : orders) taxed.push_back({order.item, order.price * 1.2});`,
        total:
          "%%python\ntotal = f\"{sum(row['gross'] for row in taxed):.2f} for {taxed[1]['item']}\"",
      },
      {
        engines: [Engines.python, Engines.cpp],
        python: { checkout: checkout ?? "" },
      },
    );

    try {
      await notebook.run("orders");
      await session.waitFor(
        (state) =>
          variable(state, "total")?.preview?.includes("7.80 for cake") ?? false,
      );
    } finally {
      await close();
    }
  },
  120_000,
);

it("runs a cell that declares a slider and computes with it when it moves", async () => {
  const { notebook, session, runtime, close } = await start({
    savings: `%%cpp
auto monthly = slider("Each month", 0, 2000);
double pot = 0;
for (int m = 1; m <= 360; m++) pot = pot * 1.005 + monthly;`,
    report: "%%js\nconst report = `${Math.round(pot)}`;",
  });

  try {
    await notebook.run("savings");
    await session.waitFor(
      (state) => variable(state, "report")?.preview === "'1004515'",
    );
    expect(session.state.bindings.get("monthly")).toMatchObject({
      label: "Each month",
      value: 1000,
    });
    expect(
      await session.client.commitBinding("monthly", {
        runtime_id: runtime.id,
        revision: 0,
        value: 500,
      }),
    ).toMatchObject({ ok: true });
    await session.waitFor((state) => variable(state, "report")?.preview === "'502258'");
  } finally {
    await close();
  }
});

it("keeps a cell's values when the hand-over after it is interrupted", async () => {
  const { notebook, session, close } = await start({
    big: `%%cpp
struct Row { int id; double value; string text; };
vector<Row> rows;
for (int i = 0; i < 1'000'000; i++) rows.push_back({i, i * 0.5, "row " + to_string(i)});`,
    reads: "%%js\nconst count = rows.length;",
    look: "%%cpp\n0",
  });

  try {
    const running = notebook.run("big");

    await session.waitFor((state) => variable(state, "rows") !== undefined);
    // The rows take longer to write down for JavaScript than the worker gets once nobody
    // waits for them, so the next cell comes while another worker takes over.
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    await session.client.interrupt();
    expect((await running).state).toMatchObject({ outcome: { kind: "cancelled" } });
    // Any other cell would have the worker save the rows, so this one comes only now.
    await notebook.replace("look", "%%cpp\nint left = 5 + (int)rows.size();");
    await notebook.run("look");
    await session.waitFor((state) => variable(state, "left") !== undefined);
    expect(variable(session.state, "left")?.preview).toBe("1000005");
  } finally {
    await close();
  }
});

it("reads a table of another engine on every run", async () => {
  const { notebook, session, close } = await start({
    rows: "%%sql\nSELECT i AS id, i * 1.5::DOUBLE AS x FROM range(1, 5) AS t(i)",
    sum: "%%cpp\ndouble sum = 0;\nfor (auto& row : rows) sum += row.x;",
    more: "%%cpp\ndouble more = sum + 1;",
  });
  const shows = (sum: string, more: string) =>
    session.waitFor(
      (state) =>
        variable(state, "sum")?.preview === sum &&
        variable(state, "more")?.preview === more,
    );

  try {
    await notebook.run("rows", "sum", "more");
    await shows("15", "16");
    for (const again of [["rows", "sum", "more"], ["sum"], ["rows"], ["more"]]) {
      expect((await notebook.run(...again)).state, again.join()).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      await shows("15", "16");
    }
    await Promise.all([notebook.run("rows"), notebook.run("sum", "more")]);
    await shows("15", "16");
    // A cell that reads the one with the table runs without the table.
    await notebook.replace(
      "sum",
      "%%cpp\ndouble sum = 1;\nfor (auto& row : rows) sum += row.x;",
    );
    await notebook.run("sum");
    await shows("16", "17");
    await notebook.replace("more", "%%cpp\ndouble more = sum + 2;");
    expect((await notebook.run("more")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    await shows("16", "18");
  } finally {
    await close();
  }
});

it("says why a pointer cannot leave C++", async () => {
  const { notebook, session, close } = await start({
    made: "%%cpp\nint x = 1;\nint* where = &x;",
    reads: "%%js\nconst seen = where;",
  });

  try {
    await notebook.run("made");
    await session.waitFor((state) =>
      [...state.executions.values()].some(
        ({ state: ended }) =>
          ended.status === "completed" &&
          ended.outcome.kind === "failed" &&
          /A pointer has a meaning only in C\+\+/.test(ended.outcome.error.message),
      ),
    );
  } finally {
    await close();
  }
});

it("runs a macro again once the cell it needs is mended", async () => {
  const source = await open(
    {
      "notebook.mori": document({
        rate: "%%cpp\nint rate = 2;",
        twice: "%%cpp\nint twice = rate * 2;",
        plus: "%%cpp\n#define plus(x) ((x) + twice)",
      }),
    },
    { engines },
  );

  try {
    const { id } = await source.notebook("notebook.mori");
    const notebook = await Served.attach(source.client, source.host, id);
    const outcomes = async () => {
      const state = await notebook.state();

      return ["twice", "plus"].map((cell) => Served.result(state, cell).outcome?.kind);
    };

    await notebook.start();
    await notebook.run("rate", "plus");
    expect(await outcomes()).toEqual(["succeeded", "succeeded"]);
    await notebook.replace("rate", "%%cpp\nint rate = ;");
    await notebook.run("rate", "plus");
    expect(await outcomes()).toEqual(["skipped", "skipped"]);
    await notebook.replace("rate", "%%cpp\nint rate = 3;");
    await notebook.run("rate");
    expect(await outcomes()).toEqual(["succeeded", "succeeded"]);
  } finally {
    await source.close();
  }
});

it("finds the C++ input for a C++ result, and leaves out what another engine passes on", async () => {
  const { client, notebook, session, close } = await start({
    monthly: '%%cpp\nauto monthly = slider("Each month", 0, 100, 20);',
    base: "%%js\nconst base = 5;",
    pot: '%%cpp\nstat("Pot", 12 * monthly + base);',
    doubled: "%%js\nconst doubled = monthly * 2;",
    far: '%%cpp\nstat("Far", doubled + 1);',
  });
  const inputs = (cell: string) => {
    const { state } = session;
    const execution = [...state.executions.values()].findLast(
      (item) => item.cell_id === cell,
    );
    const output = [...state.outputs.values()].find(
      (item) => item.execution_id === execution?.id,
    );

    return output && Session.shown(output).results?.inputs;
  };
  const solve = async (cell: string, target: number) =>
    Effect.runPromise(
      client.solve({
        cell_id: cell,
        etag: session.state.cells.get(cell)?.etag ?? "",
        target,
      }),
    );

  try {
    await notebook.run("monthly", "base");
    await session.waitFor(
      () => inputs("pot") !== undefined && inputs("far") !== undefined,
    );
    expect(inputs("pot")).toEqual(["monthly"]);
    expect(inputs("far")).toEqual([]);
    expect(await solve("pot", 605)).toMatchObject({ kind: "found", value: 50 });
    expect(await solve("far", 60)).toMatchObject({
      kind: "refused",
      reason: "no-input",
    });
    expect(await solve("base", 60)).toMatchObject({
      kind: "refused",
      reason: "no-input",
    });
  } finally {
    await close();
  }
});
