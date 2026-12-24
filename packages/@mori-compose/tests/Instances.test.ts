import type * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, vi } from "vite-plus/test";
import { ComposeHost } from "../src/index.ts";

/** What `ps` does when a host asks it about a process. */
const ps = vi.hoisted(() => ({ fails: false }));
/** Directories the disk refuses to remove, as while a process still writes into them. */
const disk = vi.hoisted(() => ({ busy: "" }));

afterEach(() => {
  ps.fails = false;
  disk.busy = "";
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeChildProcess>();

  return {
    ...actual,
    execFile: (...[file, ...rest]: Parameters<typeof actual.execFile>) =>
      // A container image may hold no `ps`.
      actual.execFile(ps.fails ? "/nonexistent/ps" : file, ...rest),
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (disk.busy !== "" && String(args[0]).endsWith(disk.busy)) {
        throw Object.assign(new Error("ENOTEMPTY: directory not empty"), {
          code: "ENOTEMPTY",
        });
      }

      return actual.rm(...args);
    },
  };
});

const directory = Effect.acquireRelease(
  Effect.promise(async () =>
    NodeFs.realpath(
      await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-state-")),
    ),
  ),
  (path) =>
    Effect.promise(() => {
      disk.busy = "";

      return NodeFs.rm(path, { recursive: true, force: true });
    }),
);

const exists = (path: string) =>
  Effect.promise(() =>
    NodeFs.stat(path).then(
      () => true,
      () => false,
    ),
  );

/** Starts a host whose instance directory is under `state`. */
const start = Effect.fnUntraced(function* (state: string) {
  yield* ComposeHost.make({ root: yield* directory, engines: [], state });
});

/** An instance directory `pid`, which started at `startedAt`, left under `state`. */
const instance = (state: string, name: string, pid: number, startedAt: string) =>
  Effect.promise(async () => {
    const path = NodePath.join(state, name);

    await NodeFs.mkdir(path);
    await NodeFs.writeFile(
      NodePath.join(path, "owner.json"),
      JSON.stringify({ pid, started_at: startedAt }),
    );

    return path;
  });

/** No process has this id, since it is above every system's limit. */
const nobody = 2 ** 30;
const past = "2020-01-01T00:00:00.000Z";

describe("the instance directories of composite hosts", () => {
  it.live("keeps a running host's files when ps cannot say when it started", () =>
    Effect.gen(function* () {
      const state = yield* directory;

      yield* start(state);
      const [running = ""] = yield* Effect.promise(() => NodeFs.readdir(state));

      ps.fails = true;
      yield* start(state);

      expect(yield* exists(NodePath.join(state, running, "spool"))).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("removes the files of a process that exited, with ps and without", () =>
    Effect.gen(function* () {
      const state = yield* directory;

      for (const fails of [false, true]) {
        const left = yield* instance(state, `i-${fails}`, nobody, past);

        ps.fails = fails;
        yield* start(state);
        expect(yield* exists(left)).toBe(false);
      }
    }).pipe(Effect.scoped),
  );

  it.live("removes the files of a process whose id another process took", () =>
    Effect.gen(function* () {
      const state = yield* directory;
      const left = yield* instance(state, "i-reused", process.pid, past);

      yield* start(state);
      expect(yield* exists(left)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("starts while the disk refuses to remove what an earlier host left", () =>
    Effect.gen(function* () {
      const state = yield* directory;

      yield* instance(state, "i-busy", nobody, past);
      disk.busy = "i-busy";
      yield* start(state);

      expect(yield* Effect.promise(() => NodeFs.readdir(state))).toHaveLength(2);
    }).pipe(Effect.scoped),
  );
});
