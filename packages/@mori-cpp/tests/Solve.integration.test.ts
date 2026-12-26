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
    message: "Found nothing above $2,009,030",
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
    {
      kind: "unrelated",
      shown: "tried",
      message: "Found no value of X that changes this result",
    },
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
    { shown: "rushed" },
  ],
  [
    "a cell that prints forever for some",
    x,
    String.raw`while (x > 25) cout << "more\n"; stat("y", x * 2);`,
    120,
    { shown: "rushed" },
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

/** A notebook of a slider `x` and a cell that shows a number made of it. */
const relation = (slider: string, code: string) =>
  notebook({ input: `auto x = slider(${slider});`, code });

Vitest.it("goes on where a result jumps over the target", async () => {
  const living = await relation('"X", 0, 10, 1', 'stat("y", 1 / (x - 5));');

  Vitest.expect(await living.solve("code", 2)).toMatchObject({
    kind: "found",
    value: 5.5,
  });
});

Vitest.it("says how far results go only after it tried every step", async () => {
  const living = await relation(
    '"X", 0, 100, 86, 1',
    'stat("y", format("{:.2f}", 100 * sin(1.3 * x)));',
  );

  Vitest.expect(await living.solve("code", -13)).toMatchObject({
    kind: "closest",
    shown: "proven",
    value: 75,
    message: "-11.04 is the closest X can reach",
  });
  Vitest.expect(await living.solve("code", 120)).toMatchObject({
    kind: "most",
    shown: "proven",
    value: 93,
    message: "The most X can reach is 99.87",
  });
});

Vitest.it(
  "says so when time runs out, and stays where it is unless it is closer",
  async () => {
    const living = await relation(
      '"X", 0, 100, 20',
      'double q = 0; for (int k = 0; k < 2\'000\'000; k++) q = q * 0.5 + x; stat("y", format("{:.1f}", q));',
    );

    // An even relation takes a few runs, however slow they are.
    Vitest.expect(await living.solve("code", 100, { time_ms: 1000 })).toMatchObject({
      kind: "found",
      value: 50,
      text: "100.0",
    });
    const rushed = await living.solve("code", 1000, { time_ms: 60 });

    Vitest.expect(rushed).toMatchObject({ shown: "rushed" });
    Vitest.expect(rushed).toHaveProperty(
      "message",
      Vitest.expect.stringMatching(/^Time ran out\. The closest so far is /),
    );
    Vitest.expect("result" in rushed && rushed.result).toBeGreaterThanOrEqual(40);
  },
);

Vitest.it("ends a search for the next question and for a run", async () => {
  const living = await relation(
    '"X", 0, 100, 20',
    "double q = 0; for (int k = 0; k < 6'000'000; k++) q = q * 0.5 + sin(x); stat(\"y\", q);",
  );
  const long = living.solve("code", 77, { time_ms: 1000 });
  const next = living.solve("code", 78, { time_ms: 50 });

  Vitest.expect(await long).toEqual({ kind: "stopped" });
  Vitest.expect((await next).kind).not.toBe("stopped");
  const again = living.solve("code", 79, { time_ms: 1000 });
  const start = performance.now();

  await living.run("code");
  await again;
  Vitest.expect(performance.now() - start).toBeLessThan(900);
  Vitest.expect((await living.bindings())[0]?.value).toBe(20);
});

Vitest.it("takes a number in the unit it is shown in", async () => {
  const living = await relation(
    '"Heat", 250, 400, 300, 0.5',
    'stat("t", format("{:.1f} K", x));',
  );

  Vitest.expect(await living.solve("code", 350)).toMatchObject({
    kind: "found",
    value: 350,
    text: "350.0 K",
  });
});

Vitest.it.each([
  ['"Heat", 250, 400, 300', 'format("{:.1f} K", x)', 350, 350, "350.0 K"],
  ['"X", 0, 100, 20', 'format("{:.1f}", 2 * x)', 100, 50, "100.0"],
  ['"X", 0, 100, 5', 'format("{:.1f}", x)', 20, 20, "20.0"],
] as const)(
  "takes the value a person would pick for slider(%s)",
  async (slider, text, target, value, shown) => {
    const living = await relation(slider, `stat("y", ${text});`);

    Vitest.expect(await living.solve("code", target)).toMatchObject({
      kind: "found",
      value,
      text: shown,
    });
  },
);

Vitest.it(
  "finds the number of a point itself, and a pixel's worth for a drag",
  async () => {
    const living = await relation('"X", 0, 100, 20', "plot(vector<double>{x, 3 * x});");
    const place = { part: 0, series: 0, point: 1 };

    Vitest.expect(await living.solve("code", 90, { place })).toMatchObject({
      kind: "found",
      value: 30,
      result: 90,
    });
    Vitest.expect(
      await living.solve("code", 90.4, { place, within: 0.5 }),
    ).toMatchObject({
      kind: "found",
      value: 30,
      result: 90,
    });
  },
);

Vitest.it("does not take 1 for 0.5, however few digits it has", async () => {
  for (const shown of ["1 / (x - 5)", 'format("{}", 1 / (x - 5))']) {
    const living = await relation('"X", 0, 10, 1', `stat("y", ${shown});`);

    Vitest.expect(await living.solve("code", 0.5), shown).toMatchObject({
      kind: "found",
      value: 7,
      text: "0.5",
    });
    Vitest.expect(await living.solve("code", 2), shown).toMatchObject({
      kind: "found",
      value: 5.5,
      text: "2",
    });
  }
});

/** The same relation in C++ and here, for a slider from 0 to 20. */
const relations = [
  ["1 / (x - 5)", (x: number) => 1 / (x - 5)],
  ["x / 4", (x: number) => x / 4],
  ["x * x / 8 - 3", (x: number) => (x * x) / 8 - 3],
  ["floor(x * 1.5) / 2", (x: number) => Math.floor(x * 1.5) / 2],
  ["40 / (x + 1)", (x: number) => 40 / (x + 1)],
] as const;

Vitest.it.each([
  ["a number", (y: string) => y, null],
  ["its shortest text", (y: string) => `format("{}", ${y})`, null],
  ["a rounded text", (y: string) => `format("{:.1f}", ${y})`, 0.05],
] as const)("finds only what is so, shown as %s", async (_name, shown, rounding) => {
  const parts = relations.map(([code]) => `stat("y", ${shown(code)});`);

  for (const slider of ['"X", 0, 20, 1', '"X", 0, 20, 1, 1']) {
    const living = await relation(slider, parts.join(" "));
    let found = 0;

    for (const [part, [code, raw]] of relations.entries()) {
      for (const target of [-0.5, 0.1, 0.5, 1, 1.25, 2, 2.4, 2.5, 5, 10, 13.3]) {
        const solved = await living.solve("code", target, {
          place: { part },
          time_ms: 1000,
        });
        const about = `${code} from ${slider} to ${target}: ${JSON.stringify(solved)}`;

        if (solved.kind !== "found") {
          // A grid is small enough to try, so here nothing can have been missed.
          if (slider.endsWith(", 1, 1") && rounding === null) {
            for (let x = 0; x <= 20; x++) {
              Vitest.expect(raw(x), about).not.toBe(target);
            }
          }
          continue;
        }
        found += 1;
        Vitest.expect(Math.abs(raw(solved.value) - target), about).toBeLessThanOrEqual(
          (rounding ?? 0) + Math.abs(target) * 1e-11,
        );
      }
    }
    Vitest.expect(found).toBeGreaterThan(8);
  }
});
