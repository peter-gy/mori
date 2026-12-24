/**
 * Saving through the C library each system offers. A stand-in for koffi narrows the
 * library the way some systems ship it: musl before 1.2.6, as in Alpine 3.22, exports
 * `syscall` and `flock` but no `renameat2`.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Koffi from "koffi";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const library = vi.hoisted(() => ({
  /** Whether the library loads, and the functions it exports when they are limited. */
  loads: true,
  exports: undefined as ReadonlyArray<string> | undefined,
}));

vi.mock("koffi", async (importOriginal) => {
  const { default: koffi } = await importOriginal<typeof Koffi>();
  const load = (...args: Parameters<typeof koffi.load>) => {
    if (!library.loads) {
      throw new Error("Failed to load shared library");
    }
    const lib = koffi.load(...args);
    const func = (signature: string) => {
      const name = /(\w+)\s*\(/.exec(signature)?.[1] ?? "";

      if (library.exports !== undefined && !library.exports.includes(name)) {
        throw new Error(`Cannot find function '${name}' in shared library`);
      }
      return lib.func(signature);
    };
    return { func };
  };

  return { default: { ...koffi, load } };
});

let root: string;

beforeEach(async () => {
  vi.resetModules();
  library.loads = true;
  library.exports = undefined;
  root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-calls-")),
  );
});

afterEach(async () => {
  library.loads = true;
  library.exports = undefined;
  await NodeFs.rm(root, { recursive: true, force: true });
});

/** Saves `a.js` once with a fresh copy of the module, which binds the library anew. */
const saveOnce = async () => {
  const Files = await import("../src/Files.ts");
  await NodeFs.writeFile(NodePath.join(root, "a.js"), "base");
  const base = await Files.read(root, "a.js");

  return Files.save(root, "a.js", "saved", base ?? undefined, undefined);
};

it.runIf(process.platform === "linux")(
  "saves and moves through a C library that exports no renameat2",
  async () => {
    library.exports = ["syscall"];
    const Files = await import("../src/Files.ts");

    expect(await saveOnce()).toMatchObject({ kind: "saved" });
    expect(await Files.move(root, "a.js", "b.js", undefined)).toMatchObject({
      kind: "moved",
    });
    expect(await NodeFs.readdir(root)).toEqual(["b.js"]);
  },
);

it("names what it needs when it cannot reach the C library", async () => {
  library.loads = false;

  await expect(saveOnce()).rejects.toThrow(
    `mori saves and moves document files through the system's C library, which it could not reach on ${process.platform} ${process.arch}: Failed to load shared library. It needs macOS, or Linux with glibc or musl on x64, ia32, arm, ppc64, arm64, riscv64, loong64.`,
  );
  expect(await NodeFs.readFile(NodePath.join(root, "a.js"), "utf8")).toBe("base");
});
