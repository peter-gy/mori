/**
 * The SQL host keeps scratch documents in a file store of its own, so removing one
 * reaches the store's deletion rules, which `@mori-core/tests/FileDelete.test.ts`
 * covers in full.
 */
import * as Fs from "node:fs/promises";
import * as Path from "node:path";
import { ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { setup } from "./host.ts";

/** Whether the disk refuses to delete scratch files under any name, as when they are busy. */
const disk = vi.hoisted(() => ({ busy: false, refused: 0 }));

// The fault ledger outlives a case, so every case starts and ends with it clear.
const clear = () => Object.assign(disk, { busy: false, refused: 0 });
beforeEach(clear);
afterEach(clear);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();

  return {
    ...actual,
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (disk.busy && String(args[0]).includes("scratch.py")) {
        disk.refused += 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked"), {
          code: "EBUSY",
        });
      }

      return actual.unlink(...args);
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
