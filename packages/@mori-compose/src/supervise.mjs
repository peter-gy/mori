/** Owns a marimo process group until the parent closes stdin. @module */
import * as ChildProcess from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const child = ChildProcess.spawn("uv", process.argv.slice(2), {
  detached: true,
  stdio: ["ignore", "ignore", "inherit"],
});

function signalGroup(signal) {
  if (child.pid === undefined) {
    return false;
  }
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
}

let stopping = false;
async function stop() {
  if (stopping) {
    return;
  }
  stopping = true;
  process.stdin.destroy();
  if (signalGroup("SIGTERM")) {
    const deadline = Date.now() + 10_000;
    while (signalGroup(0)) {
      if (Date.now() >= deadline) {
        signalGroup("SIGKILL");
        break;
      }
      await sleep(50);
    }
  }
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
