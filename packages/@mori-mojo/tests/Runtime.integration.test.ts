import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Cells from "@mori/core/Cells";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as CellsContract from "@mori/core/testing/CellsContract";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { cellFile, data, open, result, until } from "@mori/core/testing/Served";
import type { State } from "@mori/core/testing/Served";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { implementation, spec } from "../src/host.ts";
import { engine } from "../src/index.ts";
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

/** Whether a process with this id still runs. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

const pidOf = (state: State) => Number(result(state, "pid").variables[0]?.preview);

describe.skipIf(toolchain === null)("Mojo document host and runtime", () => {
  CellsContract.suite("Mojo", {
    implementation,
    extension: "mojo",
    comment: "#",
    chain: {
      rate: "var rate = 2",
      rerate: "var rate = 5",
      doubled: "var doubled = rate * 2",
      tripled: "var tripled = rate * 3",
      label: 'String(rate) + " and " + String(doubled)',
      other: "var other = 7",
    },
    values: {
      price: "var price = 17",
      rows: "@fieldwise_init\nstruct Row(Copyable, Movable):\n    var x: Float64\nvar rows = [Row(7.0), Row(9.0)]",
      fn: "def `fn`(z: Int) -> Int:\n    return z + 1",
    },
    live: {
      gravity: "var gravity = mori.live(9.8, min=0.0, max=20.0, step=0.1)",
      fall: "var fall = gravity * 2.0",
      label: 'String("Fall: ") + String(fall)',
      fixed: "var gravity = 7.0",
    },
    console: {
      flood:
        "from std.python import Python\n_ = Python.evaluate('exec(\"while True: print(\\'tick\\')\")')",
      once: 'print("before")\n"after"',
    },
  });

  describe("Mojo worker lifecycle and reactivity", () => {
    it("reruns downstream cells cleanly when an upstream struct definition changes", async () => {
      const s = await open(implementation, {
        "structs.mojo": notebookFile({
          shape: "@fieldwise_init\nstruct Box(Copyable, Movable):\n    var x: Int",
          make: "var box = Box(10)",
          use: "var out = box.x * 2\nout",
        }),
      });

      try {
        const notebook = await s.notebook("structs.mojo");

        await notebook.start();
        await notebook.run("shape");
        expect(result(await notebook.state(), "use").output?.data).toBe("20");

        await notebook.replace(
          "shape",
          "@fieldwise_init\nstruct Box(Copyable, Movable):\n    var x: Int\n    var y: Int",
        );
        await notebook.replace("make", "var box = Box(10, 5)");
        await notebook.replace("use", "var out = box.x + box.y\nout");
        await notebook.run("shape");
        expect(result(await notebook.state(), "use").output?.data).toBe("15");
      } finally {
        await s.close();
      }
    });

    it("replaces the runtime on a native tight loop interrupt and recovers with cached builds", async () => {
      const marker = NodePath.join(
        await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-mojo-stuck-")),
        "entered",
      );
      const s = await open(implementation, {
        "stuck.mojo": notebookFile({
          base: "var base = 2",
          double: "var double = base * 2",
          stuck: `with open(${JSON.stringify(marker)}, "w") as f:\n    f.write("in")\nvar x = 0\nwhile True:\n    x = x ^ 1\n    if x == 2:\n        break`,
        }),
      });

      try {
        const notebook = await s.notebook("stuck.mojo");

        await notebook.start();
        const first = await notebook.runtime();

        await notebook.run("base");
        const submitted = data(await notebook.client.run({ cells: [{ id: "stuck" }] }));

        await until(
          () =>
            NodeFs.access(marker).then(
              () => true,
              () => false,
            ),
          15_000,
        );
        data(await notebook.client.interrupt());
        expect((await notebook.finish(submitted.id)).state).toMatchObject({
          outcome: {
            kind: "failed",
            message: expect.stringContaining("values of all cells are gone"),
          },
        });
        await until(async () => {
          const runtime = await notebook.runtime();

          return runtime?.id !== first?.id && runtime?.state.status === "ready";
        }, 15_000);

        expect((await notebook.run("double")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        expect(result(await notebook.state(), "double").variables[0]?.preview).toBe(
          "4",
        );
      } finally {
        await s.close();
      }
    });

    it("replaces the runtime when a cell aborts natively and reports that values are gone", async () => {
      const s = await open(implementation, {
        "crash.mojo": notebookFile({
          base: "var base = 7",
          crash: 'from std.os import abort\nabort("native boom")',
          after: "var after = base * 3",
        }),
      });

      try {
        const notebook = await s.notebook("crash.mojo");

        await notebook.start();
        const first = await notebook.runtime();

        await notebook.run("base");
        const crashed = await notebook.run("crash");

        expect(crashed.state).toMatchObject({
          outcome: {
            kind: "failed",
            // Nothing of the compiler's own libraries or files.
            message: expect.stringMatching(
              /^Line 2: native boom\nThe program ended, so the values of all cells are gone$/,
            ),
          },
        });
        await until(async () => {
          const runtime = await notebook.runtime();

          return runtime?.id !== first?.id && runtime?.state.status === "ready";
        }, 15_000);

        expect((await notebook.run("after")).state).toMatchObject({
          outcome: { kind: "succeeded" },
        });
        expect(result(await notebook.state(), "after").variables[0]?.preview).toBe(
          "21",
        );
      } finally {
        await s.close();
      }
    });

    it("ends the worker process when the runtime restarts and when the host closes", async () => {
      const s = await open(implementation, {
        "pid.mojo": notebookFile({
          pid: 'from std.ffi import external_call\nvar pid = Int(external_call["getpid", Int32]())',
        }),
      });
      let pids: Array<number> = [];

      try {
        const notebook = await s.notebook("pid.mojo");

        await notebook.start();
        await notebook.run("pid");
        pids = [pidOf(await notebook.state())];
        await notebook.restart();
        await notebook.run("pid");
        pids = [...pids, pidOf(await notebook.state())];

        expect(pids[1]).not.toBe(pids[0]);
        expect(pids.map(alive)).toEqual([false, true]);
      } finally {
        await s.close();
      }
      expect(pids.map(alive)).toEqual([false, false]);
    });

    it("keeps compile errors of an edited cell visible when another cell runs concurrently", async () => {
      const s = await open(implementation, {
        "concurrent.mojo": notebookFile({
          a: "var a = 1",
          b: "var b = 2",
        }),
      });

      try {
        const notebook = await s.notebook("concurrent.mojo");

        await notebook.start();
        await notebook.run("a", "b");

        // Edit `b` to introduce a type error, then immediately run `a` while `refine` is in flight.
        await notebook.replace("b", "var b = nope");
        const runA = await notebook.run("a");

        expect(runA.state).toMatchObject({ outcome: { kind: "succeeded" } });
        await until(async () => {
          const state = await notebook.state();
          const bDiag = state.analysis?.cells["b"]?.diagnostics ?? [];

          return bDiag.some((d) => d.message.includes("nope"));
        }, 10_000);
      } finally {
        await s.close();
      }
    });

    it("runs the shipped basics.mojo example cleanly", async () => {
      const exampleCode = await NodeFs.readFile(
        new URL("../examples/basics.mojo", import.meta.url),
        "utf8",
      );
      const s = await open(implementation, { "basics.mojo": exampleCode });

      try {
        const notebook = await s.notebook("basics.mojo");

        await notebook.start();
        await notebook.run("rate");
        const state = await notebook.state();

        expect(result(state, "summary").output?.data).toBe(
          "Total across 5 steps: 20.0",
        );
      } finally {
        await s.close();
      }
    });
  });

  const cells: ReadonlyArray<Protocol.CellInput> = [
    { id: Protocol.Schemas.CellId.make("data"), code: "var data = 1" },
  ];

  const make = Cells.backend(engine, spec, {
    onCellChange: "autorun",
    save: () => Effect.void,
  });

  EngineContract.runs("Mojo", Effect.succeed({ make, cells }));

  EngineContract.suite(
    "Mojo",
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
});
