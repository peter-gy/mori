import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as CellsContract from "@mori/core/testing/CellsContract";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { read } from "@mori/core/testing/ValueContract";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Cells from "@mori/core/Cells";
import { implementation, spec } from "../src/host.ts";
import { engine } from "../src/index.ts";
import { data, cellFile, open, result, until } from "@mori/core/testing/Served";

const notebookFile = cellFile("--");

CellsContract.suite("Lua", {
  implementation,
  extension: "lua",
  comment: "--",
  chain: {
    rate: "local rate = 2",
    rerate: "local rate = 5",
    doubled: "local doubled = rate * 2",
    tripled: "local tripled = rate * 3",
    label: "string.format('%d and %d', rate, doubled)",
    other: "local other = 7",
  },
  values: {
    price: "local price = 17",
    rows: "local rows = { { x = 7 }, { x = 9 } }",
    fn: "local fn = function() end",
  },
  live: {
    gravity: "local gravity = mori.live(9.8, { min = 0, max = 20, step = 0.1 })",
    fall: "local fall = gravity * 2",
    label: "string.format('Fall: %.1f', fall)",
    fixed: "local gravity = 7",
  },
  console: {
    flood: 'while true do print("tick") end',
    once: 'print("before")\nreturn "after"',
  },
});

describe("reactive runs", () => {
  it("skips the readers of a cell that failed", async () => {
    const s = await open(implementation, {
      "broken.lua": notebookFile({
        base: "local base = nil + 1",
        reader: "local reader = base",
      }),
    });

    try {
      const notebook = await s.notebook("broken.lua");

      await notebook.start();
      await notebook.run("base");
      expect(result(await notebook.state(), "reader").outcome).toMatchObject({
        kind: "skipped",
        reason: "upstream-failed",
      });
    } finally {
      await s.close();
    }
  });
});

describe("interrupts", () => {
  it.each([
    ["a busy loop", "while true do end"],
    [
      "a loop that catches errors",
      "while true do pcall(function() while true do end end) end",
    ],
    ["a loop inside a coroutine", "coroutine.wrap(function() while true do end end)()"],
  ])("stops %s and keeps the namespace", async (_, spin) => {
    const s = await open(implementation, {
      "loop.lua": notebookFile({ kept: "local kept = 41", spin }),
    });

    try {
      const notebook = await s.notebook("loop.lua");

      await notebook.start();
      await notebook.run("kept");
      const submitted = data(await notebook.client.run({ cells: [{ id: "spin" }] }));

      await until(async () =>
        (await notebook.state()).executions.some(
          (item) => item.cell_id === "spin" && item.state.status === "running",
        ),
      );
      data(await notebook.client.interrupt());
      const started = Date.now();

      expect((await notebook.finish(submitted.id)).state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      expect(Date.now() - started).toBeLessThan(900);
      const after = await notebook.execute("kept + 1");
      const state = await notebook.state();

      expect(after.state).toMatchObject({ outcome: { kind: "succeeded" } });
      expect(
        state.outputs.find((item) =>
          state.executions.some(
            (execution) =>
              execution.run_id === after.id && execution.id === item.execution_id,
          ),
        )?.media,
      ).toEqual({ mimetype: "text/plain", data: "42" });
    } finally {
      await s.close();
    }
  });

  it("replaces the runtime when a worker is stuck where the hook cannot reach", async () => {
    const s = await open(implementation, {
      "stuck.lua": notebookFile({
        base: "local base = 2",
        double: "local double = base * 2",
        stuck:
          'print("matching")\nstring.find(string.rep("a", 40), string.rep("a*", 40) .. "b")',
      }),
    });

    try {
      const notebook = await s.notebook("stuck.lua");

      await notebook.start();
      const first = await notebook.runtime();

      expect(first?.marimo_version).toBe("Lua 5.4");
      await notebook.run("base");
      const submitted = data(await notebook.client.run({ cells: [{ id: "stuck" }] }));

      // The console line shows the worker is inside the cell, past its start check.
      await until(async () => result(await notebook.state(), "stuck").console !== "");
      data(await notebook.client.interrupt());
      expect((await notebook.finish(submitted.id)).state).toMatchObject({
        outcome: { kind: "failed", message: expect.stringContaining("did not stop") },
      });
      await until(async () => {
        const runtime = await notebook.runtime();
        return runtime?.id !== first?.id && runtime?.state.status === "ready";
      });
      const replaced = await notebook.runtime();
      expect(result(await notebook.state(), "base").execution?.runtime_id).toBe(
        first?.id,
      );

      expect((await notebook.run("double")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      const state = await notebook.state();
      expect(result(state, "base").execution?.runtime_id).toBe(replaced?.id);
      expect(result(state, "double").variables[0]?.preview).toBe("4");
    } finally {
      await s.close();
    }
  });
});

describe("live values", () => {
  it("fails a live value whose control the runtime cannot declare", async () => {
    const s = await open(implementation, {
      "bad.lua": notebookFile({ speed: "local speed = mori.live(3)" }),
    });

    try {
      const notebook = await s.notebook("bad.lua");

      await notebook.start();
      await notebook.run("speed");
      expect(result(await notebook.state(), "speed").outcome).toMatchObject({
        kind: "failed",
        error: { kind: "invalid-live-value" },
      });
    } finally {
      await s.close();
    }
  });
});

describe("values and scratch code", () => {
  it("explains why a function or an integer beyond doubles has no JSON value", async () => {
    const s = await open(implementation, {
      "values.lua": notebookFile({
        fn: "local fn = function() end",
        big: "local big = math.maxinteger",
      }),
    });

    try {
      const notebook = await s.notebook("values.lua");

      await notebook.start();
      await notebook.run("fn", "big");
      const variables = (await notebook.state()).variables;
      const named = (name: string) => {
        const found = variables.find((item) => item.name === name);

        if (found === undefined) {
          throw new Error("Missing " + name);
        }

        return found;
      };
      const unreadable = await read(s.url, s.token, notebook.id, named("fn"));

      expect(unreadable.status).toBe(406);
      expect(await unreadable.json()).toMatchObject({
        detail: expect.stringContaining("is a function"),
      });
      expect(
        await (await read(s.url, s.token, notebook.id, named("big"))).json(),
      ).toMatchObject({ detail: expect.stringContaining("convert it to a string") });
    } finally {
      await s.close();
    }
  });

  it("runs scratch code against the namespace and advances what it changes", async () => {
    const s = await open(implementation, {
      "scratch.lua": notebookFile({
        list: "local list = { 1, 2 }",
        size: "local size = #list",
      }),
    });

    try {
      const notebook = await s.notebook("scratch.lua");

      await notebook.start();
      await notebook.run("list");
      const run = await notebook.execute("table.insert(list, 3)\nlocal n = #list\nn");
      const state = await notebook.state();

      expect(run.state).toMatchObject({ outcome: { kind: "succeeded" } });
      expect(state.variables.find((item) => item.name === "list")).toMatchObject({
        preview: "{1, 2, 3}",
        revision: { update: 1 },
      });
      expect(state.variables.map((item) => item.name).sort()).toEqual(["list", "size"]);
      await notebook.add("canvas", "local canvas = draw.canvas(10, 10)");
      await notebook.run("canvas");
      await notebook.execute("canvas:circle(1, 1, 1)");
      expect(
        (await notebook.state()).variables.find((item) => item.name === "canvas")
          ?.revision.update,
      ).toBe(1);
    } finally {
      await s.close();
    }
  });
});

const cells: ReadonlyArray<Protocol.CellInput> = [
  { id: Protocol.Schemas.CellId.make("data"), code: "local data = { n = 1 }" },
];

// An analysis of a revision without the defining cell takes its names out of the
// namespace, and the analysis of the full revision lets a later run bind them again.
const make = Cells.backend(engine, spec, { onCellChange: "autorun" });

EngineContract.runs("Lua", Effect.succeed({ make, cells }));

EngineContract.suite(
  "Lua",
  Effect.succeed({
    make,
    cells,
    touch: (backend, document) =>
      Effect.gen(function* () {
        const analyze = backend.analyze;

        if (analyze === undefined) {
          return;
        }
        yield* Effect.ignore(
          analyze(Document.make({ notebookId: document.notebookId, cells: [] })),
        );
        yield* Effect.ignore(analyze(document));
      }),
  }),
);
