import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { discoverHosts } from "@marimo-team/client/node";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Discovery from "../src/Discovery.ts";
import { Schemas } from "../src/Protocol.ts";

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

/** The records in `stateDir` by name, once one that was `gone` is no longer there. */
const remaining = (stateDir: string, gone: string) =>
  Effect.promise(async () => {
    const directory = NodePath.join(stateDir, "hosts-v1");
    await expect.poll(() => NodeFs.readdir(directory)).not.toContain(gone);
    return NodeFs.readdir(directory);
  });

describe("publish", () => {
  it.live("removes the records of processes that ended, and no other", () =>
    Effect.gen(function* () {
      const stateDir = yield* temporary;
      const directory = NodePath.join(stateDir, "hosts-v1");
      const started = yield* Discovery.startedAt;
      const later = new Date(Date.parse(started) + 60_000).toISOString();
      const write = (name: string, pid: number, started_at: string) =>
        NodeFs.writeFile(
          NodePath.join(directory, name),
          JSON.stringify({
            version: 1,
            process: { pid, started_at },
            name: "mori-js",
            url: "http://127.0.0.1:2718/api/marimo/v1",
            token: "t",
          }),
          { mode: 0o600 },
        );
      const ended = NodeChildProcess.spawnSync(process.execPath, ["-e", ""]);
      yield* Effect.promise(async () => {
        await NodeFs.mkdir(directory, { mode: 0o700 });
        await write("running.json", process.pid, started);
        // This process has the id of one that crashed long ago.
        await write("reused.json", process.pid, "2020-01-01T00:00:00.000Z");
        // Its start was recorded roughly, so nobody can tell.
        await write("rough.json", process.pid, later);
        await NodeFs.writeFile(NodePath.join(directory, "torn.json"), "{", {
          mode: 0o600,
        });
        await write("ended.json", ended.pid, started);
      });
      const { path } = yield* Discovery.publish(options(stateDir));
      yield* remaining(stateDir, "ended.json");
      expect((yield* remaining(stateDir, "reused.json")).toSorted()).toEqual(
        [NodePath.basename(path), "rough.json", "running.json", "torn.json"].toSorted(),
      );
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
      expect(NodePath.basename(path)).toMatch(/^[0-9a-f-]{36}\.json$/);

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
