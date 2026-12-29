import { describe, expect, it } from "@effect/vitest";
import * as Codegen from "../src/Codegen.ts";
import * as Reader from "../src/Reader.ts";

const part = (id: string, code: string): Codegen.Part => ({
  id,
  code,
  cell: Reader.read(code),
});

describe("Mojo code generation", () => {
  it("normalizes reflect[T].name() strings to user-facing Mojo type names", () => {
    expect(Codegen.formatPrettyType("SIMD[DType.int, 1]")).toBe("Int");
    expect(Codegen.formatPrettyType("SIMD[DType.float64, 1]")).toBe("Float64");
    expect(
      Codegen.formatPrettyType(
        "std.collections.array.Array[SIMD[DType.float64, 1], 3 : SIMD[DType.int, 1]]",
      ),
    ).toBe("Array[Float64, 3]");
    expect(
      Codegen.formatPrettyType(
        "std.collections.dict.Dict[String, SIMD[DType.int, 1], std.hash.hasher.DefaultHashBuilder[std.hash._ahash.AHasher[[0, 0, 0, 0] : SIMD[DType.uint64, 4]]]]",
      ),
    ).toBe("Dict[String, Int]");
    expect(Codegen.formatPrettyType("__mori_u_abcdef1234567890.Point")).toBe("Point");
    expect(Codegen.formatPrettyType("std.python.python_object.PythonObject")).toBe(
      "PythonObject",
    );
  });

  it("orders cells topologically and places wildcard imports before unresolved reads", () => {
    const parts = [
      part("c_last", "var z = y + sqrt(16.0)"),
      part("c_mid", "var y = x * 2.0"),
      part("c_first", "var x = 3.0"),
      part("c_imp", "from std.math import *"),
    ];

    const ordered = Codegen.orderCells(parts).map((p) => p.id);

    expect(ordered.indexOf("c_first")).toBeLessThan(ordered.indexOf("c_mid"));
    expect(ordered.indexOf("c_mid")).toBeLessThan(ordered.indexOf("c_last"));
    expect(ordered.indexOf("c_imp")).toBeLessThan(ordered.indexOf("c_last"));
  });

  it("keeps multi-line string interiors unindented at column 0 regardless of nesting depth", () => {
    const parts = [
      part("c0", "var a = 1"),
      part("c1", "var b = a + 1"),
      part("c2", "var c = b + 1"),
      part("c3", 'var txt = """\nhello\n\nworld\n"""'),
    ];
    const unit = Codegen.generate(parts, {
      exportCells: new Set(["c3"]),
      slotRegistry: new Map(),
    });
    const lines = unit.source.split("\n");

    expect(lines).toContain("hello");
    expect(lines).toContain("world");
    expect(lines).toContain('"""');
    expect(lines.some((ln) => /^\s+hello$/.test(ln))).toBe(false);
  });

  it("preserves closure def source order, splits one-line defs, and emits transitive mori_require", () => {
    const parts = [
      part(
        "c0",
        "var k = 10\ndef add_k(x: Int) -> Int:\n    return x + k\nvar ans = add_k(5)",
      ),
      part("c1", "def oneline(x: Int) -> Int: return x + k"),
      part("c2", "var out = oneline(3)"),
    ];
    const unit = Codegen.generate(parts, {
      exportCells: new Set(["c0", "c1", "c2"]),
      slotRegistry: new Map(),
    });

    // Same-cell `k` is early-stored before `def add_k` so `add_k` captures nothing and works
    // both within `c0` and when called from later cells.
    const idxStoreK = unit.source.indexOf('mori_store["k"]');
    const idxDef = unit.source.indexOf("def add_k(");
    const idxCall = unit.source.indexOf("var ans = add_k(5)");

    expect(idxStoreK).toBeGreaterThan(-1);
    expect(idxStoreK).toBeLessThan(idxDef);
    expect(idxDef).toBeLessThan(idxCall);

    // One-line `def oneline` split into indented block with local `MoriAnchor` and `mori_ctx()`.
    expect(unit.source).toContain("def oneline(x: Int) -> Int:");
    expect(unit.source).toContain("var __mori_anchor = MoriAnchor()");
    expect(unit.source).toContain(
      "mori_get_checked[__T_k, origin_of(__mori_anchor)](mori_ctx(),",
    );
    expect(unit.source).toContain("return x + k");

    // c2 calling oneline emits `mori_require` for transitive var `k` with named hash `__H_k`.
    expect(unit.source).toContain("comptime __H_k =");
    expect(unit.source).toContain("mori_require(ctx, 0, __H_k,");
  });

  it("uses deterministic content-addressed unit keys, sanitized symbols, cell headers, and comment-safe mori_show", () => {
    const parts = [
      part("cell with spaces/and:colons!", 'print("before")\n"after"  # shown'),
    ];
    const u1 = Codegen.generate(parts, {
      exportCells: new Set(["cell with spaces/and:colons!"]),
      slotRegistry: new Map(),
    });
    const u2 = Codegen.generate(parts, {
      exportCells: new Set(["cell with spaces/and:colons!"]),
      slotRegistry: new Map(),
    });

    expect(u1.unitKey).toBe(u2.unitKey);
    const sym = u1.cellSymbols.get("cell with spaces/and:colons!");

    expect(sym).toMatch(/^m_[0-9a-f]{16}_c[0-9a-f]{10}$/);
    expect(u1.source).toContain("# --- cell: cell with spaces/and:colons! ---");
    // Trailing expression with inline comment closes `))` on its own line.
    expect(u1.source).toContain('print("before")');
    expect(u1.source).toContain('mori_show(ctx, (\n  "after"  # shown\n ))');
  });

  it("detects raises past parameter colons, respects float live literals, mangles private names, and skips nesting for decl-only cells", () => {
    const parts = [
      part("decl", "def pure_fn(x: Int) -> Int:\n    return x + 1"),
      part(
        "p0",
        "var _t = 1\ndef _h(x: Int) -> Int:\n    return x + 1\nvar a = _h(_t)",
      ),
      part(
        "p1",
        "var _t = 2\ndef _h(x: Int) -> Int:\n    return x * 2\nvar rate = mori.live(1.0, min=0.0, max=10.0, step=1.0)\nvar b = _h(_t)",
      ),
      part("r", "def read_a(x: Int) raises -> Int:\n    return x + a"),
      part("bt", "var `my var` = 10"),
    ];
    const unit = Codegen.generate(parts, {
      exportCells: new Set(["decl", "p0", "p1", "r", "bt"]),
      slotRegistry: new Map(),
    });

    // Declaration-only cell emits no nested body function.
    expect(unit.source).not.toContain("__mori_cell_0_decl");
    // Parameterized `raises` function uses `mori_get` with local `MoriAnchor`.
    expect(unit.source).toContain("var __mori_anchor = MoriAnchor()");
    expect(unit.source).toContain(
      "ref a = mori_get[__T_a, origin_of(__mori_anchor)](mori_ctx(),",
    );
    // Float literal `1.0` uses `mori_live_f64`.
    expect(unit.source).toContain("mori_live_f64(");
    // Module-level private `_h` is mangled distinctly per cell while local private `var _t` stays unmangled.
    expect(unit.source).toContain("__mori_p_1__h");
    expect(unit.source).toContain("__mori_p_2__h");
    expect(unit.source).not.toContain("__mori_p_1__t");
    expect(unit.source).not.toContain("__mori_p_2__t");
    // Backtick variable name uses sanitized alias and backticked ref.
    expect(unit.source).toContain("type_of(`my var`)");
    expect(unit.source).toContain('mori_store["my var"]');
  });
});
