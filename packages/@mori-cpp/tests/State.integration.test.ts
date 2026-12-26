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

/** A cell with a text that takes a sixth of the room for texts and variables. */
const longText = (turn: number) =>
  `const char* words = "${String(turn % 10).repeat(9_000_000)}";\nwords[0]`;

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

  Vitest.it("catches up with an edit that was interrupted", async () => {
    const { host, notebook, close } = await start({
      made: "struct Stuck { ~Stuck() { for (;;) {} } };\nStuck stuck;",
      other: "1",
    });

    try {
      await notebook.run("made", "other");
      await notebook.replace(
        "made",
        'const char* words = "a text that is new";\nstring(words)',
      );
      const running = notebook.run("made");
      const handle = await Effect.runPromise(host.notebook(notebook.id));

      // The destructor of the old value never ends.
      await Effect.runPromise(Effect.sleep("300 millis"));
      await Effect.runPromise(handle.interrupt("stop"));
      Vitest.expect((await running).state).toMatchObject({
        outcome: { kind: "cancelled" },
      });
      await notebook.replace("other", "2");
      await notebook.run("other");
      await notebook.run("made");
      Vitest.expect(await shown(notebook, "made")).toBe("a text that is new");
      Vitest.expect(await shown(notebook, "other")).toBe("2");
    } finally {
      await close();
    }
  });

  Vitest.it("lets a name move to another cell", async () => {
    const { notebook, close } = await start({ first: "int x = 1;", second: "0" });

    try {
      await notebook.run("first", "second");
      // The first cell does not run again, so its values are still the old ones.
      await notebook.replace("first", "int y = 1;");
      await notebook.replace("second", "int x = 5;\nx");
      await notebook.run("second");
      Vitest.expect(await shown(notebook, "second")).toBe("5");
      await notebook.run("first");
      Vitest.expect(result(await notebook.state(), "first").variables).toMatchObject([
        { name: "y", preview: "1" },
      ]);
    } finally {
      await close();
    }
  });

  Vitest.it("only looks at what can be looked at", async () => {
    const { notebook, close } = await start({
      endless: `#include <generator>
generator<int> naturals() { for (int i = 0;; i++) co_yield i; }
auto numbers = naturals();
int taken() { return *numbers.begin(); }
auto all = views::iota(0);
auto even = views::iota(1) | views::filter([](int x) { return x % 2 == 0; });
struct Trap { int* p = nullptr; };
ostream& operator<<(ostream& o, const Trap& t) { return o << *t.p; }
class Hidden { Trap trap; friend ostream& operator<<(ostream& o, const Hidden& h) { return o << h.trap; } };
Hidden hidden;
int after = 7;`,
      other: "vector<int> v(10, 3);\nv.back() + after",
      first: "taken()",
    });

    try {
      await notebook.run("endless", "other", "first");
      const state = await notebook.state();
      const previews = Object.fromEntries(
        result(state, "endless").variables.map(({ name, preview }) => [name, preview]),
      );

      Vitest.expect(previews).toMatchObject({ numbers: "range", after: "7" });
      Vitest.expect(previews["all"]).toMatch(/^\{0, 1, 2, .*…\}$/);
      Vitest.expect(previews["even"]).toMatch(/^\{2, 4, 6, .*…\}$/);
      Vitest.expect(await shown(notebook, "other")).toBe("10");
      // Nobody took an element from the generator before.
      Vitest.expect(await shown(notebook, "first")).toBe("0");
    } finally {
      await close();
    }
  });

  Vitest.it("starts over when earlier texts fill the memory", async () => {
    const { notebook, close } = await start({ keep: "int kept = 5;\nkept", big: "0" });

    try {
      await notebook.run("keep", "big");
      const before = (await notebook.runtime())?.id;
      let turn = 1;

      for (; (await notebook.runtime())?.id === before && turn < 12; turn++) {
        await notebook.replace("big", longText(turn));
        await notebook.run("big");
      }
      Vitest.expect(turn).toBeLessThan(12);
      await until(async () => (await notebook.runtime())?.state.status === "ready");
      await notebook.run("keep", "big");
      Vitest.expect(await shown(notebook, "keep")).toBe("5");
      Vitest.expect(await shown(notebook, "big")).toBe(String((turn - 1) % 10));
    } finally {
      await close();
    }
  });

  Vitest.it("prints once when its slider moves while it runs", async () => {
    const { host, notebook, close } = await start({
      declares: `auto side = slider("Side", 0, 100);
volatile double sum = 0;
for (int i = 0; i < 200'000'000; i++) sum = sum + 1;
println("done");`,
      reads: "side + 1",
    });

    try {
      const running = notebook.run("declares", "reads");
      const runtime = await notebook.runtime();

      if (runtime === null) {
        throw new Error("The notebook has no runtime");
      }

      await Effect.runPromise(Effect.sleep("200 millis"));
      await Effect.runPromise(
        host.commitBinding({
          key: "move",
          notebookId: notebook.id,
          body: { id: "side", runtime_id: runtime.id, revision: 0, value: 80 },
        }),
      );
      await running;
      Vitest.expect(result(await notebook.state(), "declares").console).toBe("done\n");
      Vitest.expect(await shown(notebook, "reads")).toBe("81");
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

  Vitest.it.each([
    ["vector", "vector<double> big(500'000, step);"],
    ["string", "string big(4'000'000, char(64 + step));"],
    [
      "struct",
      "struct Held { vector<double> rows; }; Held big{vector<double>(500'000)};",
    ],
  ])("puts a new %s where the one it replaced was", async (_, code) => {
    const { notebook, close } = await start({
      step: "int step = 1;",
      big: `${code} step;`,
      where: "(long)&big + 0 * step; (long)*(long*)&big / 65536",
    });
    const places = new Set<string>();

    try {
      await notebook.run("step", "big", "where");
      for (let turn = 2; turn < 12; turn++) {
        // Typing and running take the same way out.
        if (turn % 2 === 0) {
          await notebook.type("step", `int step = ${turn};`);
        } else {
          await notebook.replace("step", `int step = ${turn};`);
          await notebook.run("step");
        }
        places.add(String(await shown(notebook, "where")));
      }
      // The heap keeps two free blocks at hand, so a text can go back and forth.
      Vitest.expect(places.size).toBeLessThanOrEqual(2);
    } finally {
      await close();
    }
  });
});
