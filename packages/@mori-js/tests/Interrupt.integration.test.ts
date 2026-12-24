import * as NodeTimers from "node:timers/promises";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import { Schemas } from "@mori/core/Protocol";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Cells from "@mori/core/Cells";
import { engine } from "../src/index.ts";
import { implementation, spec } from "../src/host.ts";
import { data, cellFile, open, result, until } from "@mori/core/testing/Served";

const notebookFile = cellFile("//");

/** How many worker threads this process runs. */
const workers = () =>
  Schema.decodeUnknownSync(Schema.Struct({ workers: Schema.Array(Schema.Unknown) }))(
    process.report.getReport(),
  ).workers.length;

it("interrupts a synchronous infinite loop and keeps the namespace", async () => {
  const s = await open(implementation, {
    "loop.js": notebookFile({ kept: "const kept = 41;", spin: "while (true) {}" }),
  });

  try {
    const notebook = await s.notebook("loop.js");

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
    const run = await notebook.finish(submitted.id);

    expect(run.state).toMatchObject({
      status: "completed",
      outcome: { kind: "cancelled" },
    });
    expect(Date.now() - started).toBeLessThan(900);
    const after = await notebook.execute("kept + 1");

    expect(after.state).toMatchObject({ outcome: { kind: "succeeded" } });
    const state = await notebook.state();

    expect(result(state, "spin").outcome).toEqual({ kind: "cancelled" });
    expect(state.variables.map((item) => item.name)).toEqual(["kept"]);
  } finally {
    await s.close();
  }
});

it("replaces the runtime when a worker ignores the interrupt", async () => {
  const s = await open(implementation, {
    "stuck.js": notebookFile({
      base: "const base = 2;",
      double: "const double = base * 2;",
      stuck: 'new Function("while (true) {}")();',
    }),
  });

  try {
    const notebook = await s.notebook("stuck.js");

    await notebook.start();
    const first = await notebook.runtime();
    await notebook.run("base");
    const submitted = data(await notebook.client.run({ cells: [{ id: "stuck" }] }));

    await until(async () =>
      (await notebook.state()).executions.some(
        (item) => item.cell_id === "stuck" && item.state.status === "running",
      ),
    );
    data(await notebook.client.interrupt());
    expect((await notebook.finish(submitted.id)).state).toMatchObject({
      outcome: { kind: "failed", message: expect.stringContaining("did not stop") },
    });
    // The terminated worker held the namespace, so the runtime that ran `base` ends
    // and a replacement takes over, which every client reads as `base` not being live.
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

it.each(["cancel", "interrupt"])(
  "abandons an awaiting execution on %s and keeps the namespace",
  async (how) => {
    const s = await open(implementation, {
      "wait.js": notebookFile({
        kept: "const kept = 1;",
        wait: 'console.log("waits"); await new Promise(() => {});',
      }),
    });

    try {
      const notebook = await s.notebook("wait.js");

      await notebook.start();
      await notebook.run("kept");
      const submitted = data(await notebook.client.run({ cells: [{ id: "wait" }] }));

      await until(async () =>
        result(await notebook.state(), "wait").console.includes("waits"),
      );
      if (how === "cancel") {
        data(await notebook.client.cancel({ runId: submitted.id }));
      } else {
        data(await notebook.client.interrupt());
      }
      expect((await notebook.finish(submitted.id)).state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      expect((await notebook.state()).variables.map((item) => item.name)).toEqual([
        "kept",
      ]);
    } finally {
      await s.close();
    }
  },
);

it("cancels one run and leaves the run queued after it", async () => {
  const s = await open(implementation, {
    "queue.js": notebookFile({ spin: "for (;;) {}" }),
  });

  try {
    const notebook = await s.notebook("queue.js");

    await notebook.start();
    const active = data(await notebook.client.run({ cells: [{ id: "spin" }] }));
    const queued = data(await notebook.client.execute({ code: "6 * 7" }));

    await until(async () =>
      (await notebook.state()).executions.some(
        (item) => item.cell_id === "spin" && item.state.status === "running",
      ),
    );
    data(await notebook.client.cancel({ runId: active.id }));
    expect((await notebook.finish(active.id)).state).toMatchObject({
      outcome: { kind: "cancelled" },
    });
    expect((await notebook.finish(queued.id)).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  } finally {
    await s.close();
  }
});

it("ignores an interrupt while idle", async () => {
  const s = await open(implementation, {
    "idle.js": notebookFile({ value: "const value = 3;" }),
  });

  try {
    const notebook = await s.notebook("idle.js");

    await notebook.start();
    data(await notebook.client.interrupt());
    expect((await notebook.run("value")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  } finally {
    await s.close();
  }
});

it("restarts with an empty namespace and reruns ancestors on demand", async () => {
  const s = await open(implementation, {
    "restart.js": notebookFile({
      seed: "const seed = Math.random();",
      copy: "const copy = seed;",
    }),
  });

  try {
    const notebook = await s.notebook("restart.js");

    await notebook.start();
    await notebook.run("seed");
    const before = result(await notebook.state(), "seed").variables[0]?.preview;
    await notebook.restart();
    expect((await notebook.execute("seed")).state).toMatchObject({
      outcome: { kind: "failed" },
    });
    expect((await notebook.run("copy")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    const state = await notebook.state();

    expect(result(state, "seed").variables[0]?.preview).not.toBe(before);
    expect(result(state, "copy").variables[0]?.preview).toBe(
      result(state, "seed").variables[0]?.preview,
    );
  } finally {
    await s.close();
  }
});

it("ends the runtime as failed when cell code exits the worker", async () => {
  const s = await open(implementation, {
    "exit.js": notebookFile({ quit: "process.exit(3);" }),
  });

  try {
    const notebook = await s.notebook("exit.js");

    await notebook.start();
    const submitted = data(await notebook.client.run({ cells: [{ id: "quit" }] }));
    const run = await notebook.finish(submitted.id);

    expect(run.state.status).toBe("completed");
    expect((await notebook.runtime())?.state).toMatchObject({
      status: "ended",
      outcome: { kind: "failed" },
    });
  } finally {
    await s.close();
  }
});

it("interrupts background work an execution left running and spares later runs", async () => {
  const s = await open(implementation, {
    "background.js": notebookFile({
      loop: [
        "(async () => {",
        "  for (let i = 0; i < 40; i++) {",
        "    await new Promise((resolve) => setTimeout(resolve, 25));",
        "    console.log(i);",
        "  }",
        "})();",
        '"started"',
      ].join("\n"),
    }),
  });

  try {
    const notebook = await s.notebook("background.js");
    const lines = async () =>
      result(await notebook.state(), "loop").console.split("\n").length - 1;

    await notebook.start();
    expect((await notebook.run("loop")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    expect(await lines()).toBeLessThan(2);
    await until(async () => (await lines()) >= 2);
    data(await notebook.client.interrupt());
    await NodeTimers.setTimeout(100);
    const stopped = await lines();

    await NodeTimers.setTimeout(300);
    expect(await lines()).toBe(stopped);
    expect(stopped).toBeLessThan(40);
    expect((await notebook.execute("await null; 6 * 7")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
  } finally {
    await s.close();
  }
});

it("ends the worker of a runtime stopped while it starts", async () => {
  const s = await open(implementation, {
    "start.js": notebookFile({ a: "const a = 1;" }),
  });
  const before = workers();

  try {
    const notebook = await s.notebook("start.js");

    data(await notebook.client.start());
    data(await notebook.client.stop());
    await until(async () => (await notebook.runtime())?.state.status === "ended");
    await notebook.start();
    expect((await notebook.run("a")).state).toMatchObject({
      outcome: { kind: "succeeded" },
    });
    expect(workers()).toBe(before + 1);
  } finally {
    await s.close();
  }

  expect(workers()).toBe(before);
});

it("ends the runtime when the worker sends a message outside the protocol", async () => {
  const s = await open(implementation, {
    "rogue.js": notebookFile({
      rogue:
        'process.getBuiltinModule("node:worker_threads").parentPort.postMessage({ kind: "bogus" });\nawait new Promise(() => {});',
    }),
  });

  try {
    const notebook = await s.notebook("rogue.js");

    await notebook.start();
    const submitted = data(await notebook.client.run({ cells: [{ id: "rogue" }] }));

    expect((await notebook.finish(submitted.id)).state.status).toBe("completed");
    expect((await notebook.runtime())?.state).toMatchObject({
      status: "ended",
      outcome: { kind: "failed", message: expect.stringContaining("invalid message") },
    });
  } finally {
    await s.close();
  }
});

it.live.each(["cells", "code"] as const)(
  "starts nothing of a %s run cancelled as soon as the notebook hands it over",
  (kind) =>
    Effect.gen(function* () {
      const reports: Array<Backend.Event> = [];
      const document = Document.make({
        notebookId: Schemas.NotebookId.make("n1"),
        cells: [{ id: Schemas.CellId.make("a"), code: "const a = 1;" }],
      });
      const backend = yield* Cells.backend(engine, spec, { onCellChange: "lazy" })({
        notebookId: document.notebookId,
        document,
        report: (event) =>
          Effect.sync(() => {
            reports.push(event);
          }),
      });
      const reported = (tag: Backend.Event["_tag"]) =>
        Effect.gen(function* () {
          for (let attempt = 0; attempt < 400; attempt++) {
            if (reports.some((event) => event._tag === tag)) {
              return;
            }

            yield* Effect.sleep(10);
          }

          return yield* Effect.die(new Error(`No ${tag} report`));
        });
      const runId = Schemas.RunId.make("run-1");

      yield* backend.start(Schemas.RuntimeId.make("rt-1"), undefined);
      yield* reported("Running");
      yield* kind === "cells"
        ? backend.runCells({ runId, document, cellIds: [Schemas.CellId.make("a")] })
        : (backend.execute?.({ runId, code: "1 + 1" }) ?? Effect.void);
      yield* backend.cancel(runId);
      yield* reported("RunDone");

      expect(reports.filter((event) => event._tag === "Started")).toEqual([]);
      expect(reports.find((event) => event._tag === "RunDone")).toMatchObject({
        outcome: "cancelled",
      });
    }).pipe(Effect.scoped),
);

it.live("skips nothing of a run cancelled as soon as the notebook hands it over", () =>
  Effect.gen(function* () {
    const reports: Array<Backend.Event> = [];
    const document = Document.make({
      notebookId: Schemas.NotebookId.make("n1"),
      cells: [
        {
          id: Schemas.CellId.make("off"),
          code: "const off = 1;",
          config: {
            column: null,
            disabled: true,
            hide_code: false,
            expand_output: false,
          },
        },
        { id: Schemas.CellId.make("a"), code: "const a = 1;" },
      ],
    });
    const backend = yield* Cells.backend(engine, spec, { onCellChange: "lazy" })({
      notebookId: document.notebookId,
      document,
      report: (event) =>
        Effect.sync(() => {
          reports.push(event);
        }),
    });
    const runId = Schemas.RunId.make("run-1");

    yield* backend.start(Schemas.RuntimeId.make("rt-1"), undefined);

    for (
      let attempt = 0;
      !reports.some((event) => event._tag === "Running");
      attempt++
    ) {
      if (attempt > 400) {
        return yield* Effect.die(new Error("The runtime never ran"));
      }

      yield* Effect.sleep(10);
    }

    yield* backend.runCells({
      runId,
      document,
      cellIds: [Schemas.CellId.make("off"), Schemas.CellId.make("a")],
    });
    yield* backend.cancel(runId);

    for (
      let attempt = 0;
      !reports.some((event) => event._tag === "RunDone");
      attempt++
    ) {
      if (attempt > 400) {
        return yield* Effect.die(new Error("The run never ended"));
      }

      yield* Effect.sleep(10);
    }

    // The run's remaining executions end cancelled with it, the disabled one included.
    expect(reports.filter((event) => event._tag === "Completed")).toEqual([]);
    expect(reports.find((event) => event._tag === "RunDone")).toMatchObject({
      outcome: "cancelled",
    });
  }).pipe(Effect.scoped),
);

it("leaves a for await loop as the cell wrote it", async () => {
  const s = await open(implementation, {
    "loops.js": notebookFile({
      missing: "const box = {};\nfor await (const row of box.rows) {}",
      settled: `const items = {
  [Symbol.asyncIterator]() {
    let left = 2;
    return {
      next: async () =>
        left-- > 0
          ? { value: Promise.reject(new Error("no " + left)), done: false }
          : { value: undefined, done: true },
    };
  },
};
const seen = [];
for await (const item of items) seen.push(await item.catch((error) => error.message));
seen.join()`,
      labels: `let sum = 0;
if (sum === 0) outer: inner: for await (const x of [1, 2, 3])
  for (const y of [1, 2]) {
    if (y === 2) continue outer;
    if (x === 3) break outer;
    sum += x;
  }
else sum = -1;
sum`,
    }),
  });

  try {
    const notebook = await s.notebook("loops.js");

    await notebook.start();
    await notebook.run("missing", "settled", "labels");
    const state = await notebook.state();
    const missing = result(state, "missing").outcome;

    // The engine words the error, and names what the cell iterates.
    expect(missing).toMatchObject({
      kind: "failed",
      error: { name: "TypeError", range: { start: { line: 1 } } },
    });
    expect(JSON.stringify(missing)).not.toContain("items");
    expect(result(state, "settled").output?.data).toContain("no 1,no 0");
    expect(result(state, "labels").output?.data).toBe("3");
  } finally {
    await s.close();
  }
});

it("runs none of an interrupted cell's code after its await", async () => {
  const s = await open(implementation, {
    "late.js": notebookFile({
      log: "const log = [];",
      awaits: `await new Promise((resolve) => setTimeout(resolve, 300));
log.push("await");`,
      catches: `try {
  await new Promise((_, reject) => setTimeout(reject, 300));
} catch {
  log.push("catch");
}`,
      // Its end comes from a promise no compiled code awaits, so only the loop can check.
      iterates: `const next = () =>
  new Promise((resolve) => setTimeout(resolve, 300, { done: true }));
for await (const _ of { [Symbol.asyncIterator]: () => ({ next }) }) {}
log.push("for await");`,
      count: "log.join()",
    }),
  });

  try {
    const notebook = await s.notebook("late.js");

    await notebook.start();
    for (const cell of ["awaits", "catches", "iterates"]) {
      const submitted = data(await notebook.client.run({ cells: [{ id: cell }] }));

      await until(async () =>
        (await notebook.state()).executions.some(
          (item) => item.cell_id === cell && item.state.status === "running",
        ),
      );
      data(await notebook.client.interrupt());
      expect((await notebook.finish(submitted.id)).state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
    }
    await NodeTimers.setTimeout(500);
    expect(await notebook.execute("console.log('left:' + log.join())")).toMatchObject({
      state: { outcome: { kind: "succeeded" } },
    });
    expect((await notebook.state()).consoles.map((item) => item.content)).toEqual([
      { kind: "text", stream: "stdout", text: "left:\n" },
    ]);
  } finally {
    await s.close();
  }
});
