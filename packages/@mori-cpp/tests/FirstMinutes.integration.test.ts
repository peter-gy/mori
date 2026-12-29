/** What a C++ programmer tries in the first ten minutes, each in a notebook of its own. */
import * as Vitest from "@effect/vitest";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

interface Expected {
  readonly output?: string;
  readonly console?: string;
  /** The error's name unless it did not compile, its message, and its line, from one. */
  readonly error?: readonly [name: string | null, message: RegExp, line?: number];
}

const cases = {
  "a class with a destructor that prints": [
    'struct Loud { ~Loud() { println("gone"); } };\n{ Loud loud; println("here"); }',
    { console: "here\ngone\n" },
  ],
  "a template with a concept": [
    "template <integral T> T twice(T x) { return x + x; }\ntwice(21)",
    { output: "42" },
  ],
  "a static local": [
    "int next() { static int n = 0; return ++n; }\nnext() + next()",
    { output: "3" },
  ],
  ranges: [
    "vector<int> even;\nfor (int x : views::iota(1, 9) | views::filter([](int x) { return x % 2 == 0; })) even.push_back(x);\neven",
    { output: "{2, 4, 6, 8}" },
  ],
  "an exception that is caught": [
    'try { throw runtime_error("boom"); } catch (const exception& e) { cout << e.what(); }',
    { console: "boom" },
  ],
  "an exception that is not": [
    'cout << "before";\nthrow runtime_error("boom");',
    { console: "before", error: ["runtime_error", /^boom$/] },
  ],
  "an exception of the library": [
    "vector<int> v = {1};\nv.at(5)",
    { error: ["out_of_range", /which is 5/] },
  ],
  "a null pointer": [
    "int* p = nullptr;\n*p",
    { error: ["Runtime error", /null pointer to int/, 2] },
  ],
  "an index past the end": [
    "vector<int> v = {1};\nv[7] = 3;",
    { error: ["Runtime error", /Index 7 is outside this vector<int>/, 2] },
  ],
  "memory that is not there": [
    "vector<int> v = {1};\nv.data()[1'000'000'000]",
    { error: ["Invalid memory access", /memory/] },
  ],
  "a missing return": [
    "int f(int n) { if (n > 5) return 1; }\nf(1)",
    { error: ["Runtime error", /ended without returning/, 1] },
  ],
  "endless recursion": [
    "int down(int n) { return down(n + 1) + 1; }\ndown(0)",
    { error: ["Stack overflow", /recursion/] },
  ],
  "a loop of a hundred million steps": [
    "unsigned x = 1;\nfor (int i = 0; i < 100'000'000; i++) x = x * 1664525 + 1013904223;\nx != 0",
    { output: "true" },
  ],
  "more memory than there is": [
    "vector<double> big(1'000'000'000);\nbig.size()",
    { error: ["Out of memory", /2 GiB/] },
  ],
  "input that nobody types": ["int n = 3;\ncin >> n;\ncin.eof()", { output: "true" }],
  exit: ["exit(1);", { error: ["Exit", /exit\(1\)/] }],
  "a program with a main": [
    "#include <bits/stdc++.h>\nusing namespace std;\nint twice(int n) { return n * 2; }\nint main() {\n  cout << twice(21);\n  return 0;\n}",
    { console: "42" },
  ],
  "a main that ends by itself": [
    'int main(int argc, char** argv) { cout << argc << " " << argv[0]; }',
    { console: "1 notebook" },
  ],
  "a main that fails": [
    'int main() { cout << "so far"; return 3; }',
    { console: "so far", error: ["Exit", /^main returned 3$/] },
  ],
  "printf, whose value nobody wants": [
    String.raw`printf("%d\n", 42);`,
    { console: "42\n" },
  ],
  "puts without a semicolon": ['puts("hi")', { console: "hi\n" }],
  "a failed assertion": [
    "int check(int n) {\n  assert(n > 0);\n  return n;\n}\ncheck(0)",
    { error: ["Runtime error", /^Assertion failed: n > 0$/, 2] },
  ],
  "a second thread": [
    "thread t([] {});",
    {
      error: [
        "system_error",
        /^A notebook has one thread, and this would start another$/,
      ],
    },
  ],
  "an object of the library": [
    "auto f = async(launch::deferred, [] { return 4; });\nf",
    {},
  ],
  "a call to the system": [
    'int x = 1;\nsystem("ls");',
    { error: [null, /cannot call system/, 2] },
  ],
  "a header in a cell": [
    '#include <regex>\nregex_match("aab", regex("a+b"))',
    { output: "true" },
  ],
  "text beyond ASCII": [
    'string s = "Grüße 🎉";\nprint("{}", s);\ns',
    { console: "Grüße 🎉", output: "Grüße 🎉" },
  ],
  "a name that does not exist": [
    "int y = nope + 1;",
    { error: [null, /undeclared identifier 'nope'/, 1] },
  ],
  "a live value as JavaScript declares it": [
    "auto g = mori::live(2.0);",
    { error: [null, /undeclared identifier 'mori'.*slider\(label, min, max/, 1] },
  ],
  "a change of another cell's variable": [
    "kept.push_back(4);",
    { error: [null, /Another cell defines kept/, 1] },
  ],
  "a wrong use of another cell's variable": [
    "2.0 * word",
    { error: [null, /^Invalid operands .* to binary 'operator\*'$/, 1] },
  ],
  "a bracket that is not closed": [
    "int f() { return 1;",
    { error: [null, /\{ is not closed/, 1] },
  ],
} satisfies Readonly<Record<string, readonly [code: string, expected: Expected]>>;
const all: ReadonlyArray<readonly [string, readonly [string, Expected]]> =
  Object.entries(cases);

Vitest.describe.concurrent("the first ten minutes", () => {
  const file = cellFile("//");
  const served = open(
    implementation,
    Object.fromEntries(
      all.map(([, [tried]], at) => [
        `${at}.cpp`,
        file({
          base: 'vector<int> kept = {1, 2, 3};\nstring word = "abc";',
          tried,
          after: "kept.size()",
        }),
      ]),
    ),
  );

  Vitest.afterAll(async () => (await served).close());

  Vitest.it.each(all.map(([name, [, expected]], at) => [name, expected, at] as const))(
    "%s",
    async (_name, expected, at) => {
      const notebook = await (await served).notebook(`${at}.cpp`);

      await notebook.start();
      await notebook.run("base", "tried", "after");
      const state = await notebook.state();
      const { outcome, output, console } = result(state, "tried");

      if (expected.error === undefined) {
        Vitest.expect(outcome).toEqual({ kind: "succeeded" });
      } else {
        const [errorName, message, line] = expected.error;

        Vitest.expect(outcome).toMatchObject({
          kind: "failed",
          error: { message: Vitest.expect.stringMatching(message) },
        });
        if (errorName !== null) {
          Vitest.expect(outcome).toMatchObject({ error: { name: errorName } });
        }
        if (line !== undefined) {
          Vitest.expect(outcome).toMatchObject({
            error: { range: { start: { line: line - 1 } } },
          });
        }
      }
      if (expected.output !== undefined) {
        Vitest.expect(output?.data).toBe(expected.output);
      }
      Vitest.expect(console).toBe(expected.console ?? "");
      // Whatever the cell did, the values of the others are as they were.
      Vitest.expect(result(state, "after").output?.data).toBe("3");
    },
  );
});
