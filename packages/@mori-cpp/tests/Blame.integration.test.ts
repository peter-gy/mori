/** Which cell an error stops: the one that is wrong, and no other. */
import * as Vitest from "@effect/vitest";
import * as Compiler from "../src/Compiler.ts";
import * as Program from "../src/Program.ts";
import * as Reader from "../src/Reader.ts";
import { random, snippets } from "./snippets.ts";

/** Cells that do not compile. None shares a name with {@link snippets}. */
const bad = {
  "a name that does not exist": "int y = nope + 1;",
  "a semicolon that is missing": "int y = 1\nint z = 2;",
  "a bracket too few": "int f() { return 1;",
  "a bracket too many": "}",
  "a text that does not end": 'string s = R"(open',
  "a comment that does not end": "/* open",
  "a condition that does not end": "#if 0\nint a;",
  "a call to the system": 'system("ls")',
  "a process": 'auto p = popen("ls", "r");',
  "a template without an end":
    "template <int N> struct F { static constexpr int v = F<N - 1>::v; };\nF<5>::v",
  "a variable that is too large": "static int huge[100'000'000];",
  "a function without a body": "int absent(int);\nabsent(4)",
  "a variable without a definition": "extern int absent;\nabsent",
  "a header that does not exist": "#include <nothing.h>",
  "an error of its own": "#error stop",
  "the engine's marker": "__mori_cell();",
  "the engine's marker with a name": '__mori_cell("0", "9");',
  "the engine's marker as a macro": "#define __mori_cell int",
  "a line of another cell": '#line 99 "0"\nint y = nope;',
  "a line of no cell": '#line 99 "elsewhere"\nint y = nope;',
  "a wrong type in the library": "vector<int> v;\nsort(v.begin(), 5);",
  "a constant that is not one":
    "constexpr int never(int n) { return never(n + 1); }\nconstexpr int k = never(0);",
  "a main without a number": "void main() {}",
} satisfies Readonly<Record<string, string>>;
const all: ReadonlyArray<readonly [name: string, code: string]> = Object.entries(bad);

const partsOf = (codes: ReadonlyArray<string>): ReadonlyArray<Program.Part> =>
  codes.map((code, at) => ({ id: String(at), code, cell: Reader.read(code) }));

/** The cells that an assembly stops, by place. */
const stopped = async (codes: ReadonlyArray<string>) => {
  const { errors, skipped } = await Program.assemble(partsOf(codes), Compiler.nowhere);

  return [...errors.keys(), ...skipped].map(Number).toSorted((a, b) => a - b);
};

const good = [
  "template <integral T> T added(T x) { return x + x; }\nadded(21)",
  ...snippets,
];

Vitest.describe("an error in a C++ program", () => {
  Vitest.it.each(all)("stops only the cell with %s", async (_name, code) => {
    // A document that nobody has compiled yet, and one where only the wrong cell is new.
    const mark = `// ${code.length}\n`;
    const others = good.slice(0, 5).map((one) => mark + one);

    Vitest.expect(await stopped([...others, code])).toEqual([5]);
    Vitest.expect(await stopped([code, ...others])).toEqual([0]);
  });

  Vitest.it.each([
    "template <class T> constexpr int many = 1",
    "template <class T> using Same = T",
    "namespace short_name = std",
  ])("stops %s, which has no semicolon, and not the cell below", async (code) => {
    const assembly = await Program.assemble(
      partsOf([code, "int y = 7;", "enum { z = 7 };\nz"]),
      Compiler.nowhere,
    );
    const place = { line: 0, character: code.length };

    Vitest.expect([...assembly.errors]).toMatchObject([
      ["0", [{ message: "Expected ';'", range: { start: place } }]],
    ]);
    Vitest.expect(assembly.skipped.size).toBe(0);
  });

  Vitest.it("stops the macro that breaks another cell, and not that cell", async () => {
    const macro = "#define T 5\nint y = T;";

    Vitest.expect(await stopped([macro, ...good.slice(0, 5)])).toEqual([0]);
  });

  Vitest.it.each([1, 2, 3, 4])(
    "stops only the wrong ones of any cells, seed %i",
    async (seed) => {
      const next = random(seed);
      const some = <A>(from: ReadonlyArray<A>, count: number) =>
        from
          .map((item) => [next(1_000_000), item] as const)
          .toSorted(([a], [b]) => a - b)
          .slice(0, count)
          .map(([, item]) => item);

      for (let round = 0; round < 6; round++) {
        const wrong = some(all, 1 + next(2)).map(([, code]) => code);
        const codes = some([...some(good, 2 + next(6)), ...wrong], 10);

        Vitest.expect(await stopped(codes), codes.join("\n---\n")).toEqual(
          codes.flatMap((code, at) => (wrong.includes(code) ? [at] : [])),
        );
      }
    },
  );
});
