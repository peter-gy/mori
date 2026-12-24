/**
 * Owns a marimo process group until the parent closes stdin, and the kernels it runs.
 *
 * Each kernel leads a process group of its own, which marimo asks to end as it exits. A
 * program that a cell started there can ignore that, so the supervisor ends those groups
 * as it ends marimo's.
 *
 * @module
 */
import * as ChildProcess from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const child = ChildProcess.spawn("uv", process.argv.slice(2), {
  detached: true,
  stdio: ["ignore", "ignore", "inherit"],
});

/** The process groups led by a process that marimo started, or none without `ps`. */
const kernels = () =>
  new Promise((resolve) => {
    ChildProcess.execFile(
      "ps",
      ["-axo", "pid=,ppid=,pgid="],
      { timeout: 2000 },
      (_error, stdout) => {
        const rows = stdout
          .trim()
          .split("\n")
          .map((line) => line.trim().split(/\s+/).map(Number));
        const own = new Set(
          rows.flatMap(([pid, , group]) => (group === child.pid ? [pid] : [])),
        );

        resolve(
          rows.flatMap(([pid, parent, group]) =>
            pid === group && own.has(parent) ? [group] : [],
          ),
        );
      },
    );
  });

function signalGroup(group, signal) {
  if (group === undefined) {
    return false;
  }
  try {
    process.kill(-group, signal);
    return true;
  } catch (error) {
    // `EPERM` answers for a group whose processes exited and wait for their parent, and
    // for one that belongs to another user.
    if (error.code === "ESRCH" || error.code === "EPERM") {
      return false;
    }
    throw error;
  }
}

/** Asks process groups to end, and ends what is left of them at `deadline`. */
async function end(groups, deadline) {
  let left = groups.filter((group) => signalGroup(group, "SIGTERM"));

  while (left.length > 0) {
    await sleep(50);
    const signal = Date.now() >= deadline ? "SIGKILL" : 0;
    left = left.filter((group) => signalGroup(group, signal) && signal === 0);
  }
}

let stopping = false;
async function stop() {
  if (stopping) {
    return;
  }
  stopping = true;
  process.stdin.destroy();
  const deadline = Date.now() + 10_000;
  const running = await kernels();
  // Marimo ends its kernels in its own way first.
  await end([child.pid], deadline);
  await end(running, deadline);
  // Bun can retain the parent's stdin pipe after destroy() until the parent closes it.
  process.exit(process.exitCode ?? 0);
}

child.once("error", (error) => {
  process.exitCode = 1;
  process.stderr.write(error.message + "\n", stop);
});
child.once("exit", stop);
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.stdin.on("end", stop);
process.stdin.resume();
