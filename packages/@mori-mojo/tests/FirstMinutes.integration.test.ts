/** What people type into a Mojo cell first, with what the cell shows them. */
import * as Vitest from "@effect/vitest";
import { cellFile, installed, open, result } from "@mori/core/testing/Served";
import type { State } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

interface Expected {
  /** What the cell shows, which is nothing unless a case says so. */
  readonly output?: string | RegExp;
  readonly console?: string;
  /** The type and the preview of the variables that a case is about. */
  readonly variables?: Readonly<Record<string, string>>;
  /** The error's name unless it did not compile, its message, and its line, from one. */
  readonly error?: readonly [name: string | null, message: RegExp, line: number | null];
}

type Cases = Readonly<Record<string, readonly [code: string, expected: Expected]>>;

/** The cells that every case can read. */
const shared = {
  numbers: "var total = 3\nvar words: List[Int] = [3, 1, 2]",
  point:
    "@fieldwise_init\nstruct Point(Copyable, Movable):\n    var x: Int\n    var y: Float64\nvar corner = Point(1, 2.5)",
  risky:
    'def risky(n: Int) raises -> Int:\n    if n > 1:\n        raise Error("too big")\n    return n',
  python: "from std.python import Python",
  speed: "var speed = mori.live(2.0, min=0.0, max=5.0, step=0.5)",
  loud: "var loud = mori.live(True)",
  who: 'var who = mori.live("world")',
};

const readsOnly = (name: string) =>
  new RegExp(
    `^Another cell defines ${name}, so this one can only read it\\. Change it there, or change a copy, such as ${name}\\.copy\\(\\)$`,
  );

const shown = {
  "a whole number": ["40 + 2", { output: "42" }],
  "a fraction": ["7 / 2", { output: "3.5" }],
  "a fraction of 32 bits": ["Float32(0.1)", { output: "0.1" }],
  text: ['String("hi ") + "there"', { output: "hi there" }],
  "a Bool": ["3 > 2", { output: "True" }],
  "a list": ["[1.5, 2.0]", { output: "[1.5, 2.0]" }],
  "a list of texts": ['["a", "b"]', { output: "[a, b]" }],
  "a dictionary": ['{"ann": 30, "bob": 25}', { output: "{ann: 30, bob: 25}" }],
  "the entries of a dictionary": [
    'var ages = {"ann": 30, "bob": 25}\nages.items()',
    { output: "[ann: 30, bob: 25]" },
  ],
  "a set": ["{1, 2, 2}", { output: "{1, 2}" }],
  "a tuple": ['(1, "a", True)', { output: "(1, a, True)" }],
  "an Optional with a value": ["Optional[Int](3)", { output: "3" }],
  "an Optional without one": ["Optional[Int]()", { output: "None" }],
  "a range": ["range(5)", { output: "[0, 1, 2, 3, 4]" }],
  "a struct": ["corner", { output: "Point(x=1, y=2.5)" }],
  "a struct without a name": ["Point(3, 4.5)", { output: "Point(x=3, y=4.5)" }],
  "a struct that is Writable": [
    '@fieldwise_init\nstruct Money(Copyable, Movable, Writable):\n    var cents: Int\n    def write_to(self, mut writer: Some[Writer]):\n        writer.write("$", self.cents // 100)\nMoney(250)',
    { output: "$2" },
  ],
  "a list of structs": [
    "[Point(1, 2.0), Point(3, 4.5)]",
    { output: /<th[^>]*>x<.*<th[^>]*>y<.*>4\.5</s },
  ],
  "a dictionary of structs": [
    'var places = {"a": Point(1, 2.5)}\nplaces',
    {
      output: "{a: Point(x=1, y=2.5)}",
      variables: { places: "Dict[String, Point] = {a: Point(x=1, y=2.5)}" },
    },
  ],
  "a set of structs": [
    "@fieldwise_init\nstruct Key(Copyable, Movable, KeyElement):\n    var id: Int\nvar keys = {Key(1)}\nkeys",
    { output: "{Key(id=1)}", variables: { keys: "Set[Key] = {Key(id=1)}" } },
  ],
  "an Optional struct": [
    "var maybe = Optional(Point(1, 2.5))\nmaybe",
    {
      output: "Point(x=1, y=2.5)",
      variables: { maybe: "Optional[Point] = Point(x=1, y=2.5)" },
    },
  ],
  "a tuple with a struct": [
    'var mixed = (1, "a", Point(1, 2.5))\nmixed',
    {
      output: "(1, a, Point(x=1, y=2.5))",
      variables: {
        mixed: "Tuple[Int, String, Point] = (1, a, Point(x=1, y=2.5))",
      },
    },
  ],
  "lists and tuples in a dictionary": [
    "var nested = {(1, 2): [(3, Point(1, 2.5))]}\nnested",
    {
      output: "{(1, 2): [(3, Point(x=1, y=2.5))]}",
      variables: {
        nested:
          "Dict[Tuple[Int, Int], Array[Tuple[Int, Point], 1]] = {(1, 2): [(3, Point(x=1, y=2.5))]}",
      },
    },
  ],
  "the types of other variables": [
    'from std.utils import Variant\nvar numbers = {1, 2}\nvar part = slice(1, 3)\nvar reals = SIMD[DType.float32, 2](1, 2)\nvar act = risky\nvar steps5 = range(3)\nvar pairs = enumerate([1, 2])\nvar either = Variant[Int, String](1)\nvar said = String(t"{total} words")\nvar mine = Python.evaluate("[1]")',
    {
      variables: {
        numbers: "Set[Int] = {1, 2}",
        part: "Slice = Slice(1, 3, None)",
        reals: "SIMD[DType.float32, 2] = [1.0, 2.0]",
        act: "function = <function>",
        steps5: "range = [0, 1, 2]",
        pairs: "object = <object>",
        either: "Variant = 1",
        said: "String = 3 words",
        mine: "PythonObject = [1]",
      },
    },
  ],
  "a function without a call": ["risky", { output: "<function>" }],
  None: ["None", {}],
  "a method that returns nothing": [
    "var more: List[Int] = [1]\nmore.append(3)",
    { variables: { more: "List[Int] = [1, 3]" } },
  ],
  "a function that returns nothing": [
    "var sorted = words.copy()\nsort(sorted)",
    { variables: { sorted: "List[Int] = [1, 2, 3]" } },
  ],
  "a call of the cell's own function that returns nothing": [
    'def shout():\n    print("hey")\nshout()',
    { console: "hey\n" },
  ],
  "an assignment": ["var five = 5", { variables: { five: "Int = 5" } }],
  "a print": ['print("hi", 2, True)', { console: "hi 2 True\n" }],
  "a print of what looks like a place in a file": [
    'print("At noon.mojo:1:2: tea")',
    { console: "At noon.mojo:1:2: tea\n" },
  ],
  "a print before a value": ['print("hi")\n7', { console: "hi\n", output: "7" }],
  "an expression over several lines": ["(\n    1\n    + 2\n)", { output: "3" }],
  "a comment after the value": ["42  # the answer\n# more", { output: "42" }],
  "a blank line after the value": ["42\n\n", { output: "42" }],
  "two statements on one line": ["var one = 1; one + 1", { output: "2" }],
  "an assert that holds": ['assert 2 > 1, "nope"', {}],
  "only a comment": ["# nothing yet", {}],
  "a function that raises, when it does not": ["risky(1)", { output: "1" }],
  "an error that is not caught": [
    'print("before")\nrisky(5)',
    { console: "before\n", error: ["Error", /^too big$/, null] },
  ],
  "a key that is not there": [
    'var few = {"ann": 30}\nfew["zed"]',
    { error: ["DictKeyError", /^The dictionary has no such key$/, null] },
  ],
  "an assertion of the testing module": [
    "from std.testing import assert_equal\nassert_equal(1, 2)",
    { error: ["AssertionError", /left: 1\s+right: 2/, 2] },
  ],
  "a SIMD value": [
    "var lanes = SIMD[DType.int32, 4](1, 2, 3, 4)\nlanes * 2",
    { output: "[2, 4, 6, 8]" },
  ],
  "a slice": ["words[1:3]", { output: "[1, 2]" }],
  "a method of text": ['"hello".upper()', { output: "HELLO" }],
  "a text in parts": ['"a,b,c".split(",")', { output: "[a, b, c]" }],
  "a text with values in it": ['t"{total} words"', { output: "3 words" }],
  "a comprehension": [
    "[x * x for x in range(6) if x % 2 == 0]",
    { output: "[0, 4, 16]" },
  ],
  "a for loop": ["for i in range(2):\n    print(i)", { console: "0\n1\n" }],
  "a while loop": [
    "var steps = 0\nwhile steps < 3:\n    steps += 1\nsteps",
    { output: "3" },
  ],
  "a standard module": ["from std.math import sqrt\nsqrt(16.0)", { output: "4.0" }],
  "a Python module": ['Python.import_module("math").sqrt(16)', { output: "4.0" }],
  "a Python call that returns nothing": ['Python.evaluate("[1]").append(2)', {}],
  "a Python module that is not installed": [
    'Python.import_module("no_such_module")',
    { error: ["Error", /^No module named 'no_such_module'$/, null] },
  ],
  "a live number": ["speed * 2", { output: "4.0" }],
  "a live toggle": ['"on" if loud else "off"', { output: "on" }],
  "a live text": ['"hello " + who', { output: "hello world" }],
} satisfies Cases;

const mistakes = {
  "a misspelt name": [
    "var next = totl + 1",
    { error: [null, /^Use of unknown declaration 'totl'/, 1] },
  ],
  "a wrong type": [
    'var wrong: Int = "three"',
    { error: [null, /^Cannot implicitly convert .* to 'Int'$/, 1] },
  ],
  "a missing var": ["fresh = 5", { error: [null, /add 'var' to declare/, 1] }],
  "a missing colon": [
    "if total > 2\n    print(total)",
    { error: [null, /^Expected ':'/, 1] },
  ],
  "a bracket that is not closed": [
    "print(total",
    { error: [null, /^Unclosed '\('$/, 1] },
  ],
  "two values without an operator": [
    "total total",
    { error: [null, /^Expected the end of the expression here$/, 1] },
  ],
  "an f-string": [
    'print(f"{total}")',
    { error: [null, /no f-strings. Write t"…"/, 1] },
  ],
  "an f-string in an assignment": [
    'var label = f"{total}"',
    { error: [null, /no f-strings. Write t"…"/, 1] },
  ],
  "a type instead of a value": [
    "List[Int]",
    { error: [null, /^List\[Int\] is a type, which has no value to show$/, 1] },
  ],
  "a method without a call": [
    'var name = String("ann")\nname.upper',
    {
      error: [
        null,
        /^This function is not called, so there is no value to show\. Add \(\)$/,
        2,
      ],
    },
  ],
  "a list of different types": [
    '[1, "a"]',
    { error: [null, /^Mojo finds no type that fits all of this list\./, 1] },
  ],
  "an index from the end": ["words[-1]", { error: [null, /^Negative index/, 1] }],
  "an addition to another cell's variable": [
    "total += 1",
    { error: [null, readsOnly("total"), 1] },
  ],
  "another value for another cell's variable": [
    "total = 9",
    { error: [null, readsOnly("total"), 1] },
  ],
  "an item appended to another cell's list": [
    "words.append(4)",
    { error: [null, readsOnly("words"), 1] },
  ],
  "an item replaced in another cell's list": [
    "words[0] = 9",
    { error: [null, readsOnly("words"), 1] },
  ],
  "another cell's list sorted in place": [
    "sort(words)",
    { error: [null, readsOnly("words"), 1] },
  ],
  "a change of an argument that has the name of another cell's variable": [
    "def bump(total: Int) -> Int:\n    total += 1\n    return total",
    { error: [null, /^This function can only read its argument total\. Write mut/, 2] },
  ],
  "an item appended to an argument": [
    "def add(items: List[Int]):\n    items.append(total)",
    { error: [null, /^This function can only read its argument items\. Write mut/, 2] },
  ],
  "a change of a field in a method": [
    "struct Counter:\n    var total: Int\n    def __init__(out self):\n        self.total = 0\n    def up(self):\n        self.total += 1",
    { error: [null, /^This method can only read self\. Write mut self/, 6] },
  ],
  "a change of a loop variable": [
    "for total in words:\n    total += 1",
    { error: [null, /^Expression must be mutable/, 2] },
  ],
  "an item appended to a list literal": [
    "var fixed = [1]\nfixed.append(3)",
    {
      error: [
        null,
        /^A list literal makes an Array, .* Declare a List, as in var fixed: List\[Int\] = \[\.\.\.\]$/,
        2,
      ],
    },
  ],
  "a field of another cell's struct": [
    "corner.x = 9",
    { error: [null, readsOnly("corner"), 1] },
  ],
} satisfies Cases;

// Each ends the program, so each has a notebook of its own.
const endings = {
  "an index past the end": [
    'print("so far")\nwords[10]',
    {
      console:
        "so far\nAssert Error: index 10 is out of bounds, valid range is 0 to 2\n",
      error: [
        null,
        /^Line 2: index 10 is out of bounds, valid range is 0 to 2\nThe program ended, so the values of all cells are gone$/,
        null,
      ],
    },
  ],
  "a false assert": [
    'var checked = 1\nassert checked > 2, "nope"',
    {
      console: "Assert Error: nope\n",
      error: [
        null,
        /^Line 2: nope\nThe program ended, so the values of all cells are gone$/,
        null,
      ],
    },
  ],
  exit: [
    "from std.sys import exit\nexit(3)",
    {
      error: [
        null,
        /^The program ended with exit code 3, so the values of all cells are gone$/,
        null,
      ],
    },
  ],
} satisfies Cases;

/** What only the engine or the compiler knows: generated names, types, places, addresses. */
const internal =
  /__|mori_|\{\}|kgen|MLIR|<value>|<unprintable>|\bstd\.|0x[\da-f]+|\/\S*\.mojo\b|\/tmp|\/var\//;

const documents = { shown, mistakes } satisfies Record<string, Cases>;
const file = cellFile("#");
const cellId = (at: number) => `case${at}`;
const codes = (cases: Cases) =>
  Object.fromEntries(Object.values(cases).map(([code], at) => [cellId(at), code]));
const rows = (cases: Cases) =>
  Object.entries(cases).map(
    ([name, [, expected]], at) => [name, expected, at] as const,
  );

function check(state: State, id: string, expected: Expected) {
  const { outcome, output, console, variables } = result(state, id);

  if (expected.error === undefined) {
    Vitest.expect(outcome).toEqual({ kind: "succeeded" });
  } else {
    const [name, message, line] = expected.error;

    Vitest.expect(outcome).toMatchObject({
      kind: "failed",
      error: {
        name,
        message: Vitest.expect.stringMatching(message),
        range: line === null ? null : { start: { line: line - 1 } },
      },
    });
  }
  if (typeof expected.output === "object") {
    Vitest.expect(output?.data).toMatch(expected.output);
  } else {
    Vitest.expect(output?.data).toBe(expected.output);
  }
  Vitest.expect(console).toBe(expected.console ?? "");
  Vitest.expect(
    Object.fromEntries(
      variables.map(({ name, type, preview }) => [name, `${type} = ${preview}`]),
    ),
  ).toMatchObject(expected.variables ?? {});
  Vitest.expect(
    JSON.stringify([
      outcome,
      output,
      console,
      variables.map(({ name, type, preview }) => [name, type, preview]),
    ]),
  ).not.toMatch(internal);
}

Vitest.describe.skipIf(!installed(implementation))("the first ten minutes", () => {
  const served = Promise.withResolvers<Awaited<ReturnType<typeof open>>>();

  Vitest.beforeAll(async () => {
    served.resolve(
      await open(implementation, {
        "shown.mojo": file({ ...shared, ...codes(shown) }),
        "mistakes.mojo": file({ ...shared, ...codes(mistakes) }),
        ...Object.fromEntries(
          Object.values(endings).map(([tried], at) => [
            `ending${at}.mojo`,
            file({ ...shared, tried }),
          ]),
        ),
      }),
    );
  });
  Vitest.afterAll(async () => (await served.promise).close());

  /** Runs every cell of a document, and reads what they show. */
  const ran = async (path: string, cells: ReadonlyArray<string>) => {
    const notebook = await (await served.promise).notebook(path);

    await notebook.start();
    await notebook.run(...Object.keys(shared), ...cells);

    return notebook.state();
  };

  for (const [name, cases] of Object.entries(documents)) {
    Vitest.describe(name, () => {
      let state: State;

      Vitest.beforeAll(async () => {
        state = await ran(`${name}.mojo`, Object.keys(codes(cases)));
      });
      Vitest.it.each(rows(cases))("%s", (_name, expected, at) => {
        check(state, cellId(at), expected);
      });
    });
  }

  Vitest.it.each(rows(endings))("%s", async (_name, expected, at) => {
    check(await ran(`ending${at}.mojo`, ["tried"]), "tried", expected);
  });
});
