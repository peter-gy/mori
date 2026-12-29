import * as NodeChildProcess from "node:child_process";
import * as NodeFsPromises from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";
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

async function compileTestObj(
  tc: Toolchain.Toolchain,
  artifacts: Worker.Artifacts,
  tmpDir: string,
  name: string,
  source: string,
): Promise<{
  readonly code: number;
  readonly objPath: string;
  readonly stderr: string;
}> {
  const srcPath = NodePath.join(tmpDir, `${name}.mojo`);
  const objPath = NodePath.join(tmpDir, `${name}.o`);

  await NodeFsPromises.writeFile(srcPath, source, "utf8");

  return new Promise((resolve) => {
    const p = NodeChildProcess.spawn(
      tc.mojo,
      ["build", "--emit", "object", "-O3", "-I", artifacts.dir, "-o", objPath, srcPath],
      { env: Toolchain.buildEnv(tc), stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";

    p.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf8");
    });
    p.on("close", (code) => resolve({ code: code ?? 1, objPath, stderr }));
  });
}

describe.skipIf(toolchain === null)("Mojo ORC JIT worker", () => {
  it("reloads units idempotently, keeps rodata strings and fn pointers alive, stores owning pointer structs, and truncates UTF-8 safely", async () => {
    const tc = toolchain!;
    const tmpDir = await NodeFsPromises.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-mojo-wtest-"),
    );
    const consoleChunks: Array<{
      readonly executionId: string;
      readonly text: string;
    }> = [];
    const retireChunks: Array<string> = [];
    const resets: Array<string> = [];
    const worker = await Worker.spawn(tc, {
      console: (executionId, _stream, text) => {
        consoleChunks.push({ executionId, text });
      },
      retireOutput: (_stream, text) => retireChunks.push(text),
      reset: (reason) => resets.push(reason),
      exit: (reason) => resets.push(reason),
    });

    try {
      // Produces long literal String (>23B rodata), FnBox, Tracked, OwningBuf, and long UTF-8 emoji string.
      const u1 = await compileTestObj(
        tc,
        worker.artifacts,
        tmpDir,
        "u1",
        `from std.memory import Layout, MutPointer, ThinAllocation, alloc, dealloc
from mori_rt import mori_store, mori_get, mori_error

@fieldwise_init
struct FnBox(Copyable, Writable):
    var f: def(Int) thin -> Int
    def write_to[W: Writer](self, mut writer: W):
        writer.write("FnBox")

struct Tracked(Movable):
    var id: Int
    def __init__(out self, id: Int):
        self.id = id
    def __deinit__(deinit self):
        print("DEL_TRACKED", self.id)

struct OwningBuf(Movable):
    var ptr: MutPointer[Int, MutUnsafeUntrackedOrigin]
    var count: Int
    def __init__(out self, n: Int):
        var a = alloc(Layout[Int](length=n))
        self.ptr = a^.unsafe_leak()
        self.count = n
        for i in range(n):
            self.ptr[unsafe_offset=i] = i * 10
    def __deinit__(deinit self):
        print("DEL_OWNING_BUF", self.count)
        var thin = ThinAllocation[Int](unsafe_owned_ptr=self.ptr)
        dealloc(thin^.unsafe_with_layout(Layout[Int](length=self.count)))

def my_fn(x: Int) -> Int:
    return x * 10 + 7

@export("u1_produce")
def u1_produce(ctx: Int) abi(.c) -> Int:
    try:
        var s = String("this is a static rodata string longer than 23 bytes from unit 1")
        var fb = FnBox(my_fn)
        var tr = Tracked(1)
        var emoji = String("a")
        for _ in range(60):
            emoji += "🔥"
        var st: StaticString = "static_ok"
        var buf = OwningBuf(3)
        mori_store["s"](ctx, 0, 101, s^)
        mori_store["fb"](ctx, 1, 102, fb^)
        mori_store["tr"](ctx, 2, 103, tr^)
        mori_store["emoji"](ctx, 3, 104, emoji^)
        mori_store["st"](ctx, 4, 105, st)
        mori_store["buf"](ctx, 8, 106, buf^)
        print("PRODUCED")
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("u1_copy")
def u1_copy(ctx: Int) abi(.c) -> Int:
    try:
        ref s = mori_get[String](ctx, 0, 101, "s")
        ref fb = mori_get[FnBox](ctx, 1, 102, "fb")
        ref buf = mori_get[OwningBuf](ctx, 8, 106, "buf")
        var kept_s = s.copy()
        var kept_fb = fb.copy()
        var buf_last = buf.ptr[unsafe_offset=buf.count - 1]
        mori_store["kept_s"](ctx, 5, 201, kept_s^)
        mori_store["kept_fb"](ctx, 6, 202, kept_fb^)
        mori_store["buf_last"](ctx, 9, 204, buf_last)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("u1_verify_after_forget")
def u1_verify(ctx: Int) abi(.c) -> Int:
    try:
        ref kept_s = mori_get[String](ctx, 5, 201, "kept_s")
        ref kept_fb = mori_get[FnBox](ctx, 6, 202, "kept_fb")
        var ans = kept_fb.f(5)
        print("KEPT:", kept_s, "ANS:", ans)
        mori_store["ans"](ctx, 7, 203, ans)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("u1_read_missing")
def u1_read_missing(ctx: Int) abi(.c) -> Int:
    try:
        ref missing = mori_get[Int](ctx, 99, 999, "missing_var")
        print(missing)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("u1_read_wrong_hash")
def u1_read_wrong_hash(ctx: Int) abi(.c) -> Int:
    try:
        ref stale = mori_get[Int](ctx, 7, 999999, "ans")
        print(stale)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1
`,
      );

      expect(u1.code, u1.stderr).toBe(0);
      await worker.loadObject("unit-1", u1.objPath);
      // Reloading the same unit key must be an idempotent no-op.
      await worker.loadObject("unit-1", u1.objPath);
      expect((await worker.stats()).loadedUnits).toBe(1);

      const r1 = await worker.runCell({
        executionId: "e1",
        symbol: "u1_produce",
        retireSlots: [],
      });

      expect(r1.status).toBe("succeeded");
      if (r1.status === "succeeded") {
        // Long multibyte UTF-8 string truncates cleanly on a codepoint boundary.
        const emojiSlot = r1.slots.find((s) => s.slot === 3);

        expect(emojiSlot?.preview.endsWith("...")).toBe(true);
        expect(emojiSlot?.preview.includes("🔥")).toBe(true);
        expect(r1.slots.find((s) => s.slot === 4)?.typeName).toBe("StaticString");
      }

      const rCopy = await worker.runCell({
        executionId: "e2",
        symbol: "u1_copy",
        retireSlots: [],
      });

      expect(rCopy.status).toBe("succeeded");
      if (rCopy.status === "succeeded") {
        // Owning user struct with raw MutPointer was stored and read downstream.
        expect(rCopy.slots.find((s) => s.slot === 9)?.preview).toBe("20");
      }

      // Forget producer slots: destructors run once while copied string and fn pointer survive.
      await worker.forgetSlots([0, 1, 2, 8]);
      const rVerify = await worker.runCell({
        executionId: "e3",
        symbol: "u1_verify_after_forget",
        retireSlots: [],
      });

      expect(rVerify.status).toBe("succeeded");
      const e3Out = consoleChunks
        .flatMap((c) => (c.executionId === "e3" ? [c.text] : []))
        .join("");

      expect(e3Out).toContain("static rodata string longer than 23 bytes");
      expect(e3Out).toContain("ANS: 57");
      // Destructor prints during forgetSlots must not leak into the next cell's console.
      expect(e3Out).not.toContain("DEL_TRACKED");
      expect(e3Out).not.toContain("DEL_OWNING_BUF");
      const retiredText = retireChunks.join("");

      expect(retiredText).toContain("DEL_TRACKED 1");
      expect(retiredText.match(/DEL_OWNING_BUF 3/g)).toHaveLength(1);

      // Checked reads on missing slots and mismatched type hashes fail cleanly without crashing.
      const rMiss = await worker.runCell({
        executionId: "e4",
        symbol: "u1_read_missing",
        retireSlots: [],
      });

      expect(rMiss).toMatchObject({
        status: "failed",
        failure: { message: expect.stringContaining("'missing_var' has no value") },
      });

      const rHash = await worker.runCell({
        executionId: "e5",
        symbol: "u1_read_wrong_hash",
        retireSlots: [],
      });

      expect(rHash).toMatchObject({
        status: "failed",
        failure: { message: expect.stringContaining("'ans' lost its value") },
      });

      expect(resets).toEqual([]);
    } finally {
      await worker.stop();
      await NodeFsPromises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("refuses borrowed Span, StringSpan, Pointer, and view-holding structs at compile time", async () => {
    const tc = toolchain!;
    const artifacts = await Worker.prepareArtifacts(tc);
    const tmpDir = await NodeFsPromises.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-mojo-views-"),
    );

    try {
      const cases: ReadonlyArray<readonly [string, string, string, string]> = [
        [
          "span_view",
          "view",
          "",
          "var anchor = 0\n    ref xs = mori_get[List[Int], origin_of(anchor)](ctx, 0, 1, 'xs')\n    var view = Span(xs)\n    anchor = 1",
        ],
        [
          "span_holder",
          "holder",
          `struct SpanHolder[o: ImmOrigin](Copyable):
    var s: Span[Int, Self.o]
    def __init__(out self, s: Span[Int, Self.o]):
        self.s = s
`,
          "var anchor = 0\n    ref xs = mori_get[List[Int], origin_of(anchor)](ctx, 0, 1, 'xs')\n    var holder = SpanHolder(Span(xs))\n    anchor = 1",
        ],
        [
          "list_of_span",
          "views",
          "",
          "var anchor = 0\n    ref xs = mori_get[List[Int], origin_of(anchor)](ctx, 0, 1, 'xs')\n    var sp = Span(xs)\n    var views = List[type_of(sp)]()\n    views.append(sp)\n    anchor = 1",
        ],
        [
          "str_slice",
          "slice",
          "",
          "var anchor = 0\n    ref s = mori_get[String, origin_of(anchor)](ctx, 0, 1, 's')\n    var slice = s[byte=0:4]\n    anchor = 1",
        ],
        [
          "raw_ptr",
          "ptr",
          "",
          "var anchor = 0\n    ref xs = mori_get[List[Int], origin_of(anchor)](ctx, 0, 1, 'xs')\n    var ptr = Pointer(to=xs[0])\n    anchor = 1",
        ],
        [
          "imm_ptr_holder",
          "ptr_holder",
          `struct PtrHolder[o: ImmOrigin](Copyable):
    var p: Pointer[Int, Self.o]
    def __init__(out self, p: Pointer[Int, Self.o]):
        self.p = p
`,
          "var anchor = 0\n    ref xs = mori_get[List[Int], origin_of(anchor)](ctx, 0, 1, 'xs')\n    var ptr_holder = PtrHolder(Pointer(to=xs[0]))\n    anchor = 1",
        ],
      ];

      for (const [name, varName, decl, body] of cases) {
        const res = await compileTestObj(
          tc,
          artifacts,
          tmpDir,
          name,
          `from std.memory import Pointer
from mori_rt import mori_store, mori_get

${decl}
@export("${name}")
def run(ctx: Int) abi(.c) -> Int:
  try:
    ${body}
    mori_store["${varName}"](ctx, 1, 2, ${varName}^)
    return 0
  except:
    return -1
`,
        );

        expect(res.code).not.toBe(0);
        expect(
          res.stderr.includes(`Cannot store '${varName}' across cells`) ||
            res.stderr.includes("use of invalidated interior reference"),
          res.stderr,
        ).toBe(true);
      }
    } finally {
      await NodeFsPromises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("streams output without newline, gives input() immediate EOF, interrupts first and later Python cells keeping values, and resets on tight loop or crashing destructor", async () => {
    const tc = toolchain!;
    const tmpDir = await NodeFsPromises.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-mojo-int-"),
    );
    const artifacts = await Worker.prepareArtifacts(tc);

    try {
      const unit = await compileTestObj(
        tc,
        artifacts,
        tmpDir,
        "io_int",
        `from std.os import abort
from std.python import Python
from std.time import sleep
from mori_rt import mori_store, mori_get, mori_error

struct Bomb(Movable):
    var x: Int
    def __init__(out self, x: Int):
        self.x = x
    def __deinit__(deinit self):
        abort("dtor boom")

@export("c_stream_and_eof")
def c_stream_and_eof(ctx: Int) abi(.c) -> Int:
    try:
        print("part1", end="")
        sleep(0.15)
        var got_eof = False
        var line = String("")
        try:
            line = input("? ")
        except:
            got_eof = True
        var status = String("eof") if (got_eof or line.byte_length() == 0) else line
        var keep = 4242
        mori_store["status"](ctx, 0, 1, status^)
        mori_store["keep"](ctx, 1, 2, keep)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("c_py_sleep")
def c_py_sleep(ctx: Int) abi(.c) -> Int:
    try:
        var py_time = Python.import_module("time")
        print("PY_SLEEPING")
        _ = py_time.sleep(5)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("c_py_sleep_again")
def c_py_sleep_again(ctx: Int) abi(.c) -> Int:
    try:
        var py_time = Python.import_module("time")
        print("PY_SLEEPING_AGAIN")
        _ = py_time.sleep(5)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("c_read_keep")
def c_read_keep(ctx: Int) abi(.c) -> Int:
    try:
        ref keep = mori_get[Int](ctx, 1, 2, "keep")
        var out = keep + 1
        mori_store["out"](ctx, 2, 3, out)
        return 0
    except e:
        mori_error(ctx, String(e))
        return -1

@export("c_tight_loop")
def c_tight_loop(ctx: Int) abi(.c) -> Int:
    print("SPINNING")
    var x = 0
    while True:
        x = x ^ 1
        if x == 2:
            break
    return x

@export("c_make_bomb")
def c_make_bomb(ctx: Int) abi(.c) -> Int:
    var b = Bomb(1)
    mori_store["bomb"](ctx, 3, 4, b^)
    return 0
`,
      );

      expect(unit.code, unit.stderr).toBe(0);

      // Part 1: streaming output, EOF on input(), Python SIGINT on first & later cell, and tight-loop reset.
      const resets: Array<string> = [];
      let sawPart1At = 0;
      let sawPyFirst = false;
      let sawPyAgain = false;
      let sawSpinning = false;
      const workers: Array<Worker.Worker> = [];
      const worker = await Worker.spawn(tc, {
        console: (_id, _stream, text) => {
          if (text.includes("part1") && sawPart1At === 0) {
            sawPart1At = performance.now();
          }
          if (text.includes("PY_SLEEPING_AGAIN") && !sawPyAgain) {
            sawPyAgain = true;
            setTimeout(() => workers[0]?.interrupt(1000), 40);
          } else if (text.includes("PY_SLEEPING") && !sawPyFirst) {
            sawPyFirst = true;
            setTimeout(() => workers[0]?.interrupt(1000), 40);
          }
          if (text.includes("SPINNING") && !sawSpinning) {
            sawSpinning = true;
            setTimeout(() => workers[0]?.interrupt(200), 40);
          }
        },
        reset: (reason) => resets.push(reason),
        exit: (reason) => resets.push(reason),
      });

      workers.push(worker);

      await worker.loadObject("io-int", unit.objPath);

      const t0 = performance.now();
      const rIo = await worker.runCell({
        executionId: "io1",
        symbol: "c_stream_and_eof",
        retireSlots: [],
      });
      const ioTotalMs = performance.now() - t0;

      expect(rIo.status).toBe("succeeded");
      expect(sawPart1At).toBeGreaterThan(0);
      expect(sawPart1At - t0).toBeLessThan(ioTotalMs - 80);
      if (rIo.status === "succeeded") {
        expect(rIo.slots.find((s) => s.slot === 0)?.preview).toBe("eof");
      }

      // First Python cell (initializes CPython): SIGINT cancels cleanly without losing slots.
      const rPy1 = await worker.runCell({
        executionId: "py1",
        symbol: "c_py_sleep",
        retireSlots: [],
      });

      expect(rPy1.status).toBe("cancelled");
      expect(resets).toEqual([]);

      // Later Python cell (reuses saved CPython handler): SIGINT cancels cleanly without losing slots.
      const rPy2 = await worker.runCell({
        executionId: "py2",
        symbol: "c_py_sleep_again",
        retireSlots: [],
      });

      expect(rPy2.status).toBe("cancelled");
      expect(resets).toEqual([]);

      const rKeep = await worker.runCell({
        executionId: "keep1",
        symbol: "c_read_keep",
        retireSlots: [],
      });

      expect(rKeep.status).toBe("succeeded");
      if (rKeep.status === "succeeded") {
        expect(rKeep.slots[0]?.preview).toBe("4243");
      }

      // Tight native loop ignores Python's SIGINT handler, hitting SIGKILL after grace and resetting.
      const rSpin = await worker.runCell({
        executionId: "spin1",
        symbol: "c_tight_loop",
        retireSlots: [],
      });

      expect(rSpin.status).toBe("cancelled");
      expect(resets.length).toBe(1);
      expect(resets[0]).toContain("values of all cells are gone");
      await worker.stop();

      // Part 2: Crashing destructor during forgetSlots rejects pending request instead of hanging.
      const bombResets: Array<string> = [];
      const w2 = await Worker.spawn(tc, {
        console: () => undefined,
        reset: (reason) => bombResets.push(reason),
        exit: (reason) => bombResets.push(reason),
      });

      await w2.loadObject("io-int", unit.objPath);
      const rBomb = await w2.runCell({
        executionId: "b1",
        symbol: "c_make_bomb",
        retireSlots: [],
      });

      expect(rBomb.status).toBe("succeeded");
      await expect(w2.forgetSlots([3])).rejects.toThrow(/values of all cells are gone/);
      expect(bombResets.length).toBe(1);
      await w2.stop();
    } finally {
      await NodeFsPromises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
