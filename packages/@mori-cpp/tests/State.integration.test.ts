/** What stays and what goes when cells run again, change, or never end. */
import * as Vitest from "@effect/vitest";
import type { Notebook } from "@mori/core/testing/Served";
import { cellFile, open, result, until } from "@mori/core/testing/Served";
import { Effect } from "effect";
import * as Compiler from "../src/Compiler.ts";
import { implementation } from "../src/host.ts";

const file = cellFile("//");

const start = async (cells: Readonly<Record<string, string>>) => {
  const served = await open(implementation, { "notebook.cpp": file(cells) });
  const notebook = await served.notebook("notebook.cpp");

  await notebook.start();

  return { ...served, notebook };
};

const shown = async (notebook: Notebook, id: string) =>
  result(await notebook.state(), id).output?.data;

Vitest.describe("the memory of a C++ notebook", () => {
  Vitest.it.each([
    ["loop", "volatile int spin = 0;\nwhile (true) spin = spin + 1;"],
    ["empty loop", "for (;;) {}"],
    [
      "recursion",
      "long fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }\nfib(90)",
    ],
    ["library call", "vector<int> v(100'000);\nwhile (true) sort(v.begin(), v.end());"],
    ["destructor", "struct Stuck { ~Stuck() { for (;;) {} } };\n{ Stuck stuck; }"],
  ])("ends an endless %s and keeps every other value", async (_, loop) => {
    const { host, notebook, close } = await start({
      made: 'map<string, int> ages = {{"ada", 36}};\nint* age = &ages["ada"];',
      loop,
      look: "*age + 1",
    });

    try {
      await notebook.run("made", "look");
      const runtime = (await notebook.runtime())?.id;
      const made = result(await notebook.state(), "made").execution?.id;
      const looping = notebook.run("loop");
      const handle = await Effect.runPromise(host.notebook(notebook.id));

      await until(
        async () => result(await notebook.state(), "loop").execution !== undefined,
      );
      // Long enough that the loop runs in the worker.
      await Effect.runPromise(Effect.sleep("300 millis"));
      await Effect.runPromise(handle.interrupt("stop"));
      Vitest.expect((await looping).state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      await notebook.replace("look", "*age + 2");
      await notebook.run("look");
      Vitest.expect(await shown(notebook, "look")).toBe("38");
      // The runtime went on, and nothing ran again for it.
      Vitest.expect((await notebook.runtime())?.id).toBe(runtime);
      Vitest.expect(result(await notebook.state(), "made").execution?.id).toBe(made);
    } finally {
      await close();
    }
  });

  Vitest.it("stops scratch code that still compiles", async () => {
    const { host, notebook, close } = await start({ base: "int base = 5;" });

    try {
      const running = notebook.execute("for (;;) {}");
      const handle = await Effect.runPromise(host.notebook(notebook.id));

      await until(async () => {
        const { executions } = await notebook.state();

        return executions.some(({ state }) => state.status === "running");
      });
      await Effect.runPromise(handle.interrupt("stop"));
      Vitest.expect((await running).state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
    } finally {
      await close();
    }
  });

  Vitest.it("compiles nothing for a step of a slider", async () => {
    const { host, notebook, close } = await start({
      both: 'auto side = slider("Side", 0, 100);\nside * side',
      reads: "side + 1",
    });

    try {
      await notebook.run("both", "reads");
      Vitest.expect(await shown(notebook, "both")).toBe("2500");
      const runtime = await notebook.runtime();

      if (runtime === null) {
        throw new Error("The notebook has no runtime");
      }
      const before = Compiler.compiled();

      for (const [revision, value] of [10, 20, 30].entries()) {
        await Effect.runPromise(
          host.commitBinding({
            key: `step-${value}`,
            notebookId: notebook.id,
            body: { id: "side", runtime_id: runtime.id, revision, value },
          }),
        );
        // The cell that declares the slider also reads it, so it runs again too.
        await until(
          async () =>
            (await shown(notebook, "both")) === String(value * value) &&
            (await shown(notebook, "reads")) === String(value + 1),
        );
      }
      Vitest.expect(Compiler.compiled()).toBe(before);
    } finally {
      await close();
    }
  });

  Vitest.it("compiles once for an edit, also when cells share a word", async () => {
    // The member hides from the reader that the first cell uses the variable.
    const { notebook, close } = await start({
      reads: "struct Row { int years; };\nRow row = {(int)years.size()};\nrow.years",
      makes: "vector<int> years = {1, 2, 3};",
    });

    try {
      await notebook.run("makes", "reads");
      Vitest.expect(await shown(notebook, "reads")).toBe("3");
      const before = Compiler.compiled();

      await notebook.replace("makes", "vector<int> years = {1, 2, 3, 4};");
      await notebook.run("makes", "reads");
      Vitest.expect(await shown(notebook, "reads")).toBe("4");
      Vitest.expect(Compiler.compiled()).toBe(before + 1);
    } finally {
      await close();
    }
  });

  Vitest.it("follows a slider that moves while its own cell computes", async () => {
    const { host, notebook, close } = await start({
      both: `auto side = slider("Side", 0, 100);
volatile double sum = 0;
for (int i = 0; i < 3'000'000; i++) sum = sum + side;
sum / 3'000'000`,
    });

    try {
      await notebook.run("both");
      const runtime = await notebook.runtime();

      if (runtime === null) {
        throw new Error("The notebook has no runtime");
      }
      // Commits land before, during and after runs that take a few milliseconds each.
      for (let revision = 0; revision < 30; revision++) {
        await Effect.runPromise(
          host.commitBinding({
            key: `move-${revision}`,
            notebookId: notebook.id,
            body: { id: "side", runtime_id: runtime.id, revision, value: revision + 1 },
          }),
        );
        await Effect.runPromise(Effect.sleep(`${revision % 5} millis`));
      }
      await until(async () => (await shown(notebook, "both")) === "30");
    } finally {
      await close();
    }
  });

  Vitest.it("destroys what a cell made before it runs again", async () => {
    const { notebook, close } = await start({
      live: "int alive = 0;\nint* count = &alive;",
      made: `struct Counted { int* n; Counted(int* n) : n(n) { ++*n; } ~Counted() { --*n; } };
vector<unique_ptr<Counted>> many;
for (int i = 0; i < 1000; i++) many.push_back(make_unique<Counted>(count));
string text(1'000'000, 'x');`,
      left: "tuple{alive, many.size()}",
    });

    try {
      await notebook.run("live", "made", "left");
      for (let turn = 0; turn < 20; turn++) {
        await notebook.run("made");
      }
      await notebook.run("left");
      Vitest.expect(await shown(notebook, "left")).toBe("{1000, 1000}");
    } finally {
      await close();
    }
  });

  Vitest.it("follows a type that another cell changes", async () => {
    const { notebook, close } = await start({
      // The order on the page is not the order of the program.
      sum: "p.x + 1",
      point: "Point p{2};",
      type: "struct Point { int x; };",
      macro: "#define TWICE(v) ((v) * 2)",
      uses: "TWICE(p.x)",
    });

    try {
      await notebook.run("type", "macro");
      Vitest.expect(await shown(notebook, "sum")).toBe("3");
      Vitest.expect(await shown(notebook, "uses")).toBe("4");

      await notebook.replace("type", "struct Point { double x; double y = 5; };");
      await notebook.run("type");
      const state = await notebook.state();

      Vitest.expect(result(state, "point").variables).toMatchObject([
        { name: "p", type: "Point", preview: "{.x = 2, .y = 5}" },
      ]);
      Vitest.expect(result(state, "sum").output?.data).toBe("3");
    } finally {
      await close();
    }
  });

  Vitest.it("leaves the others alone when one cell does not compile", async () => {
    const { notebook, close } = await start({
      base: "int x = 5;",
      broken: "int y = x +;",
      needs: "y + 1",
      fine: "x + 1",
    });

    try {
      await notebook.run("base", "broken", "fine");
      const state = await notebook.state();

      Vitest.expect(result(state, "fine").output?.data).toBe("6");
      Vitest.expect(result(state, "broken").outcome).toMatchObject({ kind: "failed" });
      Vitest.expect(result(state, "needs").outcome).toMatchObject({ kind: "skipped" });
    } finally {
      await close();
    }
  });
});
