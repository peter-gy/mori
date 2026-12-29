/**
 * What a composite document does with the cells of each engine that can do it: describe
 * a cell with the engine's own parser, and forward the engine's live values.
 */
import * as NodeTimers from "node:timers/promises";
import * as Freshness from "@mori/clients/Freshness";
import * as Session from "@mori/clients/Session";
import * as Served from "@mori/core/testing/Served";
import * as Mojo from "@mori/mojo/host";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { data, document, open } from "./host.ts";

const mojo = Served.installed(Mojo.implementation);
const engines = [
  Engines.sql,
  Engines.js,
  Engines.cpp,
  ...(mojo ? [Engines.mojo] : []),
  Engines.lua,
  Engines.r,
  Engines.malloy,
];

const connect = (url: string | URL, notebook: string) =>
  new Session.NotebookSession(
    Session.connect({ url, token: "compose" }).notebook(notebook),
  );

const preview = (state: Session.NotebookState, name: string) =>
  [...state.variables.values()].find((variable) => variable.name === name)?.preview;

it.each([
  {
    engine: "Lua",
    cell: "%%lua\nlocal speed = 3",
    language: "lua",
    parameter: {
      name: "speed",
      range: { start: { line: 1, character: 14 }, end: { line: 1, character: 15 } },
      literal: { kind: "number", value: 3, integer: true },
    },
  },
  {
    engine: "R",
    cell: "%%r\nrate <- 3",
    language: "r",
    parameter: {
      name: "rate",
      range: { start: { line: 1, character: 8 }, end: { line: 1, character: 9 } },
      literal: { kind: "number", value: 3, integer: true },
    },
  },
  ...(mojo
    ? [
        {
          engine: "Mojo",
          cell: "%%mojo\nvar rate = 3",
          language: "mojo",
          parameter: {
            name: "rate",
            range: {
              start: { line: 1, character: 11 },
              end: { line: 1, character: 12 },
            },
            literal: { kind: "number", value: 3, integer: true },
          },
        },
      ]
    : []),
  {
    engine: "Malloy",
    cell: "%%malloy\n##! experimental.givens\ngiven: floor_units :: number is 50",
    language: "malloy",
    parameter: {
      name: "floor_units",
      range: { start: { line: 2, character: 32 }, end: { line: 2, character: 34 } },
      literal: { kind: "number", value: 50, integer: true },
    },
  },
])(
  "describes a $engine cell with its engine's parser below the marker",
  async ({ cell, language, parameter }) => {
    const source = await open({ "inputs.mori": document({ cell }) }, { engines });
    const notebook = await source.notebook("inputs.mori");
    const session = connect(source.client.url, notebook.id);

    try {
      await session.ready;
      await session.waitFor((state) => state.syntax !== null);
      expect(session.state.syntax?.cells.cell).toMatchObject({
        language,
        parameters: [parameter],
      });
    } finally {
      session.close();
      await source.close();
    }
  },
  60_000,
);

it.each([
  {
    engine: "Lua",
    gravity: "%%lua\nlocal gravity = mori.live(9.8, { min = 0, max = 20, step = 0.1 })",
    fall: "%%lua\nlocal fall = gravity * 2",
  },
  {
    engine: "C++",
    gravity: '%%cpp\nauto gravity = slider("Gravity", 0, 20, 9.8, 0.1);',
    fall: "%%cpp\nauto fall = gravity * 2;",
  },
  {
    engine: "R",
    gravity: "%%r\ngravity <- mori$live(9.8, min = 0, max = 20, step = 0.1)",
    fall: "%%r\nfall <- gravity * 2",
  },
  ...(mojo
    ? [
        {
          engine: "Mojo",
          gravity: "%%mojo\nvar gravity = mori.live(9.8, min=0.0, max=20.0, step=0.1)",
          fall: "%%mojo\nvar fall = gravity * 2",
        },
      ]
    : []),
])(
  "forwards a $engine live value and reruns its readers across engines on commit",
  async ({ gravity, fall }) => {
    const source = await open(
      {
        "scene.mori": document({
          gravity,
          fall,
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
      ).toMatchObject({
        ok: false,
        problem: { status: 412, binding: { revision: 1 } },
      });
    } finally {
      session.close();
      await source.close();
    }
  },
  60_000,
);

const lives = [
  {
    engine: "JavaScript",
    live: "%%js\nconst gravity = mori.live(9.8, { min: 0, max: 20, step: 0.1 });",
    plain: "%%js\nconst gravity = 5;",
    fall: "%%js\nconst fall = gravity * 2;",
  },
  {
    engine: "Lua",
    live: "%%lua\nlocal gravity = mori.live(9.8, { min = 0, max = 20, step = 0.1 })",
    plain: "%%lua\nlocal gravity = 5",
    fall: "%%lua\nlocal fall = gravity * 2",
  },
  {
    engine: "C++",
    live: '%%cpp\nauto gravity = slider("Gravity", 0, 20, 9.8, 0.1);',
    plain: "%%cpp\nauto gravity = 5.0;",
    fall: "%%cpp\nauto fall = gravity * 2;",
  },
];

/** Starts a document whose `gravity` is live, with a session that follows it. */
const adjustable = async ({ live, fall }: (typeof lives)[number]) => {
  const source = await open(
    { "scene.mori": document({ gravity: live, fall }) },
    { engines },
  );
  const notebook = await source.notebook("scene.mori");
  const session = connect(source.client.url, notebook.id);

  await session.ready;
  const runtime = await notebook.start();
  await session.waitFor((state) => state.bindings.has("gravity"));

  return {
    notebook,
    session,
    /** Commits a value to `gravity`, by default as the runtime first declared it. */
    commit: (value: number, runtimeId: string = runtime.id, revision = 0) =>
      session.client.commitBinding("gravity", {
        runtime_id: runtimeId,
        revision,
        value,
      }),
    close: async () => {
      session.close();
      await source.close();
    },
  };
};

it.each(lives)(
  "keeps a value committed at any moment of a $engine live cell's rerun",
  async (cells) => {
    const { notebook, session, commit, close } = await adjustable({
      ...cells,
      fall: '%%sql\nfall = mo.sql(f"""SELECT {gravity} * 2 AS total""")',
    });

    try {
      await notebook.run("gravity");
      const runtime = session.state.runtime?.id;
      const etag = session.state.cells.get("gravity")?.etag ?? "";

      for (let turns = 0; turns < 16; turns++) {
        const value = turns + 1;
        const rerun = data(
          await notebook.client.run({ cells: [{ id: "gravity", etag }] }),
        );

        await NodeTimers.setTimeout(turns);
        expect(await commit(value, runtime, turns)).toMatchObject({ ok: true });
        await notebook.finish(rerun.id);
        await session.waitFor(
          (state) =>
            Number(preview(state, "gravity")) === value &&
            [...state.runs.values()].every((run) => run.state.status === "completed") &&
            Freshness.compute(state).get("fall")?.status === "current",
          5000,
        );
        const held = [...session.state.variables.values()].find(
          ({ name }) => name === "gravity",
        );
        const read = await Effect.runPromise(
          session.client.readValue("gravity", held!.revision),
        );

        expect([read.status, await read.json()]).toEqual([200, value]);
      }
    } finally {
      await close();
    }
  },
  60_000,
);

it("runs the readers of other engines though a commit lands during their run", async () => {
  const source = await open(
    {
      "scene.mori": document({
        gravity: "%%js\nconst gravity = mori.live(9, { min: 0, max: 20, step: 1 });",
        // Long enough for a commit to land between the export of `gravity` and `fall`.
        slow: "%%lua\nlocal slow = gravity\nfor i = 1, 3e7 do slow = slow + 0 end",
        fall: '%%sql\nfall = mo.sql(f"""SELECT {gravity} * 2 AS total, {slow} AS slow""")',
      }),
    },
    { engines },
  );
  const notebook = await source.notebook("scene.mori");
  const session = connect(source.client.url, notebook.id);
  const outcomes = () =>
    [...session.state.runs.values()].map(({ state }) =>
      state.status === "completed" ? state.outcome.kind : state.status,
    );

  try {
    await session.ready;
    const runtime = await notebook.start();
    await session.waitFor((state) => state.bindings.has("gravity"));
    const run = data(await notebook.client.run({ cells: [{ id: "gravity" }] }));
    await session.waitFor((state) =>
      [...state.executions.values()].some(
        (item) => item.cell_id === "slow" && item.state.status === "running",
      ),
    );
    expect(
      await session.client.commitBinding("gravity", {
        runtime_id: runtime.id,
        revision: 0,
        value: 12,
      }),
    ).toMatchObject({ ok: true });

    // The run reads the value it began with, and the commit's own run the new one.
    expect((await notebook.finish(run.id)).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    await session.waitFor(
      (state) =>
        outcomes().every((outcome) => outcome === "succeeded") &&
        Number(preview(state, "gravity")) === 12 &&
        Freshness.compute(state).get("fall")?.status === "current",
      20_000,
    );
  } finally {
    session.close();
    await source.close();
  }
}, 60_000);

it.each(lives)(
  "withdraws a $engine live value when its cell is deleted, without a run",
  async (cells) => {
    const { notebook, session, commit, close } = await adjustable(cells);

    try {
      const etag = session.state.cells.get("gravity")?.etag ?? "";
      const edited = await notebook.client.edit([
        { kind: "delete_cell", id: "gravity", base_etag: etag },
      ]);

      expect(edited.ok).toBe(true);
      await session.waitFor((state) => !state.bindings.has("gravity"));
      expect(await commit(12)).toMatchObject({ ok: false, problem: { status: 404 } });
    } finally {
      await close();
    }
  },
  60_000,
);

it.each(lives)(
  "withdraws a $engine live value that other code binds until the runtime restarts",
  async (cells) => {
    const { notebook, session, commit, close } = await adjustable(cells);

    try {
      await notebook.replace("gravity", cells.plain);
      await notebook.run("gravity");
      await session.waitFor(
        (state) => preview(state, "fall") === "10" && !state.bindings.has("gravity"),
      );
      expect(await commit(12)).toMatchObject({ ok: false, problem: { status: 404 } });

      // Declared again, it binds its source value and is no control of this runtime.
      await notebook.replace("gravity", cells.live);
      await notebook.run("gravity");
      await session.waitFor((state) => preview(state, "fall") === "19.6");
      expect(session.state.bindings.has("gravity")).toBe(false);
      expect(await commit(12)).toMatchObject({ ok: false, problem: { status: 404 } });

      const restarted = await notebook.restart();
      await session.waitFor((state) => state.bindings.has("gravity"));
      expect(await commit(12, restarted.id)).toMatchObject({
        ok: true,
        data: { revision: 1, value: 12 },
      });
    } finally {
      await close();
    }
  },
  60_000,
);

it("withdraws a live value deleted during a run once the run ended", async () => {
  const { notebook, session, commit, close } = await adjustable({
    engine: "JavaScript",
    live: "%%js\nconst gravity = mori.live(9.8, { min: 0, max: 20, step: 0.1 });",
    plain: "",
    fall: "%%js\nawait new Promise((resolve) => setTimeout(resolve, 1000));\nconst fall = gravity * 2;",
  });

  try {
    const running = notebook.run("gravity");
    await session.waitFor((state) =>
      [...state.executions.values()].some(
        (execution) =>
          execution.cell_id === "fall" && execution.state.status === "running",
      ),
    );
    const etag = session.state.cells.get("gravity")?.etag ?? "";
    await notebook.client.edit([
      { kind: "delete_cell", id: "gravity", base_etag: etag },
    ]);

    expect(await running).toMatchObject({
      state: { status: "completed", outcome: { kind: "succeeded" } },
    });
    await session.waitFor((state) => !state.bindings.has("gravity"));
    expect(await commit(12)).toMatchObject({ ok: false, problem: { status: 404 } });
  } finally {
    await close();
  }
}, 60_000);
