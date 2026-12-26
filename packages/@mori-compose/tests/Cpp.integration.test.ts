import * as Session from "@mori/clients/Session";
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
  const session = new Session.NotebookSession(
    Session.connect({ url: source.client.url, token: "compose" }).notebook(notebook.id),
  );

  await session.ready;
  const runtime = await notebook.start();

  return {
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
for (int i = 0; i < 250'000; i++) rows.push_back({i, i * 0.5, "row " + to_string(i)});`,
    reads: "%%js\nconst count = rows.length;",
    look: "%%cpp\n0",
  });

  try {
    const running = notebook.run("big");

    await session.waitFor((state) => variable(state, "rows") !== undefined);
    // The rows take a few hundred milliseconds to write down for JavaScript.
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    await session.client.interrupt();
    expect((await running).state).toMatchObject({ outcome: { kind: "cancelled" } });
    // Any other cell would have the worker save the rows, so this one comes only now.
    await notebook.replace("look", "%%cpp\nint left = 5 + (int)rows.size();");
    await notebook.run("look");
    await session.waitFor((state) => variable(state, "left") !== undefined);
    expect(variable(session.state, "left")?.preview).toBe("250005");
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
