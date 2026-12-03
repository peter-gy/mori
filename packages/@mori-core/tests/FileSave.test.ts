/**
 * Saving a notebook file while another program writes it in place, the interleavings
 * `specs/FileSave.tla.ts` models. The file system is real. A barrier lets the other
 * program write at a chosen step of the save.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Files from "../src/Files.ts";

/** Work the barrier runs at a step of the save, once. */
const steps = vi.hoisted(() => ({
  temporaryOpened: null as (() => Promise<void>) | null,
  renaming: null as (() => Promise<void>) | null,
}));

const once = async (step: "temporaryOpened" | "renaming") => {
  const work = steps[step];
  steps[step] = null;
  await work?.();
};

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const open: typeof actual.open = async (...args) => {
    const handle = await actual.open(...args);

    if (String(args[0]).endsWith(".tmp")) {
      await once("temporaryOpened");
    }

    return handle;
  };
  const rename: typeof actual.rename = async (...args) => {
    await once("renaming");

    return actual.rename(...args);
  };

  return { ...actual, open, rename, default: { ...actual, open, rename } };
});

let root: string;

beforeEach(async () => {
  root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-save-")),
  );
  steps.temporaryOpened = null;
  steps.renaming = null;
});

afterEach(async () => {
  await NodeFs.rm(root, { recursive: true, force: true });
});

const contents = () => NodeFs.readFile(NodePath.join(root, "a.py"), "utf8");
const peerWrites = () => NodeFs.writeFile(NodePath.join(root, "a.py"), "peer");

/** The file as the store read it before the save. */
const readBase = async () => {
  await NodeFs.writeFile(NodePath.join(root, "a.py"), "base");
  const base = await Files.read(root, "a.py");

  if (base === null) {
    throw new Error("The test file is missing");
  }

  return base;
};

describe("a save while another program writes the file in place", () => {
  it("answers a conflict and keeps their write when it lands as the save prepares", async () => {
    const base = await readBase();
    steps.temporaryOpened = peerWrites;

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("peer");
  });

  it("answers a conflict and keeps their write when it lands just before the rename", async () => {
    const base = await readBase();
    steps.renaming = peerWrites;

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("peer");
  });

  it("overwrites only the version it read when the user chose to overwrite", async () => {
    const base = await readBase();
    await NodeFs.writeFile(NodePath.join(root, "a.py"), "theirs");
    steps.renaming = peerWrites;

    const result = await Files.save(root, "a.py", "host", base, "overwrite");

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("peer");
  });

  it("saves when nothing else writes the file", async () => {
    const base = await readBase();

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "saved", text: "host" });
    expect(await contents()).toBe("host");
  });

  it("saves after their write, which replaced the file it saved over", async () => {
    const base = await readBase();
    const saved = await Files.save(root, "a.py", "host", base, undefined);

    if (saved.kind !== "saved") {
      throw new Error("The first save did not save");
    }
    await peerWrites();

    expect(await Files.save(root, "a.py", "again", saved, undefined)).toMatchObject({
      kind: "conflict",
    });
    expect(await contents()).toBe("peer");
  });
});

describe("a save of a file that is gone", () => {
  it("creates the file again when the user chose to overwrite", async () => {
    const base = await readBase();
    await NodeFs.rm(NodePath.join(root, "a.py"));

    const result = await Files.save(root, "a.py", "host", base, "overwrite");

    expect(result).toMatchObject({ kind: "saved" });
    expect(await contents()).toBe("host");
  });

  it("answers a conflict when another program creates the file first", async () => {
    const base = await readBase();
    await NodeFs.rm(NodePath.join(root, "a.py"));
    steps.temporaryOpened = peerWrites;

    const result = await Files.save(root, "a.py", "host", base, "overwrite");

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("peer");
  });
});
