import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { Effect } from "effect";
import { expect, it, vi } from "vite-plus/test";
import * as Protocol from "@mori/core/Protocol";
import { notebookFile, open } from "./host.ts";

/**
 * Whether the disk refuses to delete notebook files, as one that holds them busy does,
 * and how many of the next reads of a notebook file's metadata fail.
 */
const disk = vi.hoisted(() => ({ busy: false, refused: 0, unreadable: 0 }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (disk.busy && String(args[0]).endsWith(".js")) {
        disk.refused += 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked"), {
          code: "EBUSY",
        });
      }

      return actual.unlink(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (disk.unreadable > 0 && String(args[0]).endsWith(".js")) {
        disk.unreadable -= 1;
        throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      }

      return actual.lstat(...args);
    },
  };
});

it("deletes only the file a removed notebook held, though a new notebook took its path", async () => {
  const s = await open({ "model.js": notebookFile({ a: "const a = 1;" }) });
  const file = NodePath.join(s.root, "model.js");

  try {
    const removed = await s.notebook("model.js");

    disk.busy = true;
    await Effect.runPromise(s.host.removeNotebook(removed.id, { store: true }));
    expect(s.host.record(removed.id)).toBeUndefined();
    expect(disk.refused).toBe(1);

    // The file goes another way, and a new notebook is created at its path before the
    // disk lets go.
    await NodeFs.rm(file);

    const created = await Effect.runPromise(
      s.host.create({
        key: null,
        body: { project_id: Protocol.Schemas.ProjectId.make("js"), path: "model.js" },
      }),
    );
    const text = await NodeFs.readFile(file, "utf8");

    disk.busy = false;
    // The removal tries again 100, 300, and 700 milliseconds after it was refused.
    await NodeTimers.setTimeout(900);
    expect(await NodeFs.readFile(file, "utf8")).toBe(text);
    expect(s.host.record(created.id)?.path).toBe("model.js");
  } finally {
    disk.busy = false;
    await s.close();
  }
});

it("deletes a removed notebook's file though its first attempt could not read the file", async () => {
  const s = await open({ "model.js": notebookFile({ a: "const a = 1;" }) });
  const file = NodePath.join(s.root, "model.js");

  try {
    const removed = await s.notebook("model.js");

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

it("keeps a new notebook's file at the path though the first attempt could not read the old file", async () => {
  const s = await open({ "model.js": notebookFile({ a: "const a = 1;" }) });
  const file = NodePath.join(s.root, "model.js");

  try {
    const removed = await s.notebook("model.js");

    // The first attempt cannot read the file, and the path goes to a new notebook
    // before the store tries again.
    disk.unreadable = 1;
    disk.busy = true;
    await Effect.runPromise(s.host.removeNotebook(removed.id, { store: true }));
    await NodeFs.rm(file);

    const created = await Effect.runPromise(
      s.host.create({
        key: null,
        body: { project_id: Protocol.Schemas.ProjectId.make("js"), path: "model.js" },
      }),
    );
    const text = await NodeFs.readFile(file, "utf8");

    disk.busy = false;
    await NodeTimers.setTimeout(900);
    expect(await NodeFs.readFile(file, "utf8")).toBe(text);
    expect(s.host.record(created.id)?.path).toBe("model.js");
  } finally {
    disk.unreadable = 0;
    disk.busy = false;
    await s.close();
  }
});

it("keeps a file another program wrote at the path after the disk refused the removal", async () => {
  const s = await open({ "model.js": notebookFile({ a: "const a = 1;" }) });
  const file = NodePath.join(s.root, "model.js");

  try {
    const removed = await s.notebook("model.js");

    disk.busy = true;
    await Effect.runPromise(s.host.removeNotebook(removed.id, { store: true }));
    // Another program replaces the file before the disk lets go.
    await NodeFs.rm(file);
    await NodeFs.writeFile(file, "// written by hand\n");
    disk.busy = false;
    await NodeTimers.setTimeout(900);
    expect(await NodeFs.readFile(file, "utf8")).toBe("// written by hand\n");
  } finally {
    disk.busy = false;
    await s.close();
  }
});

it("keeps a file another program wrote at the path after the first attempt could not read the old file", async () => {
  const s = await open({ "model.js": notebookFile({ a: "const a = 1;" }) });
  const file = NodePath.join(s.root, "model.js");

  try {
    const removed = await s.notebook("model.js");

    disk.unreadable = 1;
    await Effect.runPromise(s.host.removeNotebook(removed.id, { store: true }));
    expect(disk.unreadable).toBe(0);
    // Another program replaces the file before the store tries again.
    await NodeFs.rm(file);
    await NodeFs.writeFile(file, "// written by hand\n");
    await NodeTimers.setTimeout(900);
    expect(await NodeFs.readFile(file, "utf8")).toBe("// written by hand\n");
  } finally {
    disk.unreadable = 0;
    await s.close();
  }
});
