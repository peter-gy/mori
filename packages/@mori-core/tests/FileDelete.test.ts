/**
 * Deleting a document's file through `Host.removeNotebook` while the disk refuses the
 * removal or fails to read the file, and a new document or another program takes the
 * path before the store tries again. The file system is real, apart from the faults.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import * as CellFile from "../src/CellFile.ts";
import * as FileStore from "../src/FileStore.ts";
import * as Host from "../src/Host.ts";
import { project } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

/**
 * Whether the disk refuses to delete document files, as one that holds them busy does,
 * and how many of the next reads of a document file's metadata fail.
 */
const disk = vi.hoisted(() => ({ busy: false, refused: 0, unreadable: 0 }));

// The fault ledger outlives a case, so every case starts and ends with it clear.
const clear = () => Object.assign(disk, { busy: false, refused: 0, unreadable: 0 });
beforeEach(clear);
afterEach(clear);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const overrides = {
    unlink: async (...args: Parameters<typeof actual.unlink>) => {
      if (disk.busy && String(args[0]).endsWith(".calc")) {
        disk.refused += 1;
        throw Object.assign(new Error("EBUSY: resource busy or locked"), {
          code: "EBUSY",
        });
      }

      return actual.unlink(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      if (disk.unreadable > 0 && String(args[0]).endsWith(".calc")) {
        disk.unreadable -= 1;
        throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      }

      return actual.lstat(...args);
    },
  };

  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
});

const format = CellFile.make("#");
const written = "# written by hand\n";

const create = (host: Host.Interface) =>
  host.create({ key: null, body: { project_id: project.id, path: "model.calc" } });

const faults = ["EBUSY", "EIO"] as const;

const pendingDelete = Effect.fnUntraced(function* (fault: (typeof faults)[number]) {
  const root = yield* Effect.acquireRelease(
    Effect.promise(async () =>
      NodeFs.realpath(
        await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-delete-")),
      ),
    ),
    (directory) =>
      Effect.promise(() => NodeFs.rm(directory, { recursive: true, force: true })),
  );
  const host = yield* Host.make({ operations: Host.operations });
  const store = yield* FileStore.make({ host, root, format, cells: [] });
  const deleted = yield* Deferred.make<void>();

  yield* host.addProject(
    { ...project, root },
    {
      backend: MockBackend.make().backend,
      create: store.create,
      delete: (record) =>
        store
          .delete(record)
          .pipe(Effect.tap(() => Deferred.succeed(deleted, undefined))),
    },
  );
  const removed = yield* create(host);
  disk.busy = fault === "EBUSY";
  disk.unreadable = fault === "EIO" ? 1 : 0;
  yield* host.removeNotebook(removed.id, { store: true });
  expect(host.record(removed.id)).toBeUndefined();
  expect(disk.refused).toBe(disk.busy ? 1 : 0);
  expect(disk.unreadable).toBe(0);
  expect(yield* Deferred.isDone(deleted)).toBe(false);
  disk.busy = false;

  // Advancing the clock starts the retry. The store still has to finish its disk I/O.
  const retry = Effect.andThen(TestClock.adjust("100 millis"), Deferred.await(deleted));

  return { host, file: NodePath.join(root, "model.calc"), retry };
});

const absent = (file: string) =>
  Effect.promise(() =>
    expect(NodeFs.access(file)).rejects.toMatchObject({ code: "ENOENT" }),
  );

const text = (file: string) => Effect.promise(() => NodeFs.readFile(file, "utf8"));

/** Another program replaces the file at `file` with its own text. */
const replace = (file: string) =>
  Effect.promise(async () => {
    await NodeFs.rm(file);
    await NodeFs.writeFile(file, written);
  });

it.effect.each(faults)("removes the original file after %s", (fault) =>
  Effect.gen(function* () {
    const { file, retry } = yield* pendingDelete(fault);

    yield* retry;
    yield* absent(file);
  }),
);

it.effect.each(faults)(
  "keeps the new notebook in control of its file after %s",
  (fault) =>
    Effect.gen(function* () {
      const { host, file, retry } = yield* pendingDelete(fault);

      yield* Effect.promise(() => NodeFs.rm(file));
      const created = yield* create(host);
      const before = yield* text(file);

      yield* retry;
      expect(yield* text(file)).toBe(before);
      expect(host.record(created.id)?.path).toBe("model.calc");
      yield* host.removeNotebook(created.id, { store: true });
      yield* absent(file);
    }),
);

it.effect.each(faults)(
  "keeps a file another program wrote at the path after %s",
  (fault) =>
    Effect.gen(function* () {
      const { file, retry } = yield* pendingDelete(fault);

      yield* replace(file);
      yield* retry;
      expect(yield* text(file)).toBe(written);
    }),
);
