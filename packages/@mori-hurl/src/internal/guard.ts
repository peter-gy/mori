/**
 * Ends what a runtime leaves behind when this process is killed.
 *
 * `hurl` runs in processes of its own, and the runtime's private directory holds its
 * cookies and, while a cell runs, the secrets it reads. A guard is a small shell that
 * waits until its stdin closes, which the system does however this process ends, and then
 * kills the `hurl` it was last told of and removes the directory.
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";

// Each line names the process group that runs now, and an empty one that it ended.
const script = `
while read -r line; do group=$line; done
[ -z "$group" ] || kill -KILL "-$group" 2>/dev/null
rm -rf -- "$1"
`;

/** A runtime's guard. */
export interface Guard {
  /** Tells which `hurl` runs, by its process id, or null once it ended. */
  readonly running: (pid: number | null) => void;
  /** Ends the guard, which removes the directory, and resolves once it did. */
  readonly end: () => Promise<void>;
}

/** Guards `directory`, whose runtime runs one `hurl` at a time. */
export function make(directory: string): Guard {
  const child = NodeChildProcess.spawn("/bin/sh", ["-c", script, "sh", directory], {
    // Out of reach of the signals a terminal sends this process's group.
    detached: true,
    env: { PATH: process.env.PATH },
    stdio: ["pipe", "ignore", "ignore"],
  });
  const ended = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });

  // A guard that is gone is one that somebody ended, and the runtime works without it.
  child.stdin.on("error", () => undefined);

  return {
    running: (pid) => {
      child.stdin.write(`${pid ?? ""}\n`);
    },
    end: () => {
      child.stdin.end();

      return ended;
    },
  };
}
