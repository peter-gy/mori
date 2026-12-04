import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

const engines = [Engines.sql(), Engines.js(), Engines.lua()];

const connect = (url: string | URL, notebook: string) =>
  new Session.NotebookSession(
    Session.connect({ url, token: "compose" }).notebook(notebook),
  );

const preview = (state: Session.NotebookState, name: string) =>
  [...state.variables.values()].find((variable) => variable.name === name)?.preview;

it("draws a SQL table in Lua and hands Lua's records to JavaScript and SQL", async () => {
  const source = await open(
    {
      "sales.mori": document({
        sales:
          "%%sql\nSELECT * FROM (VALUES ('north', 120), ('south', 80), ('east', 150)) AS t(region, units)",
        chart: [
          "%%lua",
          "local total = 0",
          "for _, row in ipairs(sales) do total = total + row.units end",
          "local c = draw.canvas(200, 60, { title = 'Units by region' })",
          "for i, row in ipairs(sales) do",
          "  c:rect(10, i * 15, row.units, 10, { fill = draw.palette[i] })",
          "end",
          "c",
        ].join("\n"),
        shares: [
          "%%lua",
          "local shares = {}",
          "for _, row in ipairs(sales) do",
          "  shares[#shares + 1] = { region = row.region, share = row.units / 350 }",
          "end",
        ].join("\n"),
        top: "%%js\nconst top = shares.reduce((a, b) => (a.share > b.share ? a : b)).region;",
        ranked: "%%sql\nSELECT region FROM shares ORDER BY share DESC",
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("sales.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    const run = await notebook.run("sales");

    expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
    await until(
      () =>
        latest(stream.state, "top").outcome !== undefined &&
        latest(stream.state, "ranked").outcome !== undefined,
    );
    expect(latest(stream.state, "chart").output).toMatchObject({
      mimetype: "image/svg+xml",
    });
    expect(latest(stream.state, "chart").output?.data).toContain(
      "<title>Units by region</title>",
    );
    expect(latest(stream.state, "chart").output?.data).toContain('width="150"');
    expect(latest(stream.state, "top").variables[0]?.preview).toBe("'east'");
    expect(latest(stream.state, "ranked").outcome).toMatchObject({ kind: "succeeded" });
    expect(latest(stream.state, "shares").variables[0]).toMatchObject({
      name: "shares",
      type: "table",
    });
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("hands JavaScript scalars and records to Lua and back", async () => {
  const source = await open(
    {
      "trip.mori": document({
        points: "%%js\nconst points = [{ x: 1, y: 2 }, { x: 3, y: 5 }];",
        scale: "%%js\nconst scale = 10;",
        moved: [
          "%%lua",
          "local moved = {}",
          "for i, p in ipairs(points) do moved[i] = { x = p.x * scale, y = p.y * scale } end",
        ].join("\n"),
        sum: "%%js\nconst sum = moved.reduce((total, p) => total + p.x + p.y, 0);",
        label: '%%lua\nlocal label = string.format("%d points", #points)',
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("trip.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    await notebook.run("points", "scale");
    await until(
      () =>
        latest(stream.state, "sum").outcome !== undefined &&
        latest(stream.state, "label").outcome !== undefined,
    );
    expect(latest(stream.state, "sum").variables[0]?.preview).toBe("110");
    expect(latest(stream.state, "label").variables[0]?.preview).toBe('"2 points"');
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("keeps Lua's standard library when another engine defines the same name", async () => {
  const source = await open(
    {
      "names.mori": document({
        math: '%%js\nconst math = "a JavaScript value";',
        rounded: "%%lua\nlocal rounded = math.floor(2.5)",
        label: "%%js\nconst label = `${math}, ${rounded}`;",
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("names.mori");
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    await notebook.run("math", "rounded", "label");
    await until(() => latest(stream.state, "label").outcome !== undefined);
    expect(latest(stream.state, "rounded").variables[0]?.preview).toBe("2");
    expect(latest(stream.state, "label").variables[0]?.preview).toBe(
      "'a JavaScript value, 2'",
    );
  } finally {
    stream.close();
    await source.close();
  }
}, 60_000);

it("forwards a Lua live value and reruns its readers across engines on commit", async () => {
  const source = await open(
    {
      "scene.mori": document({
        gravity:
          "%%lua\nlocal gravity = mori.live(9.8, { min = 0, max = 20, step = 0.1 })",
        fall: "%%lua\nlocal fall = gravity * 2",
        report: "%%js\nconst report = `falls at ${fall}`;",
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("scene.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    const runtime = await notebook.start();

    await session.waitFor((state) => state.bindings.has("gravity"));
    expect(session.state.bindings.get("gravity")).toMatchObject({
      runtime_id: runtime.id,
      revision: 0,
      value: 9.8,
      control: { kind: "number", min: 0, max: 20, step: 0.1 },
    });

    await notebook.run("gravity");
    await session.waitFor((state) => preview(state, "report") === "'falls at 19.6'");
    expect(
      await session.client.commitBinding("gravity", {
        runtime_id: runtime.id,
        revision: 0,
        value: 12.5,
      }),
    ).toMatchObject({ ok: true, data: { revision: 1, value: 12.5 } });
    await session.waitFor((state) => preview(state, "report") === "'falls at 25'");
    expect(
      await session.client.commitBinding("gravity", {
        runtime_id: runtime.id,
        revision: 0,
        value: 3,
      }),
    ).toMatchObject({ ok: false, problem: { status: 412, binding: { revision: 1 } } });
  } finally {
    session.close();
    await source.close();
  }
}, 60_000);

it("describes a Lua cell with the Lua parser below its marker", async () => {
  const source = await open(
    { "inputs.mori": document({ speed: "%%lua\nlocal speed = 3" }) },
    { engines },
  );
  const notebook = await source.notebook("inputs.mori");
  const session = connect(source.client.url, notebook.id);

  try {
    await session.ready;
    await session.waitFor((state) => state.syntax !== null);
    expect(session.state.syntax?.cells.speed).toMatchObject({
      language: "lua",
      parameters: [
        {
          name: "speed",
          range: { start: { line: 1, character: 14 }, end: { line: 1, character: 15 } },
          literal: { kind: "number", value: 3, integer: true },
        },
      ],
    });
  } finally {
    session.close();
    await source.close();
  }
});
