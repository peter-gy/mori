/**
 * Moving, removing and creating a notebook file while another editor replaces it by
 * renaming its own entry over the path, the interleavings `specs/FileMove.tla.ts` models.
 * The file system is real. A barrier lets the editor act just before or just after the
 * first rename.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Files from "../src/Files.ts";
import type * as Names from "../src/internal/names.ts";

/** Work the barrier runs once, before or after the first rename or unlink. */
const barrier = vi.hoisted(() => {
  type Step = "before" | "after" | "unlink" | "unlinked";
  const steps = new Map<Step, () => Promise<void>>();
  const at = async (step: Step) => {
    const work = steps.get(step);
    steps.delete(step);
    await work?.();
  };
  return { steps, at };
});

vi.mock("../src/internal/names.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Names>();

  return {
    ...actual,
    renameExclusive: async (from: string, to: string) => {
      await barrier.at("before");
      await actual.renameExclusive(from, to);
      await barrier.at("after");
    },
  };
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
  barrier.steps.clear();
  await NodeFs.rm(root, { recursive: true, force: true });
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const unlink = async (path: string) => {
    await barrier.at("unlink");
    await actual.unlink(path);
    await barrier.at("unlinked");
  };

  return { ...actual, unlink, default: { ...actual, unlink } };
});

/** The editor saves by renaming its own file with `text` over `a.js`. */
const editorReplaces =
  (text = "replacement") =>
  async () => {
    await NodeFs.writeFile(at(".editor-swap"), text);
    await NodeFs.rename(at(".editor-swap"), at("a.js"));
  };
/** The text of every file in the project by name, with a conflict copy's random part as `*`. */
const files = async () => {
  const names = (await NodeFs.readdir(root)).sort();
  const texts = await Promise.all(
    names.map((name) => NodeFs.readFile(at(name), "utf8")),
  );
  return Object.fromEntries(
    names.map((name, index) => [
      name.replace(/\.[0-9a-f]{16}\.conflict$/, ".*.conflict"),
      texts[index],
    ]),
  );
};
const kind = async (name: string) => {
  const stat = await NodeFs.lstat(at(name));
  return stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "directory" : "file";
};

describe("a move while another editor replaces the file", () => {
  it("keeps their replacement when it lands just after the move renamed the file", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("after", editorReplaces());

    expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
      kind: "moved",
      file,
    });
    expect(await files()).toEqual({ "a.js": "replacement", "b.js": "a" });
  });

  it("moves nothing and keeps their replacement when it lands as the move starts", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("before", editorReplaces());

    expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
      kind: "conflict",
      gone: false,
      copies: [],
    });
    expect(await files()).toEqual({ "a.js": "replacement" });
  });

  it("keeps both replacements when another lands before the move gives the first back", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("before", editorReplaces());
    barrier.steps.set("after", editorReplaces("newer"));

    const moved = await Files.move(root, "a.js", "b.js", { file, text: "a" });

    expect(moved).toEqual({
      kind: "conflict",
      gone: false,
      copies: [expect.stringMatching(/^a\.js\.[0-9a-f]{16}\.conflict$/)],
    });
    expect(
      await NodeFs.readFile(
        at(moved.kind === "conflict" ? (moved.copies[0] ?? "") : ""),
        "utf8",
      ),
    ).toBe("replacement");
    expect(await files()).toEqual({
      "a.js": "newer",
      "a.js.*.conflict": "replacement",
    });
  });

  it("keeps the moved file's identity", async () => {
    const file = await Files.create(root, "a.js", "a");

    expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
      kind: "moved",
      file,
    });
    const { dev, ino, birthtimeNs } = await NodeFs.lstat(at("b.js"), { bigint: true });
    expect({ dev, ino, birthtimeNs }).toEqual(file);
  });

  it("refuses a destination another file holds and leaves both files", async () => {
    const file = await Files.create(root, "a.js", "a");
    await NodeFs.writeFile(at("b.js"), "b");

    await expect(
      Files.move(root, "a.js", "b.js", { file, text: "a" }),
    ).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(await files()).toEqual({ "a.js": "a", "b.js": "b" });
  });
});

describe("a move of an entry that is not a regular file", () => {
  it("refuses a symbolic link and leaves it as it was", async () => {
    await NodeFs.writeFile(at("real.js"), "a");
    await NodeFs.symlink("real.js", at("link.js"));

    await expect(Files.move(root, "link.js", "b.js", undefined)).rejects.toThrow(
      "link.js is not a regular file",
    );
    expect(await kind("link.js")).toBe("link");
    expect((await NodeFs.readdir(root)).sort()).toEqual(["link.js", "real.js"]);
  });

  it("refuses a directory and leaves it as it was", async () => {
    await NodeFs.mkdir(at("a.js"));

    await expect(Files.move(root, "a.js", "b.js", undefined)).rejects.toThrow(
      "a.js is not a regular file",
    );
    expect(await kind("a.js")).toBe("directory");
    expect(await NodeFs.readdir(root)).toEqual(["a.js"]);
  });

  it("puts back a directory that replaced the file as the move starts", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("before", async () => {
      await NodeFs.rm(at("a.js"));
      await NodeFs.mkdir(at("a.js"));
    });

    expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
      kind: "conflict",
      gone: false,
      copies: [],
    });
    expect(await kind("a.js")).toBe("directory");
    expect(await NodeFs.readdir(root)).toEqual(["a.js"]);
  });
});

const removeFile = () => NodeFs.rm(at("a.js"));
const conflict = { kind: "conflict", gone: false, copies: [] };

describe("a move of a file another program removed", () => {
  it.each(["before the move looks", "as the move starts"])(
    "answers that it is gone when it went %s",
    async (when) => {
      const file = await Files.create(root, "a.js", "a");
      if (when === "as the move starts") {
        barrier.steps.set("before", removeFile);
      } else {
        await removeFile();
      }
      expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
        ...conflict,
        gone: true,
      });
      expect(await files()).toEqual({});
    },
  );

  it("answers that it is gone when it went just after the move renamed it", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("after", () => NodeFs.rm(at("b.js")));

    expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
      ...conflict,
      gone: true,
    });
    expect(await files()).toEqual({});
  });

  it("answers that it is gone when its directory went", async () => {
    await NodeFs.mkdir(at("notes"));
    const file = await Files.create(root, "notes/a.js", "a");
    await NodeFs.rm(at("notes"), { recursive: true });

    expect(await Files.move(root, "notes/a.js", "b.js", { file, text: "a" })).toEqual({
      ...conflict,
      gone: true,
    });
  });
});

describe("a removal while another editor replaces the file", () => {
  it("removes the file and leaves nothing beside it", async () => {
    const file = await Files.create(root, "a.js", "a");

    expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual({
      kind: "removed",
    });
    expect(await files()).toEqual({});
  });

  it("leaves a file that replaced the one it was asked for", async () => {
    const file = await Files.create(root, "a.js", "a");
    await editorReplaces()();

    expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual(conflict);
    expect(await files()).toEqual({ "a.js": "replacement" });
  });

  it("gives back their replacement when it lands as the removal starts", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("before", editorReplaces());

    expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual(conflict);
    expect(await files()).toEqual({ "a.js": "replacement" });
  });

  it("keeps both replacements when another lands before it gives the first back", async () => {
    const file = await Files.create(root, "a.js", "a");
    barrier.steps.set("before", editorReplaces());
    barrier.steps.set("after", editorReplaces("newer"));

    expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual({
      ...conflict,
      copies: [expect.stringMatching(/^a\.js\.[0-9a-f]{16}\.conflict$/)],
    });
    expect(await files()).toEqual({
      "a.js": "newer",
      "a.js.*.conflict": "replacement",
    });
  });

  it("removes nothing once the file's directory went", async () => {
    await NodeFs.mkdir(at("notes"));
    const file = await Files.create(root, "notes/a.js", "a");
    await NodeFs.rm(at("notes"), { recursive: true });

    expect(await Files.remove(root, "notes/a.js", { file, text: "a" })).toEqual({
      kind: "removed",
    });
  });

  it.each([
    ["before the removal looks", undefined],
    ["just before it takes the file", "before"],
    ["just after it took the file", "after"],
    ["between its last look and the unlink", "unlink"],
    ["just after the unlink", "unlinked"],
  ] as const)("gives back what an editor wrote in place %s", async (_, step) => {
    const file = await Files.create(root, "a.js", "a");
    const editor = await NodeFs.open(at("a.js"), "r+");
    const writes = async () => void (await editor.write("theirs", 0));

    try {
      await (step === undefined ? writes() : barrier.steps.set(step, writes));
      expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual(conflict);
      expect(await files()).toEqual({ "a.js": "theirs" });

      // Bookmarks follow the file, so it goes back itself while it has a name.
      if (step !== "unlink" && step !== "unlinked") {
        const { ino } = await NodeFs.lstat(at("a.js"), { bigint: true });
        expect(ino).toBe(file.ino);
      }
    } finally {
      await editor.close();
    }
  });

  it("never takes a file off its path when it already holds another text", async () => {
    const file = await Files.create(root, "a.js", "a");
    let taken = false;
    await NodeFs.writeFile(at("a.js"), "theirs");
    barrier.steps.set("before", async () => {
      taken = true;
    });

    expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual(conflict);
    expect(taken).toBe(false);
  });
});

it("gives back the whole of a late write that takes the editor a moment", async () => {
  const file = await Files.create(root, "a.js", "a");
  const editor = await NodeFs.open(at("a.js"), "r+");
  let writing: Promise<void> | undefined;
  barrier.steps.set("unlink", async () => {
    await editor.truncate(0);
    writing = delay(5).then(async () => void (await editor.write("theirs", 0)));
  });

  try {
    expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual(conflict);
    expect(await files()).toEqual({ "a.js": "theirs" });
  } finally {
    await writing;
    await editor.close();
  }
});

it("keeps a late write beside a file that took the path since", async () => {
  const file = await Files.create(root, "a.js", "a");
  const editor = await NodeFs.open(at("a.js"), "r+");
  barrier.steps.set("unlink", async () => {
    await editor.write("theirs", 0);
    await NodeFs.writeFile(at("a.js"), "newer");
  });

  try {
    expect(await Files.remove(root, "a.js", { file, text: "a" })).toEqual({
      ...conflict,
      copies: [expect.stringMatching(/^a\.js\.[0-9a-f]{16}\.conflict$/)],
    });
    expect(await files()).toEqual({ "a.js": "newer", "a.js.*.conflict": "theirs" });
  } finally {
    await editor.close();
  }
});

describe("a create that stops halfway", () => {
  it("shows no file before its whole text is there, and leaves none when it fails", async () => {
    let seen: ReadonlyArray<string> = [];
    barrier.steps.set("before", async () => {
      seen = await NodeFs.readdir(root);
      throw new Error("The disk is full");
    });

    await expect(Files.create(root, "a.js", "a")).rejects.toThrow("The disk is full");
    expect(seen).toHaveLength(1);
    expect(seen.every(Files.reserved)).toBe(true);
    expect(await files()).toEqual({});
  });
});
