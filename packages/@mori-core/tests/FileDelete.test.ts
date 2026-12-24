/**
 * Deleting a document's file through `Host.removeNotebook` while the disk refuses the
 * removal or fails to read the file, and a new document or another program takes the
 * path before the store tries again. The file system is real, apart from the faults.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "@effect/vitest";
import { Clock, Deferred, Duration, Effect } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import * as CellFile from "../src/CellFile.ts";
import * as FileStore from "../src/FileStore.ts";
import * as Host from "../src/Host.ts";
import { Problems } from "../src/Protocol.ts";
import { project } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";
import * as Observed from "./Observed.ts";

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
      if (disk.busy && String(args[0]).includes(".calc")) {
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
        store.delete(record).pipe(
          Effect.tap(() => Deferred.succeed(deleted, undefined)),
          Effect.tapErrorTag("ConflictProblem", () =>
            Deferred.succeed(deleted, undefined),
          ),
        ),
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

it.effect("logs each refusal, further apart each time, and then gives up", () => {
  const observed = Observed.make();

  return Effect.gen(function* () {
    const host = yield* Host.make();
    const asked: Array<number> = [];

    yield* host.addProject(project, {
      backend: MockBackend.make().backend,
      delete: () =>
        Effect.flatMap(Clock.currentTimeMillis, (now) => {
          asked.push(now);
          throw new Error(`refusal ${asked.length}`);
        }),
    });
    const { id } = yield* host.create({
      key: null,
      body: { project_id: project.id, name: "Kept" },
    });
    yield* host.removeNotebook(id, { store: true });
    yield* TestClock.adjust("1 hour");

    const waits = asked.slice(1).map((at, index) => at - (asked[index] ?? 0));
    expect(waits.slice(0, 4)).toEqual([100, 200, 400, 800]);
    expect(Math.max(...waits)).toBe(60_000);
    expect(asked.at(-1)).toBeLessThan(16 * 60_000);

    const refusals = observed.logged("mori.store.delete_refused");
    expect(refusals.length).toBe(asked.length);
    expect(refusals[0]).toMatchObject({ level: "Warn", fields: { notebook_id: id } });
    expect(refusals[0]?.cause).toContain("refusal 1");
    expect(observed.logged("mori.store.delete_abandoned")).toMatchObject([
      {
        level: "Error",
        fields: { notebook_id: id },
        cause: expect.stringContaining(`refusal ${asked.length}`),
      },
    ]);
  }).pipe(Effect.scoped, observed.provide);
});

it.effect.each([
  ["at once", 1],
  ["after it was busy", 2],
] as const)(
  "does not ask again a store that found the file changed %s",
  ([, attempts]) => {
    const observed = Observed.make();

    return Effect.gen(function* () {
      const host = yield* Host.make();
      let asked = 0;

      yield* host.addProject(project, {
        backend: MockBackend.make().backend,
        delete: () =>
          Effect.suspend(() => {
            asked += 1;

            return Effect.fail(
              asked < attempts
                ? new Problems.InternalProblem({ detail: "busy" })
                : new Problems.ConflictProblem({ detail: "changed" }),
            );
          }),
      });
      const { id } = yield* host.create({
        key: null,
        body: { project_id: project.id, name: "Kept" },
      });
      yield* host.removeNotebook(id, { store: true });
      yield* TestClock.adjust("1 hour");

      expect(asked).toBe(attempts);
      expect(observed.logged("mori.store.delete_kept")).toHaveLength(1);
      expect(observed.logged("mori.store.delete_abandoned")).toEqual([]);
    }).pipe(Effect.scoped, observed.provide);
  },
);

it.effect.each([
  ["while the retries go on", "2 minutes"],
  ["after they ended", "1 hour"],
] as const)(
  "never deletes the file of a later notebook at the path, created %s",
  ([, waited]) =>
    Effect.gen(function* () {
      const { host, file } = yield* pendingDelete("EBUSY");
      const attempt = Effect.promise(() => delay(5));

      // The disk goes on refusing, and each refusal needs real I/O between two waits.
      disk.busy = true;
      const until = yield* Effect.map(
        Clock.currentTimeMillis,
        (now) => now + Duration.toMillis(waited),
      );
      while ((yield* Clock.currentTimeMillis) < until) {
        yield* TestClock.adjust("1 minute");
        yield* attempt;
      }
      expect(disk.refused).toBeGreaterThan(1);

      disk.busy = false;
      yield* Effect.promise(() => NodeFs.rm(file));
      const created = yield* create(host);
      const before = yield* text(file);

      for (let minute = 0; minute < 20; minute++) {
        yield* TestClock.adjust("1 minute");
        yield* attempt;
      }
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
