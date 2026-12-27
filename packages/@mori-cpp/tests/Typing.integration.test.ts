/** What someone types runs once it fits, and leaves everything alone until then. */
import * as NodeTimers from "node:timers/promises";
import * as Vitest from "@effect/vitest";
import { cellFile, open, result } from "@mori/core/testing/Served";
import type { Notebook } from "@mori/core/testing/Served";
import * as Protocol from "@mori/core/Protocol";
import { Effect } from "effect";
import { implementation } from "../src/host.ts";
import { random } from "./snippets.ts";

const file = cellFile("//");

/** Serves one notebook, runs all of it, and closes it after the test. */
const notebook = async (cells: Readonly<Record<string, string>>) => {
  const served = await open(implementation, { "notebook.cpp": file(cells) });

  Vitest.onTestFinished(served.close);
  const living = await served.notebook("notebook.cpp");

  await living.start();
  await living.run(...Object.keys(cells));

  return { living, served };
};

/** The number or text that each cell shows, and whether its last run succeeded. */
const shown = async (living: Notebook, ...ids: ReadonlyArray<string>) => {
  const state = await living.state();

  return ids.map((id) => {
    const { outcome, output } = result(state, id);

    return `${outcome?.kind} ${output?.data.replaceAll(/<style>.*?<\/style>|<[^>]+>/g, "")}`;
  });
};

const executions = async (living: Notebook) =>
  (await living.state()).executions.map(({ id, state }) => `${id} ${state.status}`);

Vitest.it("runs a cell and its readers once the code fits", async () => {
  const { living } = await notebook({ rate: "int rate = 3;", twice: "rate * 2" });

  for (const text of ["int rate = ", "int rate = 4", "int rate = 45;x", "int rat"]) {
    const before = await executions(living);
    const tried = await living.type("rate", text);

    Vitest.expect(tried.kind, text).toBe("refused");
    Vitest.expect(await executions(living), text).toEqual(before);
  }
  Vitest.expect(await shown(living, "twice")).toEqual(["succeeded 6"]);
  Vitest.expect((await living.type("rate", "int rate = 45;")).kind).toBe("accepted");
  Vitest.expect(await shown(living, "twice")).toEqual(["succeeded 90"]);
});

Vitest.it("says which other cell the code would break", async () => {
  const { living } = await notebook({ rate: "int rate = 3;", twice: "rate * 2" });
  const renamed = await living.type("rate", "int rates = 3;");
  const retyped = await living.type("rate", 'string rate = "3";');

  Vitest.expect(renamed).toMatchObject({ kind: "refused", cell_id: "twice" });
  Vitest.expect(retyped).toMatchObject({ kind: "refused", cell_id: "twice" });
  Vitest.expect(await shown(living, "twice")).toEqual(["succeeded 6"]);
});

Vitest.it("does not mind cells that were broken before", async () => {
  const { living } = await notebook({ rate: "int rate = 3;", wrong: "nothing" });

  Vitest.expect((await living.type("rate", "int rate = 4;")).kind).toBe("accepted");
});

Vitest.it("takes back code that throws, crashes, or prints first", async () => {
  const { living } = await notebook({
    made: "vector<int> made = {1, 2, 3}; int* second = &made[1];",
    look: "*second + (int)made.size()",
  });

  for (const code of [
    'vector<int> made = {7}; int* second = nullptr; throw runtime_error("no");',
    'cout << "half"; vector<int> made = {7}; int* second = &made[4];',
    "vector<int> made = {7}; int* second = nullptr; *second = 3;",
    "vector<int> made(300'000'000, 1); int* second = &made[0]; made.at(400'000'000);",
  ]) {
    const before = await executions(living);
    const tried = await living.type("made", code);

    Vitest.expect(tried, code).toMatchObject({ kind: "refused", cell_id: "made" });
    Vitest.expect(await executions(living), code).toEqual(before);
  }
  // The pointer and what it points to are still the ones from before.
  await living.replace("look", "*second * 10 + (int)made.size()");
  await living.run("look");
  Vitest.expect(await shown(living, "look")).toEqual(["succeeded 23"]);
});

Vitest.it("keeps what the code printed", async () => {
  const { living } = await notebook({ says: "1" });

  await living.type("says", String.raw`cout << "hello\n"; cerr << "there"; 2`);
  Vitest.expect(result(await living.state(), "says")).toMatchObject({
    output: { data: Vitest.expect.stringContaining("2") },
    console: "hello\nthere",
  });
});

Vitest.it("stops code that never ends for the next key", async () => {
  const { living } = await notebook({ rate: "int rate = 3;", twice: "rate * 2" });

  for (const code of [
    "int rate = 3; while (rate > 0) {}",
    "int rate = 3; for (;;) rate = rate ? 1 : 2;",
  ]) {
    const endless = living.type("rate", code);

    await NodeTimers.setTimeout(150);
    const start = performance.now();
    const next = await living.type("rate", `int rate = 5; // ${code.length}`);

    Vitest.expect(await endless).toEqual({ kind: "stopped", by: "newer-try" });
    Vitest.expect(next.kind).toBe("accepted");
    Vitest.expect(performance.now() - start).toBeLessThan(2000);
    Vitest.expect(await shown(living, "twice")).toEqual(["succeeded 10"]);
  }
});

Vitest.it.each(["interrupt", "stop"] as const)(
  "ends a try for good when someone asks for %s",
  async (what) => {
    const { living } = await notebook({ rate: "int rate = 3;", twice: "rate * 2" });
    const endless = living.type("rate", "int rate = 3; for (;;) {}");

    await NodeTimers.setTimeout(150);
    const start = performance.now();

    await living.client[what]();
    Vitest.expect(await endless).toEqual({ kind: "stopped", by: "interrupt" });
    Vitest.expect(performance.now() - start).toBeLessThan(2000);
    Vitest.expect(await shown(living, "twice")).toEqual(["succeeded 6"]);
  },
);

Vitest.it("closes at once beside a cell that never ends", async () => {
  const served = await open(implementation, {
    "notebook.cpp": file({ rate: "int rate = 3;" }),
  });
  const living = await served.notebook("notebook.cpp");

  await living.start();
  const endless = living.type("rate", "int rate = 3; for (;;) {}").catch(() => null);

  await NodeTimers.setTimeout(150);
  const start = performance.now();

  await served.close();
  Vitest.expect(performance.now() - start).toBeLessThan(3000);
  await endless;
});

Vitest.it(
  "stops code that never ends though nobody types on",
  { timeout: 20_000 },
  async () => {
    const { living } = await notebook({ rate: "int rate = 3;", twice: "rate * 2" });

    Vitest.expect(await living.type("rate", "int rate = 3; for (;;) {}")).toMatchObject(
      { kind: "refused", error: { kind: "too-long" } },
    );
    Vitest.expect(await shown(living, "twice")).toEqual(["succeeded 6"]);
  },
);

Vitest.it("stops code that never ends in an empty program", async () => {
  const { living } = await notebook({ first: "" });
  const runtime = (await living.runtime())?.id;
  const endless = living.type("first", "for (;;) {}");

  await NodeTimers.setTimeout(300);
  Vitest.expect((await living.type("first", "6 * 7")).kind).toBe("accepted");
  Vitest.expect((await endless).kind).toBe("stopped");
  Vitest.expect(await shown(living, "first")).toEqual(["succeeded 42"]);
  Vitest.expect((await living.runtime())?.id).toBe(runtime);
});

Vitest.it("makes room for others who wait", async () => {
  const { living } = await notebook({ a: "int a = 1;", b: "int b = 2;", c: "b + 1" });
  const endless = living.type("a", "int a = 1; for (;;) {}");

  await NodeTimers.setTimeout(100);
  await living.run("c");
  Vitest.expect(await endless).toEqual({ kind: "stopped", by: "other-work" });
  const again = living.type("a", "int a = 1; for (;;) { }");

  await NodeTimers.setTimeout(100);
  Vitest.expect((await living.type("b", "int b = 5;")).kind).toBe("accepted");
  Vitest.expect(await again).toEqual({ kind: "stopped", by: "other-work" });
  Vitest.expect(await shown(living, "c")).toEqual(["succeeded 6"]);
});

Vitest.it("keeps a slider that moves while code is tried", async () => {
  const { living, served } = await notebook({
    rate: 'auto rate = slider("Rate", 0, 10, 3, 1);',
    twice: "rate * 2",
    other: "1",
  });
  const commit = async (value: number, revision: number) =>
    Effect.runPromise(
      served.host.commitBinding({
        key: null,
        notebookId: Protocol.Schemas.NotebookId.make(living.id),
        body: {
          id: "rate",
          runtime_id: Protocol.Schemas.RuntimeId.make(
            (await living.runtime())?.id ?? "",
          ),
          revision,
          value,
        },
      }),
    );

  for (const [at, code] of ["2", "2 +", "for (;;) {}"].entries()) {
    const typing = living.type("other", code);

    await commit(5 + at, at);
    await typing;
    await living.run("other");
    Vitest.expect(await shown(living, "twice")).toEqual([`succeeded ${2 * (5 + at)}`]);
  }
});

Vitest.it("ends the run of an earlier key and does not lose its readers", async () => {
  const slow =
    "int n = 0; for (long k = 0; k < 3'000'000'000; k++) n ^= k; rate * 2 + n - n";
  const { living } = await notebook({ rate: "int rate = 3;", quick: "rate + 1" });

  await living.add("slow", slow);
  const runs: Array<string> = [];

  for (const code of ["int rate = 4;", "int rate = 5;", "int rate = 5; oh"]) {
    const tried = await living.press("rate", code);

    if (tried.kind === "accepted" && tried.run_id !== null) {
      runs.push(tried.run_id);
    }
  }
  Vitest.expect(runs).toHaveLength(2);
  await Vitest.vi.waitFor(
    async () =>
      Vitest.expect(await shown(living, "rate", "quick", "slow")).toEqual([
        "succeeded undefined",
        "succeeded 6",
        "succeeded 10",
      ]),
    { timeout: 20_000 },
  );
});

Vitest.it.each([1, 3, 7])(
  "answers everything when tries, edits and runs come at once, seed %i",
  { timeout: 40_000 },
  async (seed) => {
    const next = random(seed);
    const { living } = await notebook({
      rate: "double rate = 3;\nrate",
      twice: "rate * 2",
    });
    const asked: Array<Promise<unknown>> = [];
    const log: Array<string> = [];
    /** Asks for something, which has to come to an end one way or another. */
    const ask = (what: string, answer: Promise<unknown>) => {
      log.push(what);
      asked.push(
        Promise.race([
          answer.catch(() => null),
          NodeTimers.setTimeout(8000).then(() => {
            throw new Error(
              `No answer to "${what}" after ${log.slice(-12).join(", ")}`,
            );
          }),
        ]),
      );
    };

    for (let turn = 0; turn < 120; turn++) {
      const value = next(50);
      const code = `double rate = ${value}${next(3) === 0 ? " oh" : ""};\nrate`;

      switch (next(5)) {
        case 0:
          ask("run twice", living.run("twice"));
          break;
        case 1:
          ask(
            `edit and run ${code}`,
            living.replace("rate", code).then(() => living.run("rate")),
          );
          break;
        default:
          ask(`try ${code}`, living.press("rate", code));
      }
      await NodeTimers.setTimeout(next(3) * next(40));
    }
    await Promise.all(asked);
    Vitest.expect(log).toHaveLength(120);
  },
);
