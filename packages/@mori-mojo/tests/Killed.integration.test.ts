import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { installed, until } from "@mori/core/testing/Served";
import { expect, it } from "@effect/vitest";
import { implementation } from "../src/host.ts";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.skipIf(!installed(implementation))(
  "ends busy workers and the commands of their cells when their host is killed",
  async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-killed-"),
    );
    // The shell's parent is the worker, and the command outlives the shell.
    const source = `from std.ffi import external_call

var script = String("sleep 60 & echo $PPID $! > REPORT.part; mv REPORT.part REPORT\\0")
_ = external_call["system", Int32](script.unsafe_ptr())
var turns = 0
while True:
    turns += 1`;
    const host = NodeChildProcess.spawn(
      "bun",
      [NodePath.join(import.meta.dirname, "Killed.worker.ts"), directory, source],
      { env: { ...process.env, TMPDIR: directory }, stdio: "ignore" },
    );
    let processes: ReadonlyArray<number> = [];

    try {
      await until(async () => {
        const reports = await Promise.all(
          ["a", "b"].map((name) =>
            NodeFs.readFile(NodePath.join(directory, name), "utf8").catch(() => ""),
          ),
        );

        processes = reports.flatMap((report) =>
          report.split(/\s+/).filter(Boolean).map(Number),
        );

        return processes.length === 4;
      }, 25_000);
      expect(processes.map(alive)).toEqual([true, true, true, true]);
      host.kill("SIGKILL");
      await until(() => !processes.some(alive));
    } finally {
      host.kill("SIGKILL");
      for (const pid of processes.filter(alive)) {
        process.kill(pid, "SIGKILL");
      }
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  },
);
