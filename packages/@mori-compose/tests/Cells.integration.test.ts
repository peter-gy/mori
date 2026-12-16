/**
 * What a composite document does with the cells of each engine that can do it: describe
 * a cell with the engine's own parser, and forward the engine's live values.
 */
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, open } from "./host.ts";

const engines = [Engines.sql, Engines.js, Engines.lua, Engines.r, Engines.malloy];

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
    engine: "R",
    gravity: "%%r\ngravity <- mori$live(9.8, min = 0, max = 20, step = 0.1)",
    fall: "%%r\nfall <- gravity * 2",
  },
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
