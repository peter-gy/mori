import * as NodeFsPromises from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import type * as Codegen from "../src/Codegen.ts";
import * as Compiler from "../src/Compiler.ts";
import * as Reader from "../src/Reader.ts";
import * as Toolchain from "../src/Toolchain.ts";
import * as Worker from "../src/internal/worker.ts";

async function resolveToolchain(): Promise<Toolchain.Toolchain | null> {
  const resolved = await Effect.runPromise(Effect.result(Toolchain.resolve()));

  if (Result.isSuccess(resolved)) {
    return resolved.success;
  }
  if (process.env.MORI_REQUIRE_MOJO === "1") {
    throw new Error(
      `MORI_REQUIRE_MOJO=1 is set, but Mojo toolchain resolution failed: ${resolved.failure.message}`,
    );
  }

  return null;
}

const toolchain = await resolveToolchain();
const textDecoder = new TextDecoder();

const part = (id: string, code: string): Codegen.Part => ({
  id,
  code,
  cell: Reader.read(code),
});

describe.skipIf(toolchain === null)("Mojo refine compiler and object cache", () => {
  it("invalidates unitKey and slot hashes when an imported workspace module or relative package changes", async () => {
    const tc = toolchain!;
    const ws = await NodeFsPromises.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-mojo-ws-"),
    );
    const compiler = new Compiler.DocumentCompiler(tc, { workspace: ws });
    const stdout: Array<string> = [];
    const worker = await Worker.spawn(tc, {
      console: (_id, _stream, text) => stdout.push(text),
      reset: () => undefined,
      exit: () => undefined,
    });

    try {
      await NodeFsPromises.writeFile(
        NodePath.join(ws, "helpers.mojo"),
        `struct P(Movable):
    var a: Int
    def __init__(out self):
        self.a = 1
    def get(self) -> Int:
        return self.a
`,
        "utf8",
      );
      await NodeFsPromises.mkdir(NodePath.join(ws, "pkg"), { recursive: true });
      await NodeFsPromises.writeFile(
        NodePath.join(ws, "pkg", "__init__.mojo"),
        "",
        "utf8",
      );
      await NodeFsPromises.writeFile(
        NodePath.join(ws, "pkg", "leaf.mojo"),
        "def leaf_val() -> Int:\n    return 10\n",
        "utf8",
      );
      await NodeFsPromises.writeFile(
        NodePath.join(ws, "pkg", "sub.mojo"),
        "from .leaf import leaf_val\ndef get_val() -> Int:\n    return leaf_val() + 1\n",
        "utf8",
      );

      const parts = [
        part("i", "from helpers import P\nfrom pkg.sub import get_val"),
        part("p", "var p = P()\nvar gv = get_val()"),
        part("r", "print(p.get(), gv)"),
      ];
      const asm1 = await compiler.plan(parts, ["i", "p", "r"]);

      expect(asm1.status).toBe("ready");
      await worker.loadObject(asm1.build!.unit.unitKey, asm1.build!.objPath);
      for (const id of ["i", "p", "r"]) {
        expect(
          (
            await worker.runCell({
              executionId: `r1_${id}`,
              symbol: asm1.build!.unit.cellSymbols.get(id)!,
              retireSlots: [],
            })
          ).status,
          id,
        ).toBe("succeeded");
      }
      expect(stdout.join("")).toContain("1 11");

      // Change struct P's memory layout and nested leaf module on disk.
      await NodeFsPromises.writeFile(
        NodePath.join(ws, "helpers.mojo"),
        `struct P(Movable):
    var z: Int
    var y: Int
    var a: Int
    def __init__(out self):
        self.z = 7
        self.y = 8
        self.a = 222
    def get(self) -> Int:
        return self.a
`,
        "utf8",
      );
      await NodeFsPromises.writeFile(
        NodePath.join(ws, "pkg", "leaf.mojo"),
        "def leaf_val() -> Int:\n    return 50\n",
        "utf8",
      );

      // Running only `r` without re-running `p` must fail the layout hash check.
      const partsEditedR = [...parts.slice(0, 2), part("r", "print(p.get(), gv, 99)")];
      const asmStale = await compiler.plan(partsEditedR, ["r"]);

      expect(asmStale.build?.fromCache).toBe(false);
      await worker.loadObject(asmStale.build!.unit.unitKey, asmStale.build!.objPath);
      const staleRun = await worker.runCell({
        executionId: "stale_r",
        symbol: asmStale.build!.unit.cellSymbols.get("r")!,
        retireSlots: [],
      });

      expect(staleRun).toMatchObject({
        status: "failed",
        failure: { message: expect.stringContaining("'p' lost its value") },
      });

      stdout.length = 0;
      const asmFresh = await compiler.plan(partsEditedR, ["p", "r"]);

      await worker.loadObject(asmFresh.build!.unit.unitKey, asmFresh.build!.objPath);
      for (const id of ["p", "r"]) {
        expect(
          (
            await worker.runCell({
              executionId: `r2_${id}`,
              symbol: asmFresh.build!.unit.cellSymbols.get(id)!,
              retireSlots: [],
            })
          ).status,
          id,
        ).toBe("succeeded");
      }
      expect(stdout.join("")).toContain("222 51 99");
    } finally {
      await worker.stop();
      await compiler.close();
      await NodeFsPromises.rm(ws, { recursive: true, force: true });
    }
  });

  it("stores, previews, and reads every ordinary Mojo type without failing cells and refuses NaN/Inf JSON", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);
    const worker = await Worker.spawn(tc, {
      console: () => undefined,
      reset: () => undefined,
      exit: () => undefined,
    });

    try {
      const parts = [
        part(
          "types",
          `from std.collections import Set
from std.python import Python, PythonObject
from std.utils import Variant

@fieldwise_init
struct Plain(Copyable, Movable):
    var a: Int
    var b: String

struct MoveOnly(Movable):
    var x: Int
    def __init__(out self, x: Int):
        self.x = x

@fieldwise_init
struct FnBox(Copyable, Movable):
    var f: def(Int) thin -> Int

def inc_fn(x: Int) -> Int:
    return x + 1

struct Bag(Movable):
    var i32: Int32
    var u8: UInt8
    var f16: Float16
    var simd: SIMD[DType.float32, 4]
    var d: Dict[String, Int]
    var st: Set[String]
    var opt: Optional[Int]
    var v: Variant[Int, String]
    var tup: Tuple[Int, String, Float64]
    var arr: Array[Int, 2]
    var err: Error
    var py: PythonObject
    var mo: MoveOnly
    def __init__(out self) raises:
        self.i32 = Int32(5)
        self.u8 = UInt8(7)
        self.f16 = Float16(1.5)
        self.simd = SIMD[DType.float32, 4](1.0, 2.0, 3.0, 4.0)
        self.d = Dict[String, Int]()
        self.d["k"] = 1
        self.st = Set[String]()
        self.st.add("x")
        self.opt = Optional(42)
        self.v = Variant[Int, String](9)
        self.tup = (1, String("a"), 2.5)
        self.arr = [1, 2]
        self.err = Error("e")
        self.py = Python.evaluate("1 + 1")
        self.mo = MoveOnly(3)
`,
        ),
        part(
          "vals",
          `var v_int: Int = 1
var v_i8: Int8 = -2
var v_i16: Int16 = -3
var v_i32: Int32 = 5
var v_i64: Int64 = 6
var v_u: UInt = 7
var v_u8: UInt8 = 8
var v_u16: UInt16 = 9
var v_u32: UInt32 = 10
var v_u64: UInt64 = 11
var v_f16: Float16 = 1.5
var v_f32: Float32 = 2.5
var v_f64: Float64 = 3.5
var v_simd = SIMD[DType.float32, 4](1.0, 2.0, 3.0, 4.0)
var v_bool = True
var v_str = String("hi")
var v_sstr: StaticString = "st"
var v_list: List[Int] = [1, 2]
var v_list2: List[List[Int]] = [[1], [2]]
var v_dict = Dict[String, Int]()
v_dict["a"] = 1
var v_set = Set[String]()
v_set.add("x")
var v_opt_some = Optional(42)
var v_opt_none: Optional[Int] = None
var v_var = Variant[Int, String](7)
var v_tup = (1, "a", 2.5)
var v_arr = [Plain(1, String("x")), Plain(2, String("y"))]
var v_err = Error("boom")
var v_py = Python.evaluate("1 + 1")
var v_plain = Plain(4, String("ok"))
var v_mo = MoveOnly(9)
var v_lmo = List[MoveOnly]()
v_lmo.append(MoveOnly(1))
var v_fnbox = FnBox(inc_fn)
var v_bag = Bag()
var v_nan = Float64(0.0) / Float64(0.0)
var v_inf = Float64(1.0) / Float64(0.0)
`,
        ),
      ];

      const asm = await compiler.plan(parts, ["types", "vals"]);

      expect(asm.status).toBe("ready");
      expect([...asm.errors]).toEqual([]);
      const build = asm.build!;

      await worker.loadObject(build.unit.unitKey, build.objPath);
      expect(
        (
          await worker.runCell({
            executionId: "run_vals",
            symbol: build.unit.cellSymbols.get("vals")!,
            retireSlots: [],
          })
        ).status,
      ).toBe("succeeded");

      const jsonExpectations: ReadonlyArray<readonly [string, unknown]> = [
        ["v_int", 1],
        ["v_i8", -2],
        ["v_i16", -3],
        ["v_i32", 5],
        ["v_i64", 6],
        ["v_u", 7],
        ["v_u8", 8],
        ["v_u16", 9],
        ["v_u32", 10],
        ["v_u64", 11],
        ["v_f16", 1.5],
        ["v_f32", 2.5],
        ["v_f64", 3.5],
        ["v_bool", true],
        ["v_str", "hi"],
        ["v_sstr", "st"],
        ["v_list", [1, 2]],
        ["v_list2", [[1], [2]]],
        ["v_dict", { a: 1 }],
        ["v_opt_some", 42],
        ["v_opt_none", null],
        [
          "v_arr",
          [
            { a: 1, b: "x" },
            { a: 2, b: "y" },
          ],
        ],
        ["v_plain", { a: 4, b: "ok" }],
        ["v_mo", { x: 9 }],
      ];

      for (const [name, expected] of jsonExpectations) {
        const readRes = await worker.runCell({
          executionId: `read_${name}`,
          symbol: build.unit.readSymbols.get(name)!,
          retireSlots: [],
        });

        expect(readRes.status, name).toBe("succeeded");
        if (readRes.status === "succeeded") {
          expect(JSON.parse(textDecoder.decode(readRes.resultBytes)), name).toEqual(
            expected,
          );
        }
      }

      for (const name of [
        "v_simd",
        "v_set",
        "v_var",
        "v_tup",
        "v_err",
        "v_py",
        "v_lmo",
        "v_fnbox",
        "v_bag",
        "v_nan",
        "v_inf",
      ]) {
        const readRes = await worker.runCell({
          executionId: `read_${name}`,
          symbol: build.unit.readSymbols.get(name)!,
          retireSlots: [],
        });

        expect(readRes.status, name).toBe("failed");
      }
    } finally {
      await worker.stop();
      await compiler.close();
    }
  });

  it("rejects borrowed views, slices, pointers, and iterators stored across cells while allowing StaticString", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);

    try {
      const storeCases: ReadonlyArray<readonly [string, string]> = [
        ["view", "var view = Span(xs)"],
        ["sl", "var sl = xs[0:2]"],
        ["ss", "var ss = StringSpan(s)"],
        ["slice", "var slice = s[byte=0:4]"],
        ["spl", 'var spl = s.split("A")'],
        ["ptr", "from std.memory import Pointer\nvar ptr = Pointer(to=xs[0])"],
        ["list_h", "var list_h = [Holder(StringSpan(s))]"],
        ["opt_h", "var opt_h = Optional(Holder(StringSpan(s)))"],
        [
          "dict_h",
          'var _h = Holder(StringSpan(s))\nvar dict_h = Dict[String, type_of(_h)]()\ndict_h["k"] = _h^',
        ],
        ["tup_v", "var tup_v = (1, StringSpan(s))"],
        ["it_list", "var it_list = xs.__iter__()"],
        ["it_dict_items", "var it_dict_items = d.items()"],
        ["it_dict_keys", "var it_dict_keys = d.keys()"],
        ["it_dict_vals", "var it_dict_vals = d.values()"],
        ["it_set", "var it_set = st.__iter__()"],
        ["it_cp", "var it_cp = s.codepoints()"],
        ["it_bytes", "var it_bytes = s.bytes()"],
        ["it_enum", "var it_enum = enumerate(xs)"],
        ["it_zip", "var it_zip = zip(xs, xs)"],
        ["it_rev", "var it_rev = reversed(xs)"],
      ];

      // Put every borrowed-view cell in one document so all 20 isolate in just a couple of passes.
      const parts = [
        part(
          "holder",
          `from std.collections import Set
@fieldwise_init
struct Holder[origin: ImmOrigin](Copyable, Movable):
    var v: StringSpan[Self.origin]
`,
        ),
        part(
          "src",
          `var s = String("A") * 64
var xs: List[Int] = [1, 2, 3]
var d = Dict[String, Int]()
d["a"] = 1
var st = Set[String]()
st.add("x")`,
        ),
        ...storeCases.map(([varName, code]) => part(`bad_${varName}`, code)),
        part("ok", 'var lit: StaticString = "ok"'),
      ];
      const asm = await compiler.plan(
        parts,
        parts.map((p) => p.id),
      );

      for (const [varName] of storeCases) {
        const diag = asm.errors.get(`bad_${varName}`)?.[0];

        expect(diag?.message, varName).toContain(
          `Cannot store '${varName}' across cells`,
        );
        expect(diag?.message, varName).toContain("Copy it to an owning value");
        expect(diag?.range, varName).not.toBeNull();
      }
      expect(asm.build?.unit.cellSymbols.has("ok")).toBe(true);
    } finally {
      await compiler.close();
    }
  });

  it("rejects functions returning borrowed views or iterators and StaticString coercions", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);

    try {
      const escapeCases: ReadonlyArray<readonly [string, string]> = [
        ["var_static_coerce", "var v_st: StaticString = StringSpan(s)"],
        [
          "fn_static_str",
          "def k_st() -> StaticString:\n    return StringSpan(s)\nvar v1 = k_st()",
        ],
        [
          "fn_span",
          "def k_sp() -> Span[Int, ImmAnyOrigin]:\n    return Span(xs)\nvar v2 = k_sp()",
        ],
        [
          "fn_holder",
          "def k_h() -> Holder[ImmAnyOrigin]:\n    return Holder(StringSpan(s))\nvar v3 = k_h()",
        ],
        [
          "fn_iter",
          "def k_it() -> type_of(xs.__iter__()):\n    return xs.__iter__()\nvar v4 = k_it()",
        ],
      ];
      const parts = [
        part(
          "holder",
          `@fieldwise_init
struct Holder[origin: ImmOrigin](Copyable, Movable):
    var v: StringSpan[Self.origin]
`,
        ),
        part("src", 'var s = String("A") * 64\nvar xs: List[Int] = [1, 2, 3]'),
        ...escapeCases.map(([label, code]) => part(label, code)),
        part("ok", 'var lit: StaticString = "ok"'),
      ];
      const asm = await compiler.plan(
        parts,
        parts.map((p) => p.id),
      );

      for (const [label] of escapeCases) {
        expect(asm.errors.get(label)?.length ?? 0, label).toBeGreaterThan(0);
      }
      expect(asm.build?.unit.cellSymbols.has("ok")).toBe(true);
    } finally {
      await compiler.close();
    }
  });

  it("handles same-cell closures, chained cross-cell closures, early-store rollback, parameter shadowing, and parameterized raises", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);
    const resets: Array<string> = [];
    const worker = await Worker.spawn(tc, {
      console: () => undefined,
      reset: (reason) => resets.push(reason),
      exit: (reason) => resets.push(reason),
    });

    try {
      const parts = [
        part("helper", "def consume(var xs: List[Int]) -> Int:\n    return len(xs)"),
        part(
          "c_same",
          `var a: List[Int] = [1, 2, 3]
var n = consume(a^)
var k = 10
def add_k(x: Int) -> Int:
    return x + k
var before_mut = add_k(n)
k = 20
var after_mut = add_k(n)`,
        ),
        part("c_chain", "def g_two(x: Int) -> Int:\n    return add_k(x) * 2"),
        part(
          "c_raises_def",
          "def read_k_raises(x: Int) raises -> Int:\n    return x + k",
        ),
        part("c_call_chain", "var chained = g_two(5)"),
        part(
          "c_call_raises",
          `var caught = String("none")
try:
    _ = read_k_raises(1)
except e:
    caught = String(e)`,
        ),
        part("c_shadow", "var x = 1\ndef sq(x: Int) -> Int:\n    return x * x"),
        part("c_comptime_sq", "comptime S = sq(3)\nvar sq_out = S"),
        part(
          "c_early_fail",
          `var m_fail = String("hello")
def m_len() -> Int:
    return m_fail.byte_length()
_ = m_len()
raise Error("abort_after_early")`,
        ),
        part("c_early_read", "var m_after = m_fail.byte_length()"),
        part("c_unrelated", "var keep = 99"),
      ];

      const asm = await compiler.plan(
        parts,
        parts.map((p) => p.id),
      );

      expect([...asm.errors]).toEqual([]);
      const build = asm.build!;

      await worker.loadObject(build.unit.unitKey, build.objPath);
      expect(
        (
          await worker.runCell({
            executionId: "keep",
            symbol: build.unit.cellSymbols.get("c_unrelated")!,
            retireSlots: [],
          })
        ).status,
      ).toBe("succeeded");
      const pidBefore = (await worker.stats()).pid;

      // Chained non-raising closure before `k` is bound fails via transitive `mori_require`.
      expect(
        await worker.runCell({
          executionId: "early_chain",
          symbol: build.unit.cellSymbols.get("c_call_chain")!,
          retireSlots: [],
        }),
      ).toMatchObject({
        status: "failed",
        failure: { message: expect.stringContaining("'k' has no value") },
      });

      // Parameterized `raises` def catches missing `k` in Mojo `try/except`.
      const raisesEarly = await worker.runCell({
        executionId: "early_raises",
        symbol: build.unit.cellSymbols.get("c_call_raises")!,
        retireSlots: [],
      });

      expect(raisesEarly.status).toBe("succeeded");
      if (raisesEarly.status === "succeeded") {
        expect(
          raisesEarly.slots.find((s) => s.slot === build.unit.slots.get("caught")?.slot)
            ?.preview,
        ).toContain("'k' has no value");
      }
      expect(resets).toEqual([]);
      expect((await worker.stats()).pid).toBe(pidBefore);

      // Run healthy chain in order.
      for (const id of [
        "helper",
        "c_same",
        "c_chain",
        "c_call_chain",
        "c_shadow",
        "c_comptime_sq",
      ]) {
        const res = await worker.runCell({
          executionId: `run_${id}`,
          symbol: build.unit.cellSymbols.get(id)!,
          retireSlots: [],
        });

        expect(res.status, id).toBe("succeeded");
        if (res.status !== "succeeded") {
          continue;
        }
        const previewOf = (name: string) =>
          res.slots.find((s) => s.slot === build.unit.slots.get(name)?.slot)?.preview;

        if (id === "c_same") {
          expect(previewOf("before_mut")).toBe("13");
          expect(previewOf("after_mut")).toBe("23");
          expect(previewOf("k")).toBe("20");
        } else if (id === "c_call_chain") {
          expect(previewOf("chained")).toBe("50");
        } else if (id === "c_comptime_sq") {
          expect(previewOf("sq_out")).toBe("9");
        }
      }

      // Failing cell after an early-stored closure var rolls back its slot.
      expect(
        await worker.runCell({
          executionId: "run_early_fail",
          symbol: build.unit.cellSymbols.get("c_early_fail")!,
          retireSlots: [],
        }),
      ).toMatchObject({ status: "failed", failure: { message: "abort_after_early" } });
      expect(
        await worker.runCell({
          executionId: "run_early_read",
          symbol: build.unit.cellSymbols.get("c_early_read")!,
          retireSlots: [],
        }),
      ).toMatchObject({
        status: "failed",
        failure: { message: expect.stringContaining("'m_fail' has no value") },
      });
    } finally {
      await worker.stop();
      await compiler.close();
    }
  });

  it("isolates private names, preserves keyword args and t-strings, deduplicates diagnostics, and handles live bindings and shapes", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);
    const worker = await Worker.spawn(tc, {
      console: () => undefined,
      reset: () => undefined,
      exit: () => undefined,
    });

    try {
      const parts = [
        part("imp", "from std.math import *"),
        part(
          "priv0",
          `@fieldwise_init
struct _Tmp(Copyable, Movable):
    var v: Int
comptime _N = 10
def _h(z: Int) -> Int:
    return z + _N
var _t = 5
var p0 = _h(_Tmp(_t).v)`,
        ),
        part(
          "priv1",
          `@fieldwise_init
struct _Tmp(Copyable, Movable):
    var v: Int
comptime _N = 20
def _h(z: Int) -> Int:
    return z * _N
var _t = 6
var p1 = _h(_Tmp(_t).v)`,
        ),
        part("c_comment_show", "p0  # inline comment"),
        part("c_multi_comment", "(p0  # first\n + p1)  # second"),
        part(
          "c_str",
          'var txt = """\nhello\n\nworld\n"""\nvar txt_len = txt.byte_length()\nvar r = sqrt(16.0)',
        ),
        part("c_backtick", "var `my var` = 77"),
        part(
          "c_live",
          'var label = mori.live("default")\nvar rate = mori.live(1.0, min=0.0, max=10.0, step=1.0)\nvar rate_ann: Float64 = mori.live(2, min=0, max=10, step=1)',
        ),
        part("c_live_use", "var scaled: Float64 = rate + rate_ann + 0.5"),
        part(
          "c_kw_tstr",
          `def kw_fn(_x: Int) -> Int:
    return _x
def consume_kw(var a: List[Int]) -> Int:
    return len(a)
comptime _K = 7
var _x = 5
var _y = 9
var a: List[Int] = [1, 2]
var kw_res = kw_fn(_x=_x) + consume_kw(a=a^)
var tstr_res = String(t"{_y} and {_K}")`,
        ),
        part("bad_priv", "print(_t)"),
        part("bad_moved", "print(len(a))"),
        part("bad_ref", "ref illegal = p0"),
        part("bad_unicode", "var α = 3"),
        part(
          "bad_notes_def",
          `struct NonCopy(Movable):
    var v: Int
    def __init__(out self):
        self.v = 1
def twice_copy[T: Copyable](x: T) -> T:
    return x.copy()`,
        ),
        part("bad_notes", "var nc = NonCopy()\nvar d = twice_copy(nc)"),
      ];

      const asm = await compiler.plan(
        parts,
        parts.map((p) => p.id),
      );

      expect(asm.errors.get("bad_priv")?.[0]?.message).toContain(
        "'_t' is private to its cell",
      );
      expect(asm.errors.get("bad_moved")?.[0]?.message).toContain(
        "'a' was moved away in its cell",
      );
      expect(asm.errors.get("bad_ref")?.[0]?.message).toContain("Top-level 'ref'");
      expect(asm.errors.get("bad_notes")?.[0]?.message).toContain("Copyable");
      expect(asm.errors.get("bad_unicode")).toHaveLength(1);
      expect(asm.errors.get("bad_unicode")?.[0]?.message).toContain(
        "Unexpected character",
      );

      const build = asm.build!;

      await worker.loadObject(build.unit.unitKey, build.objPath);
      for (const id of [
        "imp",
        "priv0",
        "priv1",
        "c_comment_show",
        "c_multi_comment",
        "c_str",
        "c_backtick",
        "c_live",
        "c_live_use",
        "c_kw_tstr",
      ]) {
        const res = await worker.runCell({
          executionId: `run_${id}`,
          symbol: build.unit.cellSymbols.get(id)!,
          retireSlots: [],
        });

        expect(res.status, id).toBe("succeeded");
        if (res.status !== "succeeded") {
          continue;
        }
        const previewOf = (name: string) =>
          res.slots.find((s) => s.slot === build.unit.slots.get(name)?.slot)?.preview;

        if (id === "priv0") {
          expect(previewOf("p0")).toBe("15");
        } else if (id === "priv1") {
          expect(previewOf("p1")).toBe("120");
        } else if (id === "c_comment_show") {
          expect(textDecoder.decode(res.resultBytes)).toBe("15");
        } else if (id === "c_multi_comment") {
          expect(textDecoder.decode(res.resultBytes)).toBe("135");
        } else if (id === "c_str") {
          expect(previewOf("txt_len")).toBe("14");
          expect(previewOf("r")).toBe("4.0");
        } else if (id === "c_backtick") {
          expect(previewOf("my var")).toBe("77");
        } else if (id === "c_live_use") {
          expect(previewOf("scaled")).toBe("3.5");
        } else if (id === "c_kw_tstr") {
          expect(previewOf("kw_res")).toBe("7");
          expect(previewOf("tstr_res")).toBe("9 and 7");
        }
      }

      // Empty string commit replaces `"default"` with `""`.
      const labelSlot = build.unit.slots.get("label")!.slot;

      await worker.setInput(labelSlot, new Uint8Array(0));
      const assigned = await worker.runCell({
        executionId: "assign_empty",
        symbol: build.unit.liveAssignSymbols.get("label")!,
        retireSlots: [],
      });

      expect(assigned.status).toBe("succeeded");
      if (assigned.status === "succeeded") {
        expect(assigned.slots.find((s) => s.slot === labelSlot)?.preview).toBe("");
      }
    } finally {
      await worker.stop();
      await compiler.close();
    }
  });

  it("exports all cells dirty since the last plan across consecutive edits and recompiles evicted cache entries", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc, {
      cacheLimits: { maxEntries: 2 },
    });

    try {
      const mk = (x: number, y: number) => [
        part("a", `var a = ${String(x)}`),
        part("b", `var b = ${String(y)}`),
      ];
      const u1Key = (await compiler.plan(mk(1, 1), ["a", "b"])).build!.unit.unitKey;

      await compiler.refine(mk(2, 1));
      const refBoth = await compiler.refine(mk(2, 2));

      expect(refBoth.build?.unit.cellSymbols.has("a")).toBe(true);
      expect(refBoth.build?.unit.cellSymbols.has("b")).toBe(true);
      const planned = await compiler.plan(mk(2, 2), ["a", "b"]);

      expect(planned.build?.fromCache).toBe(true);
      expect(planned.build?.compileMs).toBe(0);

      // Evict mk(1, 1) with maxEntries=2, then request it again to verify transparent recompile.
      await compiler.plan(mk(3, 3), ["a", "b"]);
      await compiler.plan(mk(4, 4), ["a", "b"]);
      const recompiled = await compiler.plan(mk(1, 1), ["a", "b"]);

      expect(recompiled.status).toBe("ready");
      expect(recompiled.build?.unit.unitKey).toBe(u1Key);
      expect(recompiled.build?.fromCache).toBe(false);
    } finally {
      await compiler.close();
    }
  });

  it("points an error at the name in the code, and lists warnings after it", async () => {
    const compiler = new Compiler.DocumentCompiler(toolchain!);
    // Two cells hold a `_twice`, so the program renames both.
    const twice = "def _twice(x: Int) -> Int:\n    return x * 2\n";
    const codes = {
      first: "nowhere()",
      text: 'var accents = "é🔥"; var bad = nowhere + 1',
      other: `${twice}var four = _twice(2)`,
      short: "var k = 3; def g() -> Int: return k * nowhere",
      renamed: `${twice}var six = _twice(3) + nowhere`,
      warned: "var count = 1\nvar moved = count^\nnowhere",
    };
    const parts = Object.entries(codes).map(([id, code]) => part(id, code));

    try {
      const readings = Compiler.readings(parts, await compiler.refine(parts));

      for (const id of ["first", "text", "short", "renamed", "warned"] as const) {
        const { error, findings } = readings.get(id)!;
        const { start, end } = error!.range!;
        const line = codes[id].split("\n")[start.line];

        expect(error?.severity, id).toBe("error");
        expect(line.slice(start.character, end.character), id).toBe("nowhere");
        expect(findings?.map(({ severity }) => severity) ?? [], id).toEqual(
          id === "warned" ? ["warning"] : [],
        );
      }
    } finally {
      await compiler.close();
    }
  });

  it("compiles a checked document no further, though one of its cells is broken", async () => {
    const compiler = new Compiler.DocumentCompiler(toolchain!);
    const parts = [
      part("rate", "var rate = 2.0"),
      part("reader", "rate * 2"),
      part("broken", "var bad = nowhere"),
    ];

    try {
      await compiler.refine(parts);
      await compiler.plan(parts, ["rate", "reader"]);
      // A run reads the document again before it plans, as each step of a slider does.
      const read = await compiler.refine(parts);
      const planned = await compiler.plan(parts, ["reader"]);

      expect(read.errors.get("broken")?.[0]?.message).toContain("nowhere");
      expect(planned.build).toMatchObject({ fromCache: true });
    } finally {
      await compiler.close();
    }
  });

  it("leaves a cycle and its readers to the document, and compiles the other cells", async () => {
    const compiler = new Compiler.DocumentCompiler(toolchain!);

    try {
      const { errors, skipped, build } = await compiler.refine([
        part("a", "var a = b + 1"),
        part("b", "var b = a + 1"),
        part("reader", "a * 2"),
        part("apart", "var apart = 7"),
      ]);

      expect(errors.size).toBe(0);
      expect([...skipped]).toEqual(["a", "b", "reader"]);
      expect([...(build?.unit.cellSymbols.keys() ?? [])]).toEqual(["apart"]);
    } finally {
      await compiler.close();
    }
  });

  it("never cancels a refine for a concurrent plan or for the refine of another revision", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);

    try {
      // Planning `a` while `refine` checks an edit with an error in `b` must not cancel `refine`.
      const p1 = [part("a", "var a = 1"), part("b", "var b = 2")];

      await compiler.plan(p1, ["a", "b"]);
      const p2 = [part("a", "var a = 1"), part("b", "var b = nope")];
      const refProm = compiler.refine(p2);
      const planProm = compiler.plan(p2, ["a"]);
      const [refAsm, planAsm] = await Promise.all([refProm, planProm]);

      expect(refAsm.status).toBe("ready");
      expect(refAsm.errors.get("b")?.[0]?.message).toContain("nope");
      expect(Compiler.readings(p2, refAsm).get("b")?.error?.message).toContain("nope");
      expect(planAsm.status).toBe("ready");
      expect(planAsm.build?.unit.cellSymbols.has("a")).toBe(true);

      // The run of one revision and the analysis of the next can overlap.
      const f1 = compiler.refine([part("a", "var a = nope1")]);
      const f2 = compiler.refine([part("a", "var a = nope2")]);
      const [r1, r2] = await Promise.all([f1, f2]);

      expect(r1.errors.get("a")?.[0]?.message).toContain("nope1");
      expect(r2.errors.get("a")?.[0]?.message).toContain("nope2");
    } finally {
      await compiler.close();
    }
  });

  it("counts every pinned planner equally, guards lastAssembly against slower older builds, and awaits all active builds on close", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);

    try {
      const ac1 = new AbortController();
      const ac2 = new AbortController();
      const doc = [part("a", "var a = 20"), part("b", "var b = 21")];
      const pFirst = compiler.plan(doc, ["a", "b"], ac1.signal);
      const pSecond = compiler.plan(doc, ["a", "b"], ac2.signal);

      ac1.abort();
      const [resFirst, resSecond] = await Promise.all([pFirst, pSecond]);

      expect(resFirst.status).toBe("cancelled");
      expect(resSecond.status).toBe("ready");
      expect(resSecond.build?.unit.cellSymbols.has("a")).toBe(true);

      // Slower older pinned build must not overwrite a newer build's `lastAssembly`.
      const slowOld = [
        part(
          "a",
          "var d = Dict[String, Int]()\nd['a'] = 1\nvar xs: List[Int] = [3, 1, 2]\nsort(xs)",
        ),
      ];
      const fastNew = [part("a", "var a = 999")];
      const [slowRes, fastRes] = await Promise.all([
        compiler.plan(slowOld, ["a"]),
        compiler.plan(fastNew, ["a"]),
      ]);

      expect(slowRes.status).toBe("ready");
      expect(fastRes.status).toBe("ready");
      expect((await compiler.plan(fastNew, ["a"])).build?.fromCache).toBe(true);
    } finally {
      await compiler.close();
    }

    // `close()` aborts replaced pinned builds and scratch builds and awaits them before removing dir.
    const c2 = new Compiler.DocumentCompiler(tc);
    const pPin1 = c2.plan([part("a", "var a = 100")], ["a"]);
    const pPin2 = c2.plan([part("a", "var a = 200")], ["a"]);
    const pScratch = c2.compileScratch([], part("__s", "1 + 2"));

    await c2.close();
    const settled = await Promise.all([pPin1, pPin2, pScratch]);

    expect(settled.every((a) => a.status === "cancelled" || a.status === "ready")).toBe(
      true,
    );
  });

  it("skips cells blocked by a broken wildcard import and converges across more than 12 broken cells", async () => {
    const tc = toolchain!;
    const compiler = new Compiler.DocumentCompiler(tc);

    try {
      const wcParts = [
        part("bad_wc", "from std.does_not_exist import *"),
        part("use_wc", "var r = sqrt(16.0)"),
        part("ok_wc", "var good = 1"),
      ];
      const wcAsm = await compiler.plan(wcParts, ["bad_wc", "use_wc", "ok_wc"]);

      expect(wcAsm.errors.has("bad_wc")).toBe(true);
      expect(wcAsm.skipped.has("use_wc")).toBe(true);
      expect(wcAsm.errors.has("use_wc")).toBe(false);
      expect(wcAsm.build?.unit.cellSymbols.has("ok_wc")).toBe(true);

      const manyBroken = [
        ...Array.from({ length: 14 }, (_, i) =>
          part(`b${String(i)}`, `var x${String(i)} = unknown_sym_${String(i)}`),
        ),
        part("healthy", "var ok_many = 42"),
      ];
      const manyAsm = await compiler.plan(
        manyBroken,
        manyBroken.map((p) => p.id),
      );

      expect(manyAsm.status).toBe("ready");
      expect(manyAsm.errors.size).toBe(14);
      expect(manyAsm.build?.unit.cellSymbols.has("healthy")).toBe(true);
    } finally {
      await compiler.close();
    }
  });

  it("blames only comptime cells on compile timeout and still compiles healthy cells", async () => {
    const tc = toolchain!;
    // Measure one healthy compile on this machine and derive the timeout with a floor
    // so slower CI runners never time out the healthy retry pass.
    const probe = new Compiler.DocumentCompiler(tc);
    let baselineMs: number;

    try {
      const t0 = performance.now();
      const baseAsm = await probe.plan([part("probe", "var base_ok = 1")], ["probe"]);

      baselineMs = performance.now() - t0;
      expect(baseAsm.build).not.toBeNull();
    } finally {
      await probe.close();
    }

    const timeoutMs = Math.min(10_000, Math.max(2000, Math.ceil(baselineMs * 2.5)));
    const compiler = new Compiler.DocumentCompiler(tc, { timeoutMs });

    try {
      const mixedLoop = [
        part("ok", "var good = 1"),
        part(
          "spin",
          `def spin() -> Int:
    var i = 0
    while True:
        i += 1
    return i
comptime N = spin()
var out = N`,
        ),
      ];
      const asm = await compiler.plan(mixedLoop, ["ok", "spin"]);

      expect(asm.status).toBe("ready");
      expect(asm.errors.get("spin")?.[0]?.message).toContain("timed out");
      expect(asm.errors.has("ok")).toBe(false);
      expect(asm.build?.unit.cellSymbols.has("ok")).toBe(true);
    } finally {
      await compiler.close();
    }
  });
});
