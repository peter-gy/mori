import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import * as Protocol from "@mori/core/Protocol";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { document, open } from "./host.ts";

/**
 * Whether the disk refuses to delete composite documents, as one that holds them busy
 * does, and how many of the next reads of a document's metadata fail.
 */
const disk = vi.hoisted(() => ({ busy: false, refused: 0, unreadable: 0 }));

// The fault ledger outlives a case, so every case starts and ends with it clear.
const clear = () => Object.assign(disk, { busy: false, refused: 0, unreadable: 0 });
beforeEach(clear);
afterEach(clear);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (disk.busy && String(args[0]).endsWith(".mori")) {
        disk.refused += 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked"), {
          code: "EBUSY",
        });
      }

      return actual.unlink(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (disk.unreadable > 0 && String(args[0]).endsWith(".mori")) {
        disk.unreadable -= 1;
        throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      }

      return actual.lstat(...args);
    },
  };
});

const projectId = Protocol.Schemas.ProjectId.make("compose");

it("deletes only the file a removed notebook held, though a new notebook took its path", async () => {
  const s = await open({ "a.mori": document({ a: "%%sql\na = 1" }) }, { engines: [] });
  const file = NodePath.join(s.root, "a.mori");

  try {
    const removed = await s.notebook("a.mori");

    disk.busy = true;
    await Effect.runPromise(s.host.removeNotebook(removed.id, { store: true }));
    expect(s.host.record(removed.id)).toBeUndefined();
    expect(disk.refused).toBe(1);

    // The file goes another way, and a new notebook is created at its path before the
    // disk lets go.
    await NodeFs.rm(file);

    const created = await Effect.runPromise(
      s.host.create({ key: null, body: { project_id: projectId, path: "a.mori" } }),
    );
    const text = await NodeFs.readFile(file, "utf8");

    disk.busy = false;
    // The removal tries again 100, 300, and 700 milliseconds after it was refused.
    await NodeTimers.setTimeout(900);
    expect(await NodeFs.readFile(file, "utf8")).toBe(text);
    expect(s.host.record(created.id)?.path).toBe("a.mori");
  } finally {
    disk.busy = false;
    await s.close();
  }
});

it("deletes a removed notebook's file though its first attempt could not read the file", async () => {
  const s = await open({ "a.mori": document({ a: "%%sql\na = 1" }) }, { engines: [] });
  const file = NodePath.join(s.root, "a.mori");

  try {
    const removed = await s.notebook("a.mori");

    disk.unreadable = 1;
    await Effect.runPromise(s.host.removeNotebook(removed.id, { store: true }));
    expect(s.host.record(removed.id)).toBeUndefined();
    expect(disk.unreadable).toBe(0);

    // The removal tries again 100 and 300 milliseconds after the store failed.
    await NodeTimers.setTimeout(500);
    await expect(NodeFs.access(file)).rejects.toThrow();
  } finally {
    disk.unreadable = 0;
    await s.close();
  }
});

it("keeps a file another program wrote at the path after the first attempt could not read the old file", async () => {
  const s = await open({ "a.mori": document({ a: "%%sql\na = 1" }) }, { engines: [] });
  const file = NodePath.join(s.root, "a.mori");
  const written = document({ theirs: "%%sql\ntheirs = 2" });

  try {
    const removed = await s.notebook("a.mori");

    disk.unreadable = 1;
    await Effect.runPromise(s.host.removeNotebook(removed.id, { store: true }));
    expect(disk.unreadable).toBe(0);
    // Another program replaces the file before the store tries again.
    await NodeFs.rm(file);
    await NodeFs.writeFile(file, written);
    await NodeTimers.setTimeout(900);
    expect(await NodeFs.readFile(file, "utf8")).toBe(written);
  } finally {
    disk.unreadable = 0;
    await s.close();
  }
});
