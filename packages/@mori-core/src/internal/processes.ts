/**
 * Tells whether the process a discovery record names still runs.
 *
 * A process id is given to another process once its own has ended, so an id says little
 * without the time its process started, which only `ps` tells.
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import { Predicate } from "effect";

/** The process a record names. */
export interface Identity {
  readonly pid: number;
  readonly started_at: string;
}

/** Records and `ps` round start times, so they agree within a second. */
const tolerance = 1000;

/**
 * Whether a process has the id now: `yes`, `no`, or `other` for one of another user.
 * Costs a system call.
 */
export const has = (pid: number): "yes" | "no" | "other" => {
  // Zero and negative numbers name process groups, and larger ones wrap around.
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7f_ff_ff_ff) {
    return "no";
  }
  try {
    process.kill(pid, 0);

    return "yes";
  } catch (error) {
    return Predicate.hasProperty(error, "code") && error.code === "EPERM"
      ? "other"
      : "no";
  }
};

/** When each of `pids` started, in milliseconds, without those that ended. */
export const starts = (
  pids: ReadonlyArray<number>,
): Promise<ReadonlyMap<number, number>> =>
  new Promise((resolve, reject) => {
    if (pids.length === 0) {
      resolve(new Map());
      return;
    }
    NodeChildProcess.execFile(
      "/bin/ps",
      ["-p", pids.join(","), "-o", "pid=", "-o", "stat=", "-o", "lstart="],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5000 },
      (error, stdout, stderr) => {
        // `ps` fails quietly when none of the processes is there any more.
        if (error !== null && (error.code !== 1 || stderr !== "")) {
          reject(error);
          return;
        }
        const found = new Map<number, number>();

        for (const line of stdout.split("\n")) {
          const [, pid, state, start] =
            /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line) ?? [];

          // A zombie has ended, and only waits for its parent to notice.
          if (pid !== undefined && start !== undefined && !/^[ZX]/.test(state ?? "")) {
            found.set(Number(pid), Date.parse(`${start} UTC`));
          }
        }
        resolve(found);
      },
    );
  });

/** Whether the process that started at `start`, if any, is the one `identity` names. */
export const matches = (identity: Identity, start: number | undefined) =>
  start !== undefined && Math.abs(start - Date.parse(identity.started_at)) < tolerance;

/**
 * Whether the process `identity` names has ended for sure, given that the process with
 * its id now started at `start`. One that seems to have started earlier says nothing,
 * since a host without `ps` records the time of its start only roughly.
 */
export const ended = (identity: Identity, start: number | undefined) =>
  start === undefined || start - Date.parse(identity.started_at) >= tolerance;
