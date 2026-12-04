import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import { ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { setup } from "./host.ts";

/**
 * Whether the disk refuses to delete scratch files, as one that holds them busy does,
 * and how many of the next reads of a scratch file's metadata fail.
 */
const disk = vi.hoisted(() => ({ busy: false, refused: 0, unreadable: 0 }));

// The fault ledger outlives a case, so every case starts and ends with it clear.
const clear = () => Object.assign(disk, { busy: false, refused: 0, unreadable: 0 });
beforeEach(clear);
afterEach(clear);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();

  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (disk.busy && String(args[0]).endsWith("scratch.py")) {
        disk.refused += 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked"), {
          code: "EBUSY",
        });
      }

      return actual.unlink(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (disk.unreadable > 0 && String(args[0]).endsWith("scratch.py")) {
        disk.unreadable -= 1;
        throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      }

      return actual.lstat(...args);
    },
  };
});

let clock: ManagedRuntime.ManagedRuntime<TestClock.TestClock, never>;

beforeEach(() => {
  clock = ManagedRuntime.make(TestClock.layer());
});

afterEach(() => clock.dispose());

it("deletes only the scratch file a removed notebook held, though a new notebook took its path", async () => {
  const s = await setup("duckdb");
  const root = Path.dirname(s.path);
  const file = Path.join(root, "scratch.py");
  const create = () =>
    clock.runPromise(
      s.sql.host.create({
        key: null,
        body: { project_id: s.sql.projectId, path: "scratch.py" },
      }),
    );

  try {
    const removed = await create();

    disk.busy = true;
    await clock.runPromise(s.sql.host.removeNotebook(removed.id, { store: true }));
    expect(s.sql.host.record(removed.id)).toBeUndefined();
    expect(disk.refused).toBe(1);

    // The file goes another way, and a new notebook is created at its path before the
    // disk lets go.
    await Fs.rm(file);

    const created = await create();
    const text = await Fs.readFile(file, "utf8");

    disk.busy = false;
    await clock.runPromise(TestClock.adjust("100 millis"));
    expect(await Fs.readFile(file, "utf8")).toBe(text);
    expect(s.sql.host.record(created.id)?.path).toBe("scratch.py");
  } finally {
    disk.busy = false;
    await s.close();
  }
});

it("deletes a removed notebook's scratch file though its first attempt could not read the file", async () => {
  const s = await setup("duckdb");
  const file = Path.join(Path.dirname(s.path), "scratch.py");

  try {
    const removed = await clock.runPromise(
      s.sql.host.create({
        key: null,
        body: { project_id: s.sql.projectId, path: "scratch.py" },
      }),
    );

    disk.unreadable = 1;
    await clock.runPromise(s.sql.host.removeNotebook(removed.id, { store: true }));
    expect(s.sql.host.record(removed.id)).toBeUndefined();
    expect(disk.unreadable).toBe(0);

    await clock.runPromise(TestClock.adjust("100 millis"));
    await expect
      .poll(() =>
        Fs.access(file).then(
          () => true,
          () => false,
        ),
      )
      .toBe(false);
  } finally {
    disk.unreadable = 0;
    await s.close();
  }
});

it("keeps a new notebook's scratch file at the path though the first attempt could not read the old file", async () => {
  const s = await setup("duckdb");
  const file = Path.join(Path.dirname(s.path), "scratch.py");
  const create = () =>
    clock.runPromise(
      s.sql.host.create({
        key: null,
        body: { project_id: s.sql.projectId, path: "scratch.py" },
      }),
    );

  try {
    const removed = await create();

    // The first attempt cannot read the file, and the path goes to a new notebook
    // before the store tries again.
    disk.unreadable = 1;
    await clock.runPromise(s.sql.host.removeNotebook(removed.id, { store: true }));
    await Fs.rm(file);

    const created = await create();
    const text = await Fs.readFile(file, "utf8");

    await clock.runPromise(TestClock.adjust("100 millis"));
    expect(await Fs.readFile(file, "utf8")).toBe(text);
    expect(s.sql.host.record(created.id)?.path).toBe("scratch.py");
  } finally {
    disk.unreadable = 0;
    await s.close();
  }
});

it("keeps a file another program wrote at the path after the disk refused the removal", async () => {
  const s = await setup("duckdb");
  const file = Path.join(Path.dirname(s.path), "scratch.py");

  try {
    const removed = await clock.runPromise(
      s.sql.host.create({
        key: null,
        body: { project_id: s.sql.projectId, path: "scratch.py" },
      }),
    );

    disk.busy = true;
    await clock.runPromise(s.sql.host.removeNotebook(removed.id, { store: true }));
    // Another program replaces the file before the disk lets go.
    await Fs.rm(file);
    await Fs.writeFile(file, "# written by hand\n");
    disk.busy = false;
    await clock.runPromise(TestClock.adjust("100 millis"));
    expect(await Fs.readFile(file, "utf8")).toBe("# written by hand\n");
  } finally {
    disk.busy = false;
    await s.close();
  }
});

it("keeps a file another program wrote at the path after the first attempt could not read the old file", async () => {
  const s = await setup("duckdb");
  const file = Path.join(Path.dirname(s.path), "scratch.py");

  try {
    const removed = await clock.runPromise(
      s.sql.host.create({
        key: null,
        body: { project_id: s.sql.projectId, path: "scratch.py" },
      }),
    );

    disk.unreadable = 1;
    await clock.runPromise(s.sql.host.removeNotebook(removed.id, { store: true }));
    expect(disk.unreadable).toBe(0);
    // Another program replaces the file before the store tries again.
    await Fs.rm(file);
    await Fs.writeFile(file, "# written by hand\n");
    await clock.runPromise(TestClock.adjust("100 millis"));
    expect(await Fs.readFile(file, "utf8")).toBe("# written by hand\n");
  } finally {
    disk.unreadable = 0;
    await s.close();
  }
});
