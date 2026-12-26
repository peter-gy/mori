import { cellFile, open, result } from "@mori/core/testing/Served";
import * as Vitest from "@effect/vitest";
import * as Compiler from "../src/Compiler.ts";
import { implementation } from "../src/host.ts";

const file = cellFile("//");

/** Serves one document and starts it. */
const start = async (cells: Readonly<Record<string, string>>) => {
  const served = await open(implementation, { "notebook.cpp": file(cells) });
  const notebook = await served.notebook("notebook.cpp");

  await notebook.start();

  return { ...served, notebook };
};

Vitest.describe("C++ cells", () => {
  Vitest.it("run statements at the top level and share what they define", async () => {
    const { notebook, close } = await start({
      monthly: "auto monthly = 1000.0;",
      savings: `double pot = 0;
vector<double> years;
for (int m = 1; m <= 360; m++) {
  pot = pot * 1.005 + monthly;
  if (m % 12 == 0) years.push_back(pot);
}`,
      result: 'format("{:.0f} after {} years", pot, years.size())',
    });

    try {
      await notebook.run("monthly", "savings", "result");
      const state = await notebook.state();

      Vitest.expect(result(state, "result").output?.data).toBe(
        "1004515 after 30 years",
      );
      Vitest.expect(
        result(state, "savings").variables.map(({ name, type }) => [name, type]),
      ).toEqual([
        ["pot", "double"],
        ["years", "vector<double>"],
      ]);
    } finally {
      await close();
    }
  });

  Vitest.it("keep pointers, virtual objects and callables across an edit", async () => {
    const { notebook, close } = await start({
      shapes: `struct Shape { virtual double area() const = 0; virtual ~Shape() = default; };
struct Square : Shape { double s; Square(double s) : s(s) {} double area() const override { return s * s; } };
vector<unique_ptr<Shape>> shapes;
shapes.push_back(make_unique<Square>(3));
map<string, int> ages = {{"ada", 36}};
int* age = &ages["ada"];
function<int(int)> add = [n = 100](int x) { return x + n; };
int born = 0;
println("made");`,
      look: "shapes[0]->area() + *age + add(5)",
    });

    try {
      await notebook.run("shapes", "look");
      Vitest.expect(result(await notebook.state(), "look").output?.data).toBe("150");
      const made = result(await notebook.state(), "shapes").execution?.id;
      const before = Compiler.compiled();

      await notebook.replace(
        "look",
        'function<int(int)> twice = [](int x) { return 2 * x; };\ncout << "late";\ntwice(shapes[0]->area()) + *age + add(5)',
      );
      await notebook.run("look");
      const state = await notebook.state();

      Vitest.expect(result(state, "look").output?.data).toBe("159");
      Vitest.expect(result(state, "look").console).toBe("late");
      Vitest.expect(result(state, "shapes").execution?.id).toBe(made);
      // The analysis of the edit and its run share one build.
      Vitest.expect(Compiler.compiled() - before).toBe(1);
    } finally {
      await close();
    }
  });
});
