import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, open } from "./host.ts";

const engines = [Engines.sql, Engines.js, Engines.cpp, Engines.lua];

const start = async (cells: Readonly<Record<string, string>>) => {
  const source = await open({ "notebook.mori": document(cells) }, { engines });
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
