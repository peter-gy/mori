/**
 * Moving a notebook file while another editor replaces it by renaming its own file over
 * the path. The file system is real. A barrier lets the editor act at a chosen step of
 * the move.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Files from "../src/Files.ts";

/** Work the barrier runs once, before the move's first call of `operation`. */
const barrier = vi.hoisted(() => {
  const steps = new Map<"change" | "unlink", () => Promise<void>>();
  const before = async (step: "change" | "unlink") => {
    const work = steps.get(step);
    steps.delete(step);
    await work?.();
  };
  return { steps, before };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const { before } = barrier;
  const overrides = {
    rename: async (...args: Parameters<typeof actual.rename>) => {
      await before("change");
      return actual.rename(...args);
    },
    link: async (...args: Parameters<typeof actual.link>) => {
      await before("change");
      return actual.link(...args);
    },
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      await before("unlink");
      return actual.unlink(...args);
    },
  };

  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
});

let root: string;
const at = (name: string) => NodePath.join(root, name);

beforeEach(async () => {
  root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-move-")),
  );
  barrier.steps.clear();
});

afterEach(async () => {
  await NodeFs.rm(root, { recursive: true, force: true });
});

/** The editor saves by renaming its own file over `a.js`. */
const editorReplaces = async () => {
  barrier.steps.clear();
  await NodeFs.writeFile(at(".editor-swap"), "replacement");
  await NodeFs.rename(at(".editor-swap"), at("a.js"));
};
/** The text of every file in the project by name. */
const files = async () => {
  const names = (await NodeFs.readdir(root)).sort();
  const texts = await Promise.all(
    names.map((name) => NodeFs.readFile(at(name), "utf8")),
  );
  return Object.fromEntries(names.map((name, index) => [name, texts[index]]));
};

describe("a move while another editor replaces the file", () => {
  it("keeps their replacement when it lands just before the move lets go of the old name", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("unlink", editorReplaces);

    expect(await Files.move(root, "a.js", "b.js", file)).toBe(true);
    expect(await files()).toEqual({ "a.js": "replacement", "b.js": "a" });
  });

  it("moves nothing and keeps their replacement when it lands as the move starts", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("change", editorReplaces);

    expect(await Files.move(root, "a.js", "b.js", file)).toBe(false);
    expect(await files()).toEqual({ "a.js": "replacement" });
  });

  it("keeps the moved file's identity", async () => {
    const file = await Files.create(root, "a.js", "a");

    expect(await Files.move(root, "a.js", "b.js", file)).toBe(true);
    const { dev, ino, birthtimeNs } = await NodeFs.lstat(at("b.js"), { bigint: true });
    expect({ dev, ino, birthtimeNs }).toEqual(file);
  });

  it("refuses a destination another file holds and leaves both files", async () => {
    const file = await Files.create(root, "a.js", "a");
    await NodeFs.writeFile(at("b.js"), "b");

    await expect(Files.move(root, "a.js", "b.js", file)).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(await files()).toEqual({ "a.js": "a", "b.js": "b" });
  });
});
