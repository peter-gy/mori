/** Whatever a cell holds, a question for an input leaves no trace of the runs it took. */
import * as Vitest from "@effect/vitest";
import { cellFile, open, result } from "@mori/core/testing/Served";
import type { Notebook } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";
import { random } from "./snippets.ts";

/** Cells that make a number `n` of the number `v`, and hold more than that. */
const makers: ReadonlyArray<(n: string, v: string) => string> = [
  (n, v) => `double ${n} = ${v} + 1;`,
  (n, v) =>
    `vector<double> ${n}_all(1000, ${v}); double* ${n}_at = &${n}_all[500]; auto ${n} = *${n}_at;`,
  (n, v) =>
    `map<string, unique_ptr<double>> ${n}_map; ${n}_map["a long enough key for the heap"] = make_unique<double>(${v} / 2); auto ${n} = *${n}_map.begin()->second;`,
  (n, v) =>
    `int ${n}_count() { static int calls = 0; return ++calls; }\nauto ${n} = ${v} + ${n}_count();`,
  (n, v) =>
    `function<double()> ${n}_later = [held = string(100, 'x'), kept = ${v}] { return kept + held.size(); }; auto ${n} = ${n}_later();`,
  (n, v) =>
    `struct ${n}_base { virtual double f() = 0; virtual ~${n}_base() = default; };\nstruct ${n}_made : ${n}_base { double k; ${n}_made(double k) : k(k) {} double f() override { return k * 1.5; } };\nunique_ptr<${n}_base> ${n}_p = make_unique<${n}_made>(${v}); auto ${n} = ${n}_p->f();`,
  (n, v) => `cout << "made " << ${v} << "\\n"; auto ${n} = floor(${v});`,
  (n, v) => `if (${v} > 45 && ${v} < 46) throw runtime_error("no"); auto ${n} = -${v};`,
  (n, v) =>
    `string ${n}_text; for (int k = 0; k < (int)abs(${v}) % 50; k++) ${n}_text += "grows"; auto ${n} = ${v} + ${n}_text.size();`,
];

const look = async (notebook: Notebook, ids: ReadonlyArray<string>) => {
  const state = await notebook.state();

  return ids.map((id) => {
    const { outcome, output, console, variables } = result(state, id);

    return [
      id,
      outcome?.kind,
      output?.data,
      console,
      variables.map(({ name, preview }) => `${name} = ${preview}`),
    ];
  });
};

Vitest.it.each([1, 2, 3, 4, 5, 6])("leaves no trace, seed %i", async (seed) => {
  const next = random(seed);
  const cells = new Map([["level", 'auto level = slider("Level", 0, 50, 7, 0.5);']]);
  const names = ["level"];

  for (let at = 0; at < 6; at++) {
    const name = `m${at}`;
    const from = names[next(names.length)] ?? "level";

    cells.set(name, makers[next(makers.length)]?.(name, from) ?? "");
    names.push(name);
  }
  const all = names.join(" + ");

  cells.set("shows", `stat("Sum", ${all}); plot(vector<double>{level, m5}, "Two");`);
  // It reads everything without a new run of the cells that made it.
  cells.set("reads", `format("{:.6f}", ${all})`);
  const ids = [...cells.keys()];
  const file = cellFile("//")(Object.fromEntries(cells));
  const served = await open(implementation, { "asked.cpp": file, "fresh.cpp": file });

  Vitest.onTestFinished(served.close);
  const [asked, fresh] = await Promise.all([
    served.notebook("asked.cpp"),
    served.notebook("fresh.cpp"),
  ]);

  await Promise.all([asked.start(), fresh.start()]);
  await Promise.all([asked.run(...ids), fresh.run(...ids)]);
  for (let turn = 0; turn < 5; turn++) {
    const before = await look(asked, ids);
    const solved = await asked.solve(
      "shows",
      next(600) - 100,
      next(2) === 0 ? {} : { place: { part: 1, series: 0, point: next(2) } },
    );

    Vitest.expect(["found", "closest", "most", "least", "unrelated"], file).toContain(
      solved.kind,
    );
    Vitest.expect(await look(asked, ids), file).toEqual(before);
    await asked.run("reads");
    Vitest.expect(await look(asked, ids), file).toEqual(before);
    if ("value" in solved && solved.value !== (await asked.bindings())[0]?.value) {
      await Promise.all([
        asked.commit("level", solved.value),
        fresh.commit("level", solved.value),
      ]);
      await fresh.run(...ids);
      Vitest.expect(await look(asked, ids), file).toEqual(await look(fresh, ids));
    }
  }
});
