/** A person takes a result, and the program answers with the input for it. */
import * as NodeFs from "node:fs/promises";
import * as Vitest from "@effect/vitest";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

/** Serves one notebook, runs all of it, and closes it after the test. */
const notebook = async (cells: Readonly<Record<string, string>> | string) => {
  const served = await open(implementation, {
    "notebook.cpp": typeof cells === "string" ? cells : cellFile("//")(cells),
  });

  Vitest.onTestFinished(served.close);
  const living = await served.notebook("notebook.cpp");

  await living.start();
  await living.run(...(await living.state()).cells.map(({ id }) => id));

  return living;
};

const savings = () =>
  NodeFs.readFile(new URL("../examples/savings.cpp", import.meta.url), "utf8");

Vitest.it("finds what to save each month for a million", async () => {
  const living = await notebook(await savings());
  const before = await living.state();
  const solved = await living.solve("savings", 1_000_000, { input: "monthly" });

  Vitest.expect(solved).toMatchObject({
    kind: "found",
    input: "monthly",
    value: 995.505,
    text: "$1,000,000",
  });
  // Nobody saw it, and the input is where it was.
  Vitest.expect(await living.state()).toEqual(before);
  await living.commit("monthly", 995.505);
  Vitest.expect(result(await living.state(), "savings").results).toMatchObject({
    parts: [{ kind: "number", label: "After 30 years", text: "$1,000,000" }, {}, {}],
    inputs: ["monthly", "rate"],
  });
});

/** The number a cell shows in its first part. */
const shown = async (living: Awaited<ReturnType<typeof notebook>>, cell: string) => {
  const [part] = result(await living.state(), cell).results?.parts ?? [];

  return part?.kind === "number" ? part.text : undefined;
};

Vitest.it("moves a point of a chart", async () => {
  const living = await notebook(await savings());
  const solved = await living.solve("savings", 100_000, {
    input: "monthly",
    place: { part: 2, series: 0, point: 9 },
  });

  Vitest.expect(solved).toMatchObject({ kind: "found", input: "monthly" });
  await living.commit("monthly", solved.kind === "found" ? solved.value : 0);
  const chart = result(await living.state(), "savings").results?.parts[2];

  Vitest.expect(chart?.kind === "chart" && chart.series[0]?.values[9]).toBeCloseTo(
    100_000,
    -2,
  );
});

Vitest.it("asks which of several inputs is meant", async () => {
  const living = await notebook(await savings());

  Vitest.expect(await living.solve("savings", 1_000_000)).toMatchObject({
    kind: "refused",
    reason: "several-inputs",
    inputs: ["monthly", "rate"],
  });
  Vitest.expect(
    await living.solve("savings", 1_100_000, { input: "rate" }),
  ).toMatchObject({ kind: "closest", input: "rate", value: 6.5 });
  Vitest.expect(
    await living.solve("savings", 9_000_000, { input: "monthly" }),
  ).toMatchObject({
    kind: "most",
    value: 2000,
    text: "$2,009,030",
    message: "The most Each month can reach is $2,009,030",
  });
});

const x = 'auto x = slider("X", 0, 100, 20);';

Vitest.it.each([
  [
    "a curve below its top",
    x,
    'stat("y", 900 - (x - 50) * (x - 50));',
    800,
    { kind: "found", value: 40 },
  ],
  [
    "a curve above its top",
    x,
    'stat("y", 900 - (x - 50) * (x - 50));',
    2000,
    { kind: "most", value: 50 },
  ],
  ["steps", x, 'stat("y", (int)ceil((100 - x) / 7));', 5, { kind: "found", text: "5" }],
  [
    "steps that skip the target",
    x,
    'stat("y", 10 * (int)(x / 10));',
    47,
    { kind: "closest" },
  ],
  [
    "a result without the input",
    x,
    'stat("y", 5 + 0 * x);',
    7,
    { kind: "unrelated", message: "X does not change this result" },
  ],
  [
    "a text",
    x,
    'stat("y", x > 200 ? "3" : "never");',
    7,
    { kind: "refused", reason: "no-number" },
  ],
  [
    "the clock",
    x,
    'stat("y", chrono::system_clock::now().time_since_epoch().count() * x);',
    7,
    { kind: "refused", reason: "varies" },
  ],
  [
    "random numbers",
    x,
    'random_device r; stat("y", x + r() % 100);',
    7,
    { kind: "refused", reason: "varies" },
  ],
  [
    "a state of its own",
    `${x} int calls = 0; int next() { return ++calls; }`,
    'stat("y", x + next());',
    60,
    { kind: "refused" },
  ],
  [
    "a cell that prints",
    x,
    String.raw`cout << "line\n"; stat("y", x * 2);`,
    60,
    { kind: "found", value: 30 },
  ],
  [
    "a cell that throws for some",
    x,
    'if (x > 30 && x < 40) throw runtime_error("no"); stat("y", x * 2);',
    120,
    { kind: "found", value: 60 },
  ],
  [
    "a cell that never ends for some",
    x,
    'for (volatile int k = 0; x > 25; k = k + 1) {} stat("y", x * 2);',
    120,
    { kind: "closest" },
  ],
  [
    "a cell that prints forever for some",
    x,
    String.raw`while (x > 25) cout << "more\n"; stat("y", x * 2);`,
    120,
    { kind: "closest" },
  ],
] as const)("answers for %s", async (_name, input, code, target, expected) => {
  const living = await notebook({ input, code, last: "x * 1000" });
  const before = await living.state();

  Vitest.expect(await living.solve("code", target)).toMatchObject(expected);
  Vitest.expect(await living.state()).toEqual(before);
  await living.run("last");
  Vitest.expect(result(await living.state(), "last").output?.data).toBe("20000");
});

Vitest.it("does not offer a slow result", async () => {
  const living = await notebook({
    input: x,
    code: "double y = 0; for (int k = 0; k < 400'000'000; k++) y = y * 0.5 + x; stat(\"y\", y);",
  });

  Vitest.expect(await living.solve("code", 7)).toMatchObject({
    kind: "refused",
    reason: "too-long",
  });
});

Vitest.it(
  "keeps what other cells hold, pointers and millions of numbers too",
  async () => {
    const living = await notebook({
      held: "vector<double> held(1'000'000, 1.5); double* middle = &held[500'000]; int runs = 0;",
      input: x,
      sums: "vector<double> sums(held.begin(), held.begin() + 1000); for (auto& s : sums) s += x;",
      code: 'stat("y", sums[7] * 2);',
      look: "*middle + held.size()",
    });
    const start = performance.now();

    Vitest.expect(await living.solve("code", 103)).toMatchObject({
      kind: "found",
      value: 50,
    });
    Vitest.expect(performance.now() - start).toBeLessThan(2000);
    await living.replace("look", "*middle + held.size() + sums[0]");
    await living.run("look");
    Vitest.expect(result(await living.state(), "look").output?.data).toBe("1000023");
  },
);

Vitest.it("gives what a fresh run with that input gives", async () => {
  const cells = {
    input: x,
    helper: "double twice(double v) { static int calls = 0; calls++; return 2 * v; }",
    made: 'map<string, double> made; made["a"] = twice(x); auto keep = make_unique<double>(x);',
    code: 'stat("y", made["a"] + *keep);',
  };
  const living = await notebook({ ...cells, code: 'stat("y", made.at("a") + *keep);' });

  for (const target of [90, 12, 150]) {
    const solved = await living.solve("code", target);

    Vitest.expect(solved.kind).toBe("found");
    await living.commit("x", solved.kind === "found" ? solved.value : 0);
    Vitest.expect(await shown(living, "code")).toBe(String(target));
  }
});

Vitest.it("answers after an edit and a slider that moved in between", async () => {
  const living = await notebook({ input: x, code: 'stat("y", x * 2);' });
  const [first] = await Promise.all([
    living.solve("code", 60),
    living.replace("code", 'stat("y", x * 3);').then(() => living.run("code")),
  ]);

  Vitest.expect(["found", "refused"]).toContain(first.kind);
  await living.commit("x", 80);
  Vitest.expect(await living.solve("code", 60)).toMatchObject({
    kind: "found",
    value: 20,
  });
  await living.replace("code", 'stat("y", x * 4);');
  Vitest.expect(await living.solve("code", 60)).toMatchObject({
    kind: "refused",
    reason: "outdated",
  });
});
