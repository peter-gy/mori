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

/** Runs `attempt` while the root refuses to have its files removed. */
async function locked<A>(attempt: () => Promise<A>) {
  await NodeFs.chmod(root, 0o500);

  try {
    return await attempt();
  } finally {
    await NodeFs.chmod(root, 0o700);
  }
}

describe("a store's ledger", () => {
  it("removes the file it recorded for the notebook and releases its path", async () => {
    const ledger = Files.ledger();

    ledger.own("a.js", await Files.create(root, "a.js", "a"));

    expect(await ledger.delete(root, "n1", "a.js")).toBe("a.js");
    expect(await exists("a.js")).toBe(false);
  });

  it("removes nothing once another program replaced the file, and releases its path", async () => {
    const ledger = Files.ledger();

    ledger.own("a.js", await Files.create(root, "a.js", "a"));
    await NodeFs.rm(NodePath.join(root, "a.js"));
    await NodeFs.writeFile(NodePath.join(root, "a.js"), "theirs");

    expect(await ledger.delete(root, "n1", "a.js")).toBe("a.js");
    expect(await NodeFs.readFile(NodePath.join(root, "a.js"), "utf8")).toBe("theirs");
  });

  it("removes the file a save replaced, once the store recorded it", async () => {
    const ledger = Files.ledger();

    ledger.own("a.js", await Files.create(root, "a.js", "a"));
    const saved = await Files.save(root, "a.js", "saved", undefined, undefined);
    if (saved.kind !== "saved") {
      throw new Error("The save did not save");
    }
    ledger.refresh("a.js", saved.file);

    expect(await ledger.delete(root, "n1", "a.js")).toBe("a.js");
    expect(await exists("a.js")).toBe(false);
  });

  it("removes a moved file at the path it moved to", async () => {
    const ledger = Files.ledger();

    const file = await Files.create(root, "a.js", "a");
    ledger.own("a.js", file);
    await Files.move(root, "a.js", "b.js", file);
    ledger.move("a.js", "b.js");

    expect(await ledger.delete(root, "n1", "a.js")).toBeNull();
    expect(await ledger.delete(root, "n1", "b.js")).toBe("b.js");
    expect(await exists("b.js")).toBe(false);
  });

  it("owes a failed deletion, and retries it with what it recorded once the notebook left", async () => {
    const ledger = Files.ledger();

    ledger.own("a.js", await Files.create(root, "a.js", "a"));
    await expect(locked(() => ledger.delete(root, "n1", "a.js"))).rejects.toThrow();

    // The catalog no longer lists the notebook, so the retry names no path.
    expect(await ledger.delete(root, "n1", null)).toBe("a.js");
    expect(await exists("a.js")).toBe(false);
  });

  it("removes what a notebook that stayed listed holds now, after a refused deletion and a save", async () => {
    const ledger = Files.ledger();

    ledger.own("a.js", await Files.create(root, "a.js", "a"));
    await expect(locked(() => ledger.delete(root, "n1", "a.js"))).rejects.toThrow();
    const saved = await Files.save(root, "a.js", "saved", undefined, undefined);
    if (saved.kind !== "saved") {
      throw new Error("The save did not save");
    }
    ledger.refresh("a.js", saved.file);

    expect(await ledger.delete(root, "n1", "a.js")).toBe("a.js");
    expect(await exists("a.js")).toBe(false);
  });

  it("removes what a notebook that stayed listed holds now, after a refused deletion and a move", async () => {
    const ledger = Files.ledger();

    const file = await Files.create(root, "a.js", "a");
    ledger.own("a.js", file);
    await expect(locked(() => ledger.delete(root, "n1", "a.js"))).rejects.toThrow();
    await Files.move(root, "a.js", "b.js", file);
    ledger.move("a.js", "b.js");

    expect(await ledger.delete(root, "n1", "b.js")).toBe("b.js");
    expect(await exists("b.js")).toBe(false);
  });

  it("leaves a later handout of the path to its own notebook", async () => {
    const ledger = Files.ledger();

    ledger.own("a.js", await Files.create(root, "a.js", "a"));
    await expect(locked(() => ledger.delete(root, "n1", "a.js"))).rejects.toThrow();
    // The file goes another way, and the store gives the path to a new notebook.
    await NodeFs.rm(NodePath.join(root, "a.js"));
    ledger.own("a.js", await Files.create(root, "a.js", "b"));

    expect(await ledger.delete(root, "n1", null)).toBeNull();
    expect(await NodeFs.readFile(NodePath.join(root, "a.js"), "utf8")).toBe("b");
    expect(await ledger.delete(root, "n2", "a.js")).toBe("a.js");
    expect(await exists("a.js")).toBe(false);
  });

  it("releases nothing for a notebook it never gave the path", async () => {
    const ledger = Files.ledger();

    ledger.own("a.js", await Files.create(root, "a.js", "a"));
    expect(await ledger.delete(root, "n1", "a.js")).toBe("a.js");
    await NodeFs.writeFile(NodePath.join(root, "a.js"), "theirs");

    expect(await ledger.delete(root, "n2", "a.js")).toBeNull();
    expect(await NodeFs.readFile(NodePath.join(root, "a.js"), "utf8")).toBe("theirs");
  });
});

describe("moving a notebook file", () => {
  it("moves the file the store recorded", async () => {
    const file = await Files.create(root, "a.js", "a");

    expect(await Files.move(root, "a.js", "b.js", file)).toEqual({ kind: "moved" });
    expect(await NodeFs.readFile(NodePath.join(root, "b.js"), "utf8")).toBe("a");
    expect(await exists("a.js")).toBe(false);
  });

  it("moves nothing once another program replaced the file the store recorded", async () => {
    const file = await Files.create(root, "a.js", "a");
    const replacement = NodePath.join(root, "a.js.new");
    await NodeFs.writeFile(replacement, "theirs");
    await NodeFs.rename(replacement, NodePath.join(root, "a.js"));

    expect(await Files.move(root, "a.js", "b.js", file)).toEqual({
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
