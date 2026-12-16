import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { read, table } from "@mori/core/testing/ValueContract";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Cells from "@mori/core/Cells";
import { implementation, spec } from "../src/host.ts";
import { engine } from "../src/index.ts";
import { data, cellFile, open, result, until } from "@mori/core/testing/Served";

const notebookFile = cellFile("--");

describe("reactive runs", () => {
  it("runs the cells that read a cell, and only what an edit made stale", async () => {
    const s = await open(implementation, {
      "chain.lua": notebookFile({
        rate: "local rate = 2",
        doubled: "local doubled = rate * 2",
        label: "string.format('%d and %d', rate, doubled)",
        other: "local other = 7",
      }),
    });

    try {
      const notebook = await s.notebook("chain.lua");

      await notebook.start();
      await notebook.run("rate", "other");
      let state = await notebook.state();
      const other = result(state, "other").execution?.id;

      expect(result(state, "label").output?.data).toBe("2 and 4");

      await notebook.replace("rate", "local rate = 5");
      await notebook.run("rate");
      state = await notebook.state();
      expect(result(state, "label").output?.data).toBe("5 and 10");
      expect(result(state, "other").execution?.id).toBe(other);
    } finally {
      await s.close();
    }
  });

  it("runs only the requested cells and their stale ancestors when lazy", async () => {
    const s = await open(
      implementation,
      {
        "lazy.lua": notebookFile({
          rate: "local rate = 2",
          doubled: "local doubled = rate * 2",
          tripled: "local tripled = rate * 3",
        }),
      },
      { onCellChange: "lazy" },
    );

    try {
      const notebook = await s.notebook("lazy.lua");

      await notebook.start();
      await notebook.run("doubled");
      const state = await notebook.state();

      expect(result(state, "rate").outcome).toEqual({ kind: "succeeded" });
      expect(result(state, "doubled").variables[0]?.preview).toBe("4");
      expect(result(state, "tripled").execution).toBeUndefined();
    } finally {
      await s.close();
    }
  });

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
  const scene = notebookFile({
    gravity: "local gravity = mori.live(9.8, { min = 0, max = 20, step = 0.1 })",
    fall: "local fall = gravity * 2",
    label: "'Fall: ' .. fall",
  });

  it("declares live values when the runtime starts and runs their readers on commit", async () => {
    const s = await open(implementation, { "scene.lua": scene });

    try {
      const notebook = await s.notebook("scene.lua");

      await notebook.start();
      await notebook.run("gravity");
      let state = await notebook.state();
      const bound = result(state, "gravity").execution?.id;

      expect(result(state, "label").output?.data).toBe("Fall: 19.6");
      const runtime = await notebook.runtime();

      expect(runtime).toMatchObject({ marimo_version: "Lua 5.4" });
      expect(
        await Effect.runPromise(
          s.host.commitBinding({
            key: "adjust-1",
            notebookId: notebook.id,
            body: { id: "gravity", runtime_id: runtime!.id, revision: 0, value: 10 },
          }),
        ),
      ).toMatchObject({ id: "gravity", revision: 1, value: 10 });
      await until(
        async () =>
          result(await notebook.state(), "label").output?.data === "Fall: 20.0",
      );
      state = await notebook.state();
      expect(result(state, "gravity").execution?.id).toBe(bound);
      expect(state.variables.find((item) => item.name === "gravity")?.revision).toEqual(
        {
          execution_id: bound,
          update: 1,
        },
      );
    } finally {
      await s.close();
    }
  });

  it("binds the committed value when the live cell runs again and resets on restart", async () => {
    const s = await open(implementation, { "scene.lua": scene });

    try {
      const notebook = await s.notebook("scene.lua");

      await notebook.start();
      const runtime = await notebook.runtime();

      await Effect.runPromise(
        s.host.commitBinding({
          key: "adjust-before-run",
          notebookId: notebook.id,
          body: { id: "gravity", runtime_id: runtime!.id, revision: 0, value: 5 },
        }),
      );
      await notebook.run("gravity");
      expect(result(await notebook.state(), "label").output?.data).toBe("Fall: 10.0");

      await notebook.restart();
      await notebook.run("gravity");
      expect(result(await notebook.state(), "label").output?.data).toBe("Fall: 19.6");
    } finally {
      await s.close();
    }
  });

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
  it("serves a JSON value or records as an Arrow table at the published revision", async () => {
    const s = await open(implementation, {
      "values.lua": notebookFile({
        price: "local price = 17",
        rows: "local rows = { { x = 7 }, { x = 9 } }",
        fn: "local fn = function() end",
        big: "local big = math.maxinteger",
      }),
    });

    try {
      const notebook = await s.notebook("values.lua");

      await notebook.start();
      await notebook.run("price", "rows", "fn", "big");
      const variables = (await notebook.state()).variables;
      const named = (name: string) => {
        const found = variables.find((item) => item.name === name);

        if (found === undefined) {
          throw new Error("Missing " + name);
        }

        return found;
      };
      const price = await read(s.url, s.token, notebook.id, named("price"));

      expect(price.status).toBe(200);
      expect(await price.json()).toBe(17);
      const rows = await read(s.url, s.token, notebook.id, named("rows"));

      expect(rows.headers.get("content-type")).toContain(
        "application/vnd.apache.arrow.stream",
      );
      expect((await table(rows)).getChild("x")?.toArray()).toEqual(
        new Float64Array([7, 9]),
      );
      const unreadable = await read(s.url, s.token, notebook.id, named("fn"));

      expect(unreadable.status).toBe(406);
      expect(await unreadable.json()).toMatchObject({
        detail: expect.stringContaining("is a function"),
      });
      expect(
        await (await read(s.url, s.token, notebook.id, named("big"))).json(),
      ).toMatchObject({ detail: expect.stringContaining("convert it to a string") });
      await notebook.run("price");
      expect((await read(s.url, s.token, notebook.id, named("price"))).status).toBe(
        412,
      );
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
EngineContract.suite(
  "Lua",
  Effect.succeed({
    make: Cells.backend(engine, spec, { onCellChange: "autorun" }),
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
