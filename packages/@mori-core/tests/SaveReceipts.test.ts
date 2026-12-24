import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as SaveReceipts from "../src/SaveReceipts.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Files from "../src/Files.ts";
import type * as Names from "../src/internal/names.ts";

/** Hooks that run as a save opens its prepared file and exchanges it into place. */
const disk = vi.hoisted(() => ({
  open: undefined as ((path: string) => Promise<void>) | undefined,
  exchange: undefined as ((a: string, b: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      await disk.open?.(String(args[0]));
      return actual.open(...args);
    },
  };
});

vi.mock("../src/internal/names.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Names>();

  return {
    ...actual,
    exchange: async (a: string, b: string) => {
      await disk.exchange?.(a, b);
      return actual.exchange(a, b);
    },
  };
});

// Receipts name files by birth time, which some filesystems do not report.
const birthTimes =
  (await NodeFs.stat(NodeOs.tmpdir(), { bigint: true })).birthtimeNs > 0n;

let root: string;
let state: string;

beforeEach(async () => {
  disk.open = undefined;
  disk.exchange = undefined;
  const base = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-receipts-")),
  );
  root = NodePath.join(base, "project");
  state = NodePath.join(base, "state");
  await NodeFs.mkdir(root);
});

afterEach(async () => {
  disk.open = undefined;
  disk.exchange = undefined;
  await NodeFs.rm(NodePath.dirname(root), { recursive: true, force: true });
});

const receipts = () => NodePath.join(state, "notebook-sources-v1");

/** The location key the gateway derives for `path` in the project. */
const location = async (path: string) =>
  SaveReceipts.hash([
    SaveReceipts.projectKey(root, await NodeFs.lstat(root, { bigint: true }))!,
    path,
  ]);

const keyOf = async (full: string) =>
  SaveReceipts.fileKey(await NodeFs.lstat(full, { bigint: true }))!;

/** The first file in the save lineage of the file now at `path`, as the gateway reads it. */
const originAt = async (path: string) =>
  SaveReceipts.origin(
    state,
    await location(path),
    await keyOf(NodePath.join(root, path)),
  );

/** Saves `text` over the revision the store last read at `path`. */
const save = async (path: string, text: string) => {
  const expected = await Files.read(root, path);
  return Files.save(root, path, text, expected ?? undefined, undefined, state);
};

const listed = () => NodeFs.readdir(receipts()).catch(() => []);

describe.runIf(birthTimes)("save receipts", () => {
  it("links the prepared file to the file it replaces before installing it", async () => {
    await Files.create(root, "a.py", "first");
    const first = await keyOf(NodePath.join(root, "a.py"));
    const here = await location("a.py");
    let atInstall: string | undefined;

    disk.exchange = async (prepared, path) => {
      if (path === NodePath.join(root, "a.py") && atInstall === undefined) {
        atInstall = await SaveReceipts.origin(state, here, await keyOf(prepared));
      }
    };

    expect((await save("a.py", "second")).kind).toBe("saved");
    expect(atInstall).toBe(first);
    expect(await originAt("a.py")).toBe(first);
  });

  it("removes the replaced file's receipt and keeps the first file as the origin", async () => {
    await Files.create(root, "a.py", "first");
    const first = await keyOf(NodePath.join(root, "a.py"));

    await save("a.py", "second");
    const second = await keyOf(NodePath.join(root, "a.py"));
    await save("a.py", "third");
    const third = await keyOf(NodePath.join(root, "a.py"));

    expect(await originAt("a.py")).toBe(first);
    expect(await SaveReceipts.origin(state, await location("a.py"), second)).toBe(
      second,
    );
    expect(await listed()).toEqual([
      SaveReceipts.hash([await location("a.py"), third]),
    ]);
  });

  it("leaves no receipt and keeps the file when installing the save fails", async () => {
    await Files.create(root, "a.py", "first");
    const first = await keyOf(NodePath.join(root, "a.py"));
    await save("a.py", "second");
    const before = await listed();

    disk.exchange = async (prepared) => {
      if (prepared.endsWith(".tmp")) {
        throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
      }
    };

    await expect(save("a.py", "third")).rejects.toThrow("EIO");
    expect(await NodeFs.readFile(NodePath.join(root, "a.py"), "utf8")).toBe("second");
    expect(await listed()).toEqual(before);
    expect(await originAt("a.py")).toBe(first);
  });

  it("leaves no receipt when another program replaces the file during the save", async () => {
    await Files.create(root, "a.py", "first");
    await save("a.py", "second");
    const before = await listed();

    disk.open = async (path) => {
      if (path.endsWith(".tmp")) {
        disk.open = undefined;
        await NodeFs.rm(NodePath.join(root, "a.py"));
        await NodeFs.writeFile(NodePath.join(root, "a.py"), "theirs");
      }
    };

    expect(await save("a.py", "third")).toEqual({
      kind: "conflict",
      gone: false,
      copies: [],
      found: "theirs",
    });
    expect(await NodeFs.readFile(NodePath.join(root, "a.py"), "utf8")).toBe("theirs");
    expect(await listed()).toEqual(before);
  });

  describe("are honoured only while private to the current user", () => {
    it("writes none into a receipt directory others can read", async () => {
      await NodeFs.mkdir(receipts(), { recursive: true, mode: 0o700 });
      await NodeFs.chmod(receipts(), 0o755);
      await Files.create(root, "a.py", "first");

      expect((await save("a.py", "second")).kind).toBe("saved");
      expect(await listed()).toEqual([]);
      expect(await originAt("a.py")).toBe(await keyOf(NodePath.join(root, "a.py")));
    });

    it("ignores a receipt once its directory opens to others", async () => {
      await Files.create(root, "a.py", "first");
      await save("a.py", "second");
      await NodeFs.chmod(receipts(), 0o755);

      expect(await originAt("a.py")).toBe(await keyOf(NodePath.join(root, "a.py")));
    });

    it("ignores a receipt file others can read", async () => {
      await Files.create(root, "a.py", "first");
      await save("a.py", "second");
      const [name] = await listed();
      await NodeFs.chmod(NodePath.join(receipts(), name), 0o644);

      expect(await originAt("a.py")).toBe(await keyOf(NodePath.join(root, "a.py")));
    });

    it("ignores a receipt directory reached through a symbolic link", async () => {
      await Files.create(root, "a.py", "first");
      await save("a.py", "second");
      const moved = NodePath.join(NodePath.dirname(state), "elsewhere");
      await NodeFs.rename(receipts(), moved);
      await NodeFs.symlink(moved, receipts());

      expect(await originAt("a.py")).toBe(await keyOf(NodePath.join(root, "a.py")));
    });
  });
});
