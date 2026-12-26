/** Whatever happens to the cells around it, what a cell made goes on working. */
import * as Vitest from "@effect/vitest";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";
import { random, snippets } from "./snippets.ts";

const made = `struct Shape { virtual double area() const = 0; virtual ~Shape() = default; };
struct Square : Shape { double s; Square(double s) : s(s) {} double area() const override { return s * s; } };
struct Circle : Shape { double r; Circle(double r) : r(r) {} double area() const override { return 3 * r * r; } };
struct Failure : runtime_error { int code; Failure(int code) : runtime_error("failed"), code(code) {} };
vector<unique_ptr<Shape>> shapes_made; shapes_made.push_back(make_unique<Square>(3)); shapes_made.push_back(make_unique<Circle>(2));
int triple(int x) { return 3 * x; }
int (*pointer)(int) = triple; vector<int (*)(int)> pointers = {+[](int x) { return x + 7; }, triple};
function<int(int)> adds = [n = 100](int x) { return x + n; };
int counted() { static int n = 0; return ++n; }
map<string, int> ages = {{"ada", 36}, {"a name too long for a small string", 41}}; int* age = &ages["ada"];
exception_ptr kept_error; try { throw Failure(5); } catch (...) { kept_error = current_exception(); }
any anything = string("still here"); shared_ptr<int> shared = make_shared<int>(8); weak_ptr<int> weak = shared;
double (Shape::*member)() const = &Shape::area; const char* words = "a constant";
ostringstream stream_made; stream_made << "in a stream";
void rethrows() { rethrow_exception(kept_error); }`;
const look = `string all;
for (auto& s : shapes_made) all += format("{} ", (s.get()->*member)());
int code = 0; try { rethrows(); } catch (const Failure& f) { code = f.code; }
all += format("{} {} {} {} {} {} {} {} {} {}", pointer(5), pointers[0](5), pointers[1](5), adds(5), *age, code, any_cast<string>(anything), *weak.lock(), words, stream_made.str());
counted();
all`;
const expected = "9 12 15 12 15 105 36 5 still here 8 a constant in a stream";

Vitest.it.each([1, 2, 3])("survives edits around it, seed %i", async (seed) => {
  const next = random(seed);
  const pick = () => snippets[next(snippets.length)] ?? "";
  const slots = ["a", "b", "c", "d"];
  const served = await open(implementation, {
    "notebook.cpp": cellFile("//")({ a: "1", b: "2", made, look: "0", c: "3", d: "4" }),
  });

  try {
    const notebook = await served.notebook("notebook.cpp");

    await notebook.start();
    await notebook.run("made");
    const first = result(await notebook.state(), "made").execution?.id;

    for (let turn = 0; turn < 12; turn++) {
      const slot = slots[next(slots.length)] ?? "a";
      const code = pick();
      const holders = await Promise.all(
        slots.map(async (id) =>
          (await notebook.state()).cells.find((cell) => cell.id === id),
        ),
      );

      // Two cells with the same names would stop each other, which is another matter.
      if (holders.some((cell) => cell?.code === code)) {
        continue;
      }
      await notebook.replace(slot, code);
      await notebook.replace("look", `${look} // ${turn}`);
      await notebook.run(slot, "look");
      const state = await notebook.state();

      Vitest.expect([code, result(state, slot).outcome]).toMatchObject([
        code,
        { kind: "succeeded" },
      ]);
      Vitest.expect(
        result(state, "look").output?.data ?? result(state, "look").outcome,
      ).toBe(expected);
      Vitest.expect(result(state, "made").execution?.id).toBe(first);
    }
  } finally {
    await served.close();
  }
});

/** Cells that mention `side` where the compiler sees no use of it. */
const mentions = {
  macro: "#define wider(x) ((x) + side)",
  template: "template <class T> T longer(T x) { return x + side; }",
  excluded: "#if 0\nint never = side;\n#endif\nint always = 1;",
  namesake: "enum class Part { top, side };",
};

Vitest.it("runs again once a cell that only its text mentions is mended", async () => {
  const served = await open(implementation, {
    "mended.cpp": cellFile("//")({
      size: "int size = 2;",
      side: "int side = size;",
      ...mentions,
    }),
  });

  try {
    const notebook = await served.notebook("mended.cpp");
    const ids = Object.keys(mentions);
    const outcomes = async () => {
      const state = await notebook.state();

      return Object.fromEntries(ids.map((id) => [id, result(state, id).outcome?.kind]));
    };
    const all = (kind: string) => Object.fromEntries(ids.map((id) => [id, kind]));

    await notebook.start();
    await notebook.run("size", "side", ...ids);
    Vitest.expect(await outcomes()).toEqual(all("succeeded"));
    await notebook.replace("size", "int size = ;");
    await notebook.run("size", "side", ...ids);
    Vitest.expect(await outcomes()).toEqual(all("skipped"));
    await notebook.replace("size", "int size = 3;");
    await notebook.run("size");
    Vitest.expect(await outcomes()).toEqual(all("succeeded"));
  } finally {
    await served.close();
  }
});
