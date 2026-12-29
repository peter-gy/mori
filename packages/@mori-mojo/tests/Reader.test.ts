import * as Document from "@mori/core/Document";
import * as Graph from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import { describe, expect, it } from "@effect/vitest";
import * as Reader from "../src/Reader.ts";

/** Builtin identifiers filtered only when checking non-builtin free reads in tests. */
const BUILTINS = new Set([
  "Array",
  "Bool",
  "Copyable",
  "DType",
  "Deinitable",
  "Float64",
  "Int",
  "List",
  "SIMD",
  "String",
  "Writable",
  "conforms_to",
  "fieldwise_init",
  "len",
  "print",
  "range",
]);

const sorted = (xs: ReadonlyArray<string>) => [...new Set(xs)].sort();
const userReads = (xs: ReadonlyArray<string>) =>
  sorted(xs.filter((name) => !BUILTINS.has(name)));

const analyzeDoc = (cells: Readonly<Record<string, string>>, spool = false) =>
  Graph.analyze(
    Document.make({
      notebookId: Protocol.Schemas.NotebookId.make("n1"),
      cells: Object.entries(cells).map(([id, code]) => ({
        id: Protocol.Schemas.CellId.make(id),
        code,
      })),
    }),
    Reader.read,
    {
      source: "mojo",
      spool,
      transfer: "mori.load",
      provided: () => false,
      isPrivate: (name) => name.startsWith("_"),
    },
  );

describe("Mojo Reader.read", () => {
  const adversarial: ReadonlyArray<{
    readonly name: string;
    readonly code: string;
    readonly defs: ReadonlyArray<string>;
    readonly reads: ReadonlyArray<string>;
    readonly expectError?: boolean;
  }> = [
    {
      name: "parameter shadows external name",
      code: "def f(x: Int) -> Int:\n    return x + ext_a",
      defs: ["f"],
      reads: ["ext_a"],
    },
    {
      name: "local var evaluates rhs before binding lhs",
      code: "def f() -> Int:\n    var x = x + 1\n    return x",
      defs: ["f"],
      reads: ["x"],
    },
    {
      name: "list comprehension scopes loop variable",
      code: "var out = [x * factor for x in items if x > limit]",
      defs: ["out"],
      reads: ["factor", "items", "limit"],
    },
    {
      name: "nested comprehension scopes both clauses",
      code: "var flat = [y + bias for x in rows for y in x]",
      defs: ["flat"],
      reads: ["bias", "rows"],
    },
    {
      name: "dict comprehension scopes unpacked targets",
      code: "var m = {k: v + off for k, v in pairs}",
      defs: ["m"],
      reads: ["off", "pairs"],
    },
    {
      name: "nested closure with capture list",
      code: "def outer(a: Int) -> Int:\n    def inner(b: Int) {var} -> Int:\n        return a + b + captured_ext\n    return inner(a)",
      defs: ["outer"],
      reads: ["captured_ext"],
    },
    {
      name: "typed lambda with capture list",
      code: "var fn_val = lambda (x: Int) {var} -> Int: x + ext_bias",
      defs: ["fn_val"],
      reads: ["ext_bias"],
    },
    {
      name: "struct fields do not leak to top-level defs",
      code: "@fieldwise_init\nstruct Box(Copyable):\n    var x: Int\n    var y: Float64\nvar b = Box(1, ext_y)\nprint(b.x, b.y)",
      defs: ["Box", "b"],
      reads: ["ext_y"],
    },
    {
      name: "attribute chains and keyword argument labels are skipped",
      code: "var r = obj.x.y(key=val_in, x=other_in)",
      defs: ["r"],
      reads: ["obj", "other_in", "val_in"],
    },
    {
      name: "t-string reads interpolations and ignores doubled braces",
      code: 'var msg = String(t"val={{literal}} {foo + 1} and {bar}!")',
      defs: ["msg"],
      reads: ["bar", "foo"],
    },
    {
      name: "comptime values and generic aliases",
      code: "comptime N = BASE + 1\ncomptime Vec[T: Copyable] = List[T]",
      defs: ["N", "Vec"],
      reads: ["BASE"],
    },
    {
      name: "generic function bracket parameters",
      code: "def scale[N: Int, T: Copyable](a: Array[T, N], k: T) -> Int:\n    return N + ext_n",
      defs: ["scale"],
      reads: ["ext_n"],
    },
    {
      name: "generic struct default parameter reads outer comptime",
      code: "struct Buf[T: Copyable & Deinitable, N: Int = DEFAULT_N]:\n    var data: Array[Self.T, Self.N]\n    def size(self) -> Int:\n        return Self.N",
      defs: ["Buf"],
      reads: ["DEFAULT_N"],
    },
    {
      name: "struct operator method reads outer constant",
      code: "@fieldwise_init\nstruct Num(Copyable):\n    var v: Int\n    def __add__(self, other: Self) -> Self:\n        return Self(self.v + other.v + offset)",
      defs: ["Num"],
      reads: ["offset"],
    },
    {
      name: "import and from-import aliases",
      code: "from std.math import sqrt as sq\nimport std.os as os_mod\nvar r = sq(inp_x)",
      defs: ["os_mod", "r", "sq"],
      reads: ["inp_x"],
    },
    {
      name: "for, with, and except bind local loop and handler names",
      code: "var total = 0\nfor item in seq:\n    total += item\nwith ctx_mgr() as h:\n    print(h)\ntry:\n    risky()\nexcept err:\n    print(err)",
      defs: ["total"],
      reads: ["ctx_mgr", "risky", "seq"],
    },
    {
      name: "tuple unpacking var binds all targets",
      code: "var a, b = make_pair(seed)\nvar c = a + b",
      defs: ["a", "b", "c"],
      reads: ["make_pair", "seed"],
    },
    {
      name: "leading-dot enum and comptime if block scope",
      code: "def pick(v: Float64) -> SIMD[.float64, 4]:\n    comptime if FLAG:\n        var inner_dt = DType.float64\n        print(inner_dt)\n    return SIMD[.float64, 4](v)\nvar x = pick(init_val)",
      defs: ["pick", "x"],
      reads: ["FLAG", "init_val"],
    },
    {
      name: "unclosed bracket reports error and recovers column-0 def",
      code: "var ok = good_in + 1\nvar broken = (bad_in +\ndef partial(p: Int):\n    return p + inside_in",
      defs: ["broken", "ok", "partial"],
      reads: ["bad_in", "good_in", "inside_in"],
      expectError: true,
    },
    {
      name: "imm and mut parameter conventions do not leak as reads",
      code: "def view(imm xs: List[Int], mut ys: List[Int]) -> Int:\n    return len(xs) + len(ys)",
      defs: ["view"],
      reads: [],
    },
    {
      name: "custom decorator expression is collected as a read",
      code: "@my_dec(DEC_ARG)\ndef f() -> Int:\n    return 1",
      defs: ["f"],
      reads: ["DEC_ARG", "my_dec"],
    },
    {
      name: "call-site bracket keyword arguments skip parameter labels",
      code: "var res = make_vec[N=SIZE, T=MyType](arg_v)",
      defs: ["res"],
      reads: ["MyType", "SIZE", "arg_v", "make_vec"],
    },
    {
      name: "if block var stays block-scoped",
      code: "var x = 1\nif cond:\n    var inner = x + ext_b\n    print(inner)",
      defs: ["x"],
      reads: ["cond", "ext_b"],
    },
    {
      name: "where clause on generic def",
      code: "def f[T: Copyable](x: T) -> T where conforms_to(T, Writable):\n    return x.copy()",
      defs: ["f"],
      reads: [],
    },
    {
      name: "python-style lambda",
      code: "var fn_p = lambda x, y: x + y + ext_z",
      defs: ["fn_p"],
      reads: ["ext_z"],
    },
    {
      name: "backtick identifier",
      code: "var `my var` = ext_val + 1",
      defs: ["my var"],
      reads: ["ext_val"],
    },
    {
      name: "top-level reassignment reads outer name without duplicating def",
      code: "var x = 1\nx = x + ext_d",
      defs: ["x"],
      reads: ["ext_d"],
    },
    {
      name: "comptime for loop scopes loop index",
      code: "def sum_n[N: Int]() -> Int:\n    var s = 0\n    comptime for i in range(N):\n        s += i + ext_c\n    return s",
      defs: ["sum_n"],
      reads: ["ext_c"],
    },
    {
      name: "mutually recursive declarations in one cell produce no external read",
      code: "def is_even(n: Int) -> Bool:\n    return True if n == 0 else is_odd(n - 1)\ndef is_odd(n: Int) -> Bool:\n    return False if n == 0 else is_even(n - 1)",
      defs: ["is_even", "is_odd"],
      reads: [],
    },
    {
      name: "one-line suite and semicolon-separated statements",
      code: "def f(x: Int) -> Int: var y = x + ext_k; return y\nvar a = 1; var b = a + ext_m",
      defs: ["a", "b", "f"],
      reads: ["ext_k", "ext_m"],
    },
    {
      name: "closure with unified read capture",
      code: "def outer(x: Int) -> Int:\n    def inner() unified {read} -> Int:\n        return x + ext_u\n    return inner()",
      defs: ["outer"],
      reads: ["ext_u"],
    },
    {
      name: "struct comptime member is visible inside struct body",
      code: "struct Ring:\n    comptime CAP = 8\n    def cap(self) -> Int:\n        return CAP + ext_cap",
      defs: ["Ring"],
      reads: ["ext_cap"],
    },
  ];

  for (const tc of adversarial) {
    it(tc.name, () => {
      const cell = Reader.read(tc.code);
      expect(sorted(cell.defs)).toEqual(sorted(tc.defs));
      expect(userReads(cell.reads)).toEqual(sorted(tc.reads));
      if (tc.expectError) {
        expect(cell.error).not.toBeNull();
      } else {
        expect(cell.error).toBeNull();
      }
    });
  }

  it("keeps no hardcoded builtin table so shadowed stdlib names still create edges", () => {
    const cell = Reader.read("var n: Int = len(items)\nprint(n)");
    expect(cell.reads).toContain("Int");
    expect(cell.reads).toContain("len");
    expect(cell.reads).toContain("print");
    expect(cell.reads).toContain("items");
  });

  it("records multi-line triple-quoted string interiors in rawLines and preserves endLine", () => {
    const code = ['var txt = """', "hello", "", "world", '"""', "print(txt)"].join(
      "\n",
    );
    const cell = Reader.read(code);
    expect(cell.error).toBeNull();
    expect(cell.defs).toEqual(["txt"]);
    expect(cell.statements).toHaveLength(2);
    expect(cell.statements[0]?.startLine).toBe(0);
    expect(cell.statements[0]?.endLine).toBe(4);
    expect(cell.statements[0]?.code).toBe('var txt = """\nhello\n\nworld\n"""');
    expect([...(cell.statements[0]?.rawLines ?? [])]).toEqual([1, 2, 3, 4]);
    expect([...(cell.statements[1]?.rawLines ?? [])]).toEqual([]);

    const tstr = Reader.read('var msg = t"""\nline1\n{x + 1}\nline3\n"""');
    expect(tstr.error).toBeNull();
    expect(tstr.reads).toEqual(["x"]);
    expect([...(tstr.statements[0]?.rawLines ?? [])]).toEqual([1, 2, 3, 4]);
  });

  it("omits moved top-level vars while keeping bitwise XOR, member moves, and reinitialized vars", () => {
    const moved = Reader.read("var a: List[Int] = [1, 2]\nvar n = consume(a^)");
    expect(moved.defs).toEqual(["n"]);
    expect(moved.varDefs).toEqual(["n"]);
    expect(moved.sites.has("a")).toBe(false);

    const xor = Reader.read("var a = 5\nvar b = a ^ 2\nvar c = a ^ (b + 1)");
    expect(xor.defs).toEqual(["a", "b", "c"]);
    expect(xor.varDefs).toEqual(["a", "b", "c"]);

    const memberMove = Reader.read("var a = 1\nvar z = consume(box.a^)");
    expect(memberMove.defs).toEqual(["a", "z"]);
    expect(memberMove.varDefs).toEqual(["a", "z"]);

    const reinit = Reader.read("var a: List[Int] = [1]\nconsume(a^)\na = [2]");
    expect(reinit.defs).toEqual(["a"]);
    expect(reinit.varDefs).toEqual(["a"]);
  });

  it("keeps underscore-prefixed names private to their cell", () => {
    const cell = Reader.read(
      "var _tmp = ext_x\ndef _helper() -> Int:\n    return _tmp\nvar out = _helper()",
    );
    expect(cell.defs).toEqual(["out"]);
    expect(cell.varDefs).toEqual(["out"]);
    expect(cell.declDefs).toEqual([]);
    expect(cell.sites.has("_tmp")).toBe(false);
    expect(cell.sites.has("_helper")).toBe(false);
    expect(userReads(cell.reads)).toEqual(["ext_x"]);
  });

  it("tells names from outside of the cell from arguments and locals at each place", () => {
    const code = [
      "total += 1",
      "def bump(total: Int):",
      "    total += 2",
      "    for i in total: i += 3",
      "    def inner():",
      "        var total = 1",
      "        total += 4",
      "for total in items:",
      "    total += 5",
      "box.total += 6",
      "print([total for total in items], total)",
    ].join("\n");
    const { uses } = Reader.read(code);
    const used = [...code.matchAll(/\btotal\b/g)].map(
      ({ index }) => uses.get(index) ?? "local",
    );

    expect(used).toEqual([
      "outside",
      "local",
      "argument",
      "argument",
      "local",
      "local",
      "local",
      "local",
      "local",
      "local",
      "local",
      "outside",
    ]);
  });

  it("classifies top-level ref bindings and wildcard imports", () => {
    const refCell = Reader.read(
      "ref [origin] first = data[0]\nvar doubled = first * 2",
    );
    expect(refCell.error).toBeNull();
    expect(refCell.statements[0]?.kind).toBe("ref");
    expect(refCell.defs).toEqual(["first", "doubled"]);
    expect(refCell.declDefs).toEqual(["first"]);
    expect(refCell.varDefs).toEqual(["doubled"]);
    expect(sorted(refCell.reads)).toEqual(["data", "origin"]);

    const wild = Reader.read("from std.math import *");
    expect(wild.hasWildcardImport).toBe(true);
    expect(wild.defs).toEqual([]);
    expect(wild.statements[0]?.kind).toBe("import");
  });

  it("parses mori.live controls and multi-statement live reads", () => {
    const num = Reader.read(
      'var rate = mori.live(0.5, min=0.2, max=1.0, step=0.05, label="Rate", continuous=True)',
    );
    expect(num.form).toEqual({
      kind: "live",
      name: "rate",
      label: "Rate",
      value: 0.5,
      control: { kind: "number", min: 0.2, max: 1.0, step: 0.05, continuous: true },
      problem: null,
    });
    expect(num.defs).toEqual(["rate"]);
    expect(num.reads).toEqual([]);

    const flag = Reader.read("var enabled = mori.live(True)");
    expect(flag.form).toEqual({
      kind: "live",
      name: "enabled",
      value: true,
      control: { kind: "boolean" },
      problem: null,
    });

    const text = Reader.read('var title = mori.live("hello")');
    expect(text.form).toEqual({
      kind: "live",
      name: "title",
      value: "hello",
      control: { kind: "text" },
      problem: null,
    });

    const multi = Reader.read(
      "var rate = mori.live(0.5, min=0.0, max=1.0, step=0.1)\nvar unused = mori.live(True)\nvar doubled = rate * 2.0",
    );
    expect(multi.form).toBeNull();
    expect(multi.reads).toEqual([]);
    expect(multi.lives.map((l) => ({ name: l.name, read: l.read }))).toEqual([
      { name: "rate", read: true },
      { name: "unused", read: false },
    ]);
  });

  it("explains a call of mori.live or mori.load that it cannot take, at the call", () => {
    const needs =
      "A numeric live value needs min=, max=, and step= with min ≤ max and step > 0";

    for (const [call, message] of [
      ["mori.live(2.0)", needs],
      ["mori.live(2.0, min=0.0, max=9.0)", needs],
      ["mori.live(2.0, min=9.0, max=0.0, step=0.5)", needs],
      ["mori.live(2.0, min=0.0, max=9.0, step=0)", needs],
      ["mori.live(2.0, min=low, max=9.0, step=1.0)", "has to be named and literal"],
      ["mori.live(1, min=0, max=2, step=1, nope=3)", "Unknown mori.live option 'nope'"],
      ["mori.live(5.0, min=0.0, max=1.0, step=0.1)", "5 is outside the control of x"],
      ['mori.live("a", min=0)', "Only a numeric live value takes bounds"],
      ["mori.live(low)", "takes a literal value"],
      ["mori.live(True) or False", "mori.live has to be all that a var is set to"],
      ["mori.load()", "mori.load takes one name in quotes"],
      ["mori.load(rows)", "mori.load takes one name in quotes"],
      ['len(mori.load("rows"))', "mori.load has to be all that a var is set to"],
    ] as const) {
      const lead = "var one = 1\nvar x = ";
      const { error, form } = Reader.read(lead + call);
      const at = call.indexOf("mori") + "var x = ".length;

      expect(error?.message, call).toContain(message);
      expect(error?.range?.start, call).toEqual({ line: 1, character: at });
      expect(form, call).toBeNull();
    }
  });

  it("parses mori.load with optional handle and explicit generic type reads", () => {
    const plain = Reader.read('var rows = mori.load("sha256-abc.arrow")');
    expect(plain.form).toEqual({
      kind: "load",
      name: "rows",
      handle: "sha256-abc.arrow",
    });
    expect(plain.reads).toEqual([]);

    const missing = Reader.read("var rows = mori.load(None)");
    expect(missing.form).toEqual({ kind: "load", name: "rows", handle: null });

    const typed = Reader.read('var rows = mori.load[List[Trade]]("sha256-abc.arrow")');
    expect(typed.form).toEqual({
      kind: "load",
      name: "rows",
      handle: "sha256-abc.arrow",
    });
    expect(typed.statements[0]?.loadType).toBe("List[Trade]");
    expect(typed.reads).toContain("Trade");
  });

  it("reports syntax errors for unclosed strings, backticks, and unmatched brackets", () => {
    expect(Reader.read('var s = "hello').error?.message).toContain(
      "Unterminated string",
    );
    expect(Reader.read('var s = """unclosed\nline2').error?.message).toContain(
      "Unterminated string",
    );
    expect(Reader.read("var `bad = 1").error?.message).toContain("backtick");
    expect(Reader.read("var x = (1 + 2").error?.message).toBe("Unclosed '('");
    expect(Reader.read("var x = 1 + 2)").error?.message).toBe("Unmatched ')'");
    expect(Reader.read("").error).toBeNull();
    expect(Reader.read("# comment only\n").statements).toEqual([]);
  });
});

describe("Mojo Reader.isName and Reader.describe", () => {
  it("validates public Mojo identifiers", () => {
    expect(Reader.isName("rate")).toBe(true);
    expect(Reader.isName("x_1")).toBe(true);
    expect(Reader.isName("_private")).toBe(false);
    expect(Reader.isName("__mori_cell")).toBe(false);
    expect(Reader.isName("comptime")).toBe(false);
    expect(Reader.isName("struct")).toBe(false);
    expect(Reader.isName("True")).toBe(false);
    expect(Reader.isName("1abc")).toBe(false);
    expect(Reader.isName("a b")).toBe(false);
  });

  it("describes top-level scalar literal var bindings as editable parameters", () => {
    const code = [
      "var alpha = 0.05",
      "var count: Int = 1_000",
      "var mask = 0x1e",
      "var offset = -4",
      "var enabled = True",
      'var label = "control"',
      "var tag = 'v1'",
    ].join("\n");
    const desc = Reader.describe(code);
    expect(desc.language).toBe("mojo");
    expect(desc.sql).toBeNull();
    expect(desc.parameters.map((p) => [p.name, p.literal])).toEqual([
      ["alpha", { kind: "number", value: 0.05, integer: false }],
      ["count", { kind: "number", value: 1000, integer: true }],
      ["mask", { kind: "number", value: 30, integer: true }],
      ["offset", { kind: "number", value: -4, integer: true }],
      ["enabled", { kind: "boolean", value: true, spelling: ["False", "True"] }],
      ["label", { kind: "text", value: "control", quote: '"' }],
      ["tag", { kind: "text", value: "v1", quote: "'" }],
    ]);

    // Verify range slices point to exact literal tokens.
    const lines = code.split("\n");
    const slice = (r: (typeof desc.parameters)[number]["range"]) =>
      lines[r.start.line]?.slice(r.start.character, r.end.character);
    expect(desc.parameters.map((p) => slice(p.range))).toEqual([
      "0.05",
      "1_000",
      "0x1e",
      "-4",
      "True",
      '"control"',
      "'v1'",
    ]);
  });

  it("returns no parameters for non-literal, private, live, load, or mixed cells", () => {
    for (const code of [
      "var a = 1 + 2",
      "var _hidden = 1",
      "var a = 1\nprint(a)",
      "var a = 1\nvar a = 2",
      "var x: Int",
      "var rate = mori.live(0.5, min=0.0, max=1.0, step=0.1)",
      'var rows = mori.load("h1")',
      'var raw = r"abc"',
      'var multi = """abc"""',
      "var broken = (1",
    ]) {
      expect(Reader.describe(code).parameters).toEqual([]);
    }
  });
});

describe("Mojo Reader with @mori/core/Graph", () => {
  it("builds parents across out-of-order cells, typed mori.load, private vars, duplicates, and cycles", () => {
    const ok = analyzeDoc(
      {
        use: "var total = len(rows) + Int(rate * 10.0)",
        load: 'var rows = mori.load[List[Trade]]("h1")',
        model: "@fieldwise_init\nstruct Trade(Copyable):\n    var px: Float64",
        ctrl: "var rate = mori.live(0.5, min=0.0, max=1.0, step=0.1)",
        p1: "var _tmp = 1\nvar a = _tmp",
        p2: "var _tmp = 2\nvar b = _tmp",
      },
      true,
    );
    expect(sorted(ok.cells.use?.parents ?? [])).toEqual(["ctrl", "load"]);
    expect(ok.cells.load?.parents).toEqual(["model"]);
    expect(ok.cells.p1?.diagnostics).toEqual([]);
    expect(ok.cells.p2?.diagnostics).toEqual([]);

    const dup = analyzeDoc({ c1: "var x = 1", c2: "var x = 2" });
    expect(dup.cells.c1?.diagnostics[0]?.kind).toBe("multiple-definitions");
    expect(dup.cells.c2?.diagnostics[0]?.kind).toBe("multiple-definitions");

    const cyc = analyzeDoc({ c1: "var a = b + 1", c2: "var b = a + 1" });
    expect(cyc.cells.c1?.diagnostics[0]?.kind).toBe("cycle-dependencies");

    const noSpool = analyzeDoc({ c1: 'var rows = mori.load("h1")' }, false);
    expect(noSpool.cells.c1?.diagnostics[0]?.kind).toBe("spool-unavailable");
  });
});
