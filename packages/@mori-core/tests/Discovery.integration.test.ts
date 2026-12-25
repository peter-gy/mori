import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { discoverHosts } from "@marimo-team/client/node";
import { describe, expect, it, vi } from "@effect/vitest";
import { Effect, Exit, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import * as Discovery from "../src/Discovery.ts";
import { Schemas } from "../src/Protocol.ts";
import * as Observed from "./Observed.ts";

const temporary = Effect.acquireRelease(
  Effect.promise(() =>
    NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-discovery-")),
  ),
  (directory) =>
    Effect.promise(() => NodeFs.rm(directory, { recursive: true, force: true })),
);

const options = (stateDir: string) => ({
  url: "http://127.0.0.1:2718/api/marimo/v1",
  token: "secret",
  stateDir,
});

const places = {
  /** The place in the name of a record that this process published. */
  of: (path: string) => NodePath.basename(path).split(".")[1] ?? "",
  other: "0123456789abcdef",
};

/** Writes a record of a process as another host would, and answers its name. */
const leave = async (
  stateDir: string,
  name: string,
  pid: number,
  started_at = "2026-01-01T00:00:00.000Z",
) => {
  await NodeFs.writeFile(
    NodePath.join(stateDir, "hosts-v1", name),
    JSON.stringify({
      version: 1,
      process: { pid, started_at },
      name: "mori-js",
      url: "http://127.0.0.1:2718/api/marimo/v1",
      token: "t",
    }),
    { mode: 0o600 },
  );
  return name;
};

const names = (stateDir: string) => NodeFs.readdir(NodePath.join(stateDir, "hosts-v1"));

const soon = (check: () => Promise<void>) =>
  Effect.promise(() => vi.waitFor(check, { timeout: 5000, interval: 20 }));

describe("publish", () => {
  it.live("removes the records of mori's hosts that crashed here, and no other", () =>
    Effect.gen(function* () {
      const stateDir = yield* temporary;
      const first = yield* Discovery.publish(options(stateDir));
      const here = places.of(first.path);
      const ended = NodeChildProcess.spawnSync(process.execPath, ["-e", ""]).pid;
      const kept = yield* Effect.promise(() =>
        Promise.all([
          // Its process id is in use again, or the clock was set. Nobody can tell.
          leave(stateDir, `reused.${here}.json`, process.pid),
          // The process with this id belongs to the system.
          leave(stateDir, `system.${here}.json`, 1),
          // A container and another machine have process ids of their own.
          leave(stateDir, `elsewhere.${places.other}.json`, ended),
          leave(stateDir, "marimo.json", ended),
        ]),
      );
      const crashed = yield* Effect.promise(() =>
        leave(stateDir, `crashed.${here}.json`, ended),
      );
      const second = yield* Discovery.publish(options(stateDir));
      yield* soon(async () => {
        expect(await names(stateDir)).not.toContain(crashed);
      });
      // The records are looked at in turn, so give the others the time to go too.
      yield* Effect.sleep("300 millis");
      expect((yield* Effect.promise(() => names(stateDir))).toSorted()).toEqual(
        [
          ...kept,
          ...[first, second].map(({ path }) => NodePath.basename(path)),
        ].toSorted(),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("writes its record again when another program removed or changed it", () =>
    Effect.gen(function* () {
      const observed = Observed.make();
      const stateDir = yield* temporary;
      const { path } = yield* Discovery.publish(options(stateDir)).pipe(
        observed.provide,
      );
      const written = yield* Effect.promise(() => NodeFs.readFile(path, "utf8"));
      const harms = [
        () => NodeFs.rm(path),
        () => NodeFs.rm(NodePath.dirname(path), { recursive: true }),
        () => NodeFs.writeFile(path, written.replace("secret", "other")),
        () => NodeFs.chmod(path, 0o644),
      ];
      for (const [round, harm] of harms.entries()) {
        yield* Effect.promise(harm);
        yield* TestClock.adjust("5 seconds");
        yield* soon(async () => {
          expect(await NodeFs.readFile(path, "utf8")).toBe(written);
          expect((await NodeFs.stat(path)).mode & 0o777).toBe(0o600);
        });
        // Lets the look that repaired it end before the next harm.
        yield* soon(async () => {
          expect(observed.logged("mori.discovery.record_restored")).toHaveLength(
            round + 1,
          );
        });
      }
    }).pipe(Effect.scoped),
  );

  it.effect("writes no record after its scope closed", () =>
    Effect.gen(function* () {
      const stateDir = yield* temporary;
      for (let round = 0; round < 20; round++) {
        const scope = yield* Scope.make();
        const { path } = yield* Discovery.publish(options(stateDir)).pipe(
          Scope.provide(scope),
        );
        yield* Effect.promise(() => NodeFs.rm(path));
        // A look starts to write the record again as the host stops.
        yield* TestClock.adjust("5 seconds");
        yield* Scope.close(scope, Exit.void);
        yield* Effect.promise(
          () =>
            new Promise((resolve) => {
              setTimeout(resolve, 5);
            }),
        );
        expect(yield* Effect.promise(() => names(stateDir))).toEqual([]);
      }
    }).pipe(Effect.scoped),
  );

  it.live("writes a private record that marimo's discovery accepts", () =>
    Effect.gen(function* () {
      const stateDir = yield* temporary;
      const { path } = yield* Discovery.publish(options(stateDir));

      const directory = yield* Effect.promise(() =>
        NodeFs.stat(NodePath.dirname(path)),
      );

      const file = yield* Effect.promise(() => NodeFs.stat(path));
      expect(directory.mode & 0o777).toBe(0o700);
      expect(file.mode & 0o777).toBe(0o600);
      expect(NodePath.dirname(path)).toBe(NodePath.join(stateDir, "hosts-v1"));
      expect(NodePath.basename(path)).toMatch(/^[0-9a-f-]{36}\.[0-9a-f]{16}\.json$/);

      const record = JSON.parse(
        yield* Effect.promise(() => NodeFs.readFile(path, "utf8")),
      );

      expect(Object.keys(record).sort()).toEqual([
        "name",
        "process",
        "token",
        "url",
        "version",
      ]);
      expect(Schema.decodeUnknownSync(Schemas.HostRecord)(record)).toMatchObject({
        version: 1,
        name: "mori",
        process: { pid: process.pid },
        token: "secret",
      });

      const found = yield* Effect.promise(async () => {
        const records = [];

        for await (const host of discoverHosts({ stateDir })) {
          records.push(host);
        }

        return records;
      });

      expect(found).toEqual([record]);

      const leftovers = yield* Effect.promise(() =>
        NodeFs.readdir(NodePath.join(stateDir, "hosts-v1")),
      );

      expect(leftovers).toEqual([NodePath.basename(path)]);
    }).pipe(Effect.scoped),
  );

  it.live("removes the record when the scope closes", () =>
    Effect.gen(function* () {
      const stateDir = yield* temporary;
      const { path } = yield* Effect.scoped(Discovery.publish(options(stateDir)));

      const exists = yield* Effect.promise(() =>
        NodeFs.access(path).then(
          () => true,
          () => false,
        ),
      );

      expect(exists).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.live("records the start time the operating system reports", () =>
    Effect.gen(function* () {
      const startedAt = yield* Discovery.startedAt;

      const reported = NodeChildProcess.execFileSync(
        "/bin/ps",
        ["-p", String(process.pid), "-o", "lstart="],
        { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, encoding: "utf8" },
      );

      const difference = Date.parse(startedAt) - Date.parse(`${reported.trim()} UTC`);
      expect(Math.abs(difference)).toBeLessThan(1000);
    }),
  );
});

describe("stateDir", () => {
  it("follows XDG_STATE_HOME and falls back to ~/.local/state", () => {
    expect(Discovery.stateDir({ XDG_STATE_HOME: "/state" })).toBe("/state/marimo");
    expect(Discovery.stateDir({ XDG_STATE_HOME: " " })).toBe(
      NodePath.join(NodeOs.homedir(), ".local", "state", "marimo"),
    );
  });
});
