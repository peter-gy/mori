import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { until } from "@mori/core/testing/Served";
import { expect, it } from "@effect/vitest";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it("ends a busy worker, its commands, and its files when its host is killed", async () => {
  const directory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-killed-"),
  );
  const report = NodePath.join(directory, "report");
  const source = `
command <- pipe("echo $$; exec sleep 60", open = "r")
writeLines(c(Sys.getpid(), readLines(command, 1), tempdir()), ${JSON.stringify(report + ".part")})
file.rename(${JSON.stringify(report + ".part")}, ${JSON.stringify(report)})
repeat {}`;
  const host = NodeChildProcess.spawn(
    "bun",
    [NodePath.join(import.meta.dirname, "Killed.worker.ts"), source],
    { stdio: "ignore" },
  );

  try {
    let lines: ReadonlyArray<string> = [];

    await until(async () => {
      lines = (await NodeFs.readFile(report, "utf8").catch(() => "")).split("\n");

      return lines.length > 2;
    }, 20_000);
    const [worker, sleep, temporary = ""] = lines;
    const processes = [Number(worker), Number(sleep)];

    expect(processes.map(alive)).toEqual([true, true]);
    host.kill("SIGKILL");
    await until(() => !processes.some(alive));
    await until(() =>
      NodeFs.access(NodePath.dirname(temporary)).then(
        () => false,
        () => true,
      ),
    );
  } finally {
    host.kill("SIGKILL");
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});
