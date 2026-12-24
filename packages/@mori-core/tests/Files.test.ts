import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import * as Files from "../src/Files.ts";

let root: string;

beforeEach(async () => {
  root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-files-")),
  );
});

afterEach(async () => {
  await NodeFs.chmod(root, 0o700);
  await NodeFs.rm(root, { recursive: true, force: true });
});

const exists = (path: string) =>
  NodeFs.access(NodePath.join(root, path)).then(
    () => true,
    () => false,
  );

describe("creating a notebook file", () => {
  it("refuses a path another file holds and leaves no file of its own", async () => {
    await NodeFs.writeFile(NodePath.join(root, "a.js"), "theirs");

    await expect(Files.create(root, "a.js", "ours")).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(await NodeFs.readdir(root)).toEqual(["a.js"]);
    expect(await NodeFs.readFile(NodePath.join(root, "a.js"), "utf8")).toBe("theirs");
  });
});

describe("moving a notebook file", () => {
  it("moves the file the store recorded", async () => {
    const file = await Files.create(root, "a.js", "a");

    expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
      kind: "moved",
      file,
    });
    expect(await NodeFs.readFile(NodePath.join(root, "b.js"), "utf8")).toBe("a");
    expect(await exists("a.js")).toBe(false);
  });

  it("moves nothing once another program replaced the file the store recorded", async () => {
    const file = await Files.create(root, "a.js", "a");
    const replacement = NodePath.join(root, "a.js.new");
    await NodeFs.writeFile(replacement, "theirs");
    await NodeFs.rename(replacement, NodePath.join(root, "a.js"));

    expect(await Files.move(root, "a.js", "b.js", { file, text: "a" })).toEqual({
      kind: "conflict",
      gone: false,
      copies: [],
    });
    expect(await NodeFs.readFile(NodePath.join(root, "a.js"), "utf8")).toBe("theirs");
    expect(await exists("b.js")).toBe(false);
  });
});

describe("the names saves keep beside a notebook", () => {
  it("are reserved whatever characters the notebook's own name holds", () => {
    expect(Files.reserved("a\nb.js.0123456789abcdef.conflict")).toBe(true);
    expect(Files.reserved(".a\nb.js.0123456789abcdef.tmp")).toBe(true);
    expect(Files.reserved("a\nb.js")).toBe(false);
  });
});
