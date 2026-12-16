/**
 * Deleting a document's file through `Host.removeNotebook` while the disk refuses the
 * removal or fails to read the file, and a new document or another program takes the
 * path before the store tries again. The file system is real, apart from the faults.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import * as CellFile from "../src/CellFile.ts";
import * as FileHost from "../src/FileHost.ts";
import * as Host from "../src/Host.ts";
import * as Protocol from "../src/Protocol.ts";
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

const project = Protocol.Schemas.ProjectId.make("calc");
const format = CellFile.make("#");
const written = "# written by hand\n";

const create = (host: Host.Interface) =>
  host.create({ key: null, body: { project_id: project, path: "model.calc" } });

/** A host serving a fresh root and the notebook it created at `model.calc`. */
const served: Effect.Effect<
  {
    readonly host: Host.Interface;
    readonly file: string;
    readonly removed: Protocol.NotebookId;
  },
  Host.Problem,
  Scope.Scope
> = Effect.gen(function* () {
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
  const mock = MockBackend.make();

  yield* FileHost.serve({
    host,
    project,
    root,
    formats: [format],
    cells: [],
    backend: (context) => mock.backend(context),
  });
  const removed = yield* create(host);

  return { host, file: NodePath.join(root, "model.calc"), removed: removed.id };
});

const text = (file: string) => Effect.promise(() => NodeFs.readFile(file, "utf8"));

/** Another program replaces the file at `file` with its own text. */
const replace = (file: string) =>
  Effect.promise(async () => {
    await NodeFs.rm(file);
    await NodeFs.writeFile(file, written);
  });

it.effect(
  "deletes only the file a removed notebook held, though a new notebook took its path",
  () =>
    Effect.gen(function* () {
      const { host, file, removed } = yield* served;

      disk.busy = true;
      yield* host.removeNotebook(removed, { store: true });
      expect(host.record(removed)).toBeUndefined();
      expect(disk.refused).toBe(1);

      // The file goes another way, and a new notebook is created at its path before the
      // disk lets go.
      yield* Effect.promise(() => NodeFs.rm(file));
      const created = yield* create(host);
      const before = yield* text(file);

      disk.busy = false;
      yield* TestClock.adjust("100 millis");
      expect(yield* text(file)).toBe(before);
      expect(host.record(created.id)?.path).toBe("model.calc");
    }),
);

it.effect(
  "deletes a removed notebook's file though its first attempt could not read the file",
  () =>
    Effect.gen(function* () {
      const { host, file, removed } = yield* served;

      disk.unreadable = 1;
      yield* host.removeNotebook(removed, { store: true });
      expect(host.record(removed)).toBeUndefined();
      expect(disk.unreadable).toBe(0);

      yield* TestClock.adjust("100 millis");
      const exists = () =>
        NodeFs.access(file).then(
          () => true,
          () => false,
        );
      yield* Effect.promise(() => expect.poll(exists).toBe(false));
    }),
);

it.effect(
  "keeps a new notebook's file at the path though the first attempt could not read the old file",
  () =>
    Effect.gen(function* () {
      const { host, file, removed } = yield* served;

      // The first attempt cannot read the file, and the path goes to a new notebook
      // before the store tries again.
      disk.unreadable = 1;
      disk.busy = true;
      yield* host.removeNotebook(removed, { store: true });
      yield* Effect.promise(() => NodeFs.rm(file));
      const created = yield* create(host);
      const before = yield* text(file);

      disk.busy = false;
      yield* TestClock.adjust("100 millis");
      expect(yield* text(file)).toBe(before);
      expect(host.record(created.id)?.path).toBe("model.calc");
    }),
);

it.effect(
  "keeps a file another program wrote at the path after the disk refused the removal",
  () =>
    Effect.gen(function* () {
      const { host, file, removed } = yield* served;

      disk.busy = true;
      yield* host.removeNotebook(removed, { store: true });
      yield* replace(file);
      disk.busy = false;
      yield* TestClock.adjust("100 millis");
      expect(yield* text(file)).toBe(written);
    }),
);

it.effect(
  "keeps a file another program wrote at the path after the first attempt could not read the old file",
  () =>
    Effect.gen(function* () {
      const { host, file, removed } = yield* served;

      disk.unreadable = 1;
      yield* host.removeNotebook(removed, { store: true });
      expect(disk.unreadable).toBe(0);
      yield* replace(file);
      yield* TestClock.adjust("100 millis");
      expect(yield* text(file)).toBe(written);
    }),
);
