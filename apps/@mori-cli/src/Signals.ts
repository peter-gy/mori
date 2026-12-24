/**
 * Waits for the signals that ask `mori` to shut down and protects teardown stdio.
 *
 * `Ctrl-C` sends `SIGINT`, and process managers, `kill`, and container runtimes send
 * `SIGTERM`. Both go through the same shutdown path, so a server's finalizers, such as
 * removing its discovery record, run either way.
 *
 * @module
 */
import { Effect } from "effect";
import { paint } from "./Terminal.ts";

/** The signals {@link shutdown} waits for. */
const signals = ["SIGINT", "SIGTERM"] as const;

const SHUTDOWN_FEEDBACK_DELAY_MS = 500;

/**
 * Resolves with the first shutdown signal the process receives.
 *
 * While it waits, the signals no longer end the process on their own. It stops
 * listening once one arrives or `signal` aborts, and a `signal` that already aborted
 * leaves the process's handlers as they were. The promise then never settles.
 */
export function shutdown(signal?: AbortSignal): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    const stop = () => {
      for (const name of signals) {
        process.off(name, received);
      }
      signal?.removeEventListener("abort", stop);
    };

    const received = (name: NodeJS.Signals) => {
      stop();
      resolve(name);
    };

    if (signal?.aborted === true) {
      return;
    }
    for (const name of signals) {
      process.once(name, received);
    }
    signal?.addEventListener("abort", stop, { once: true });
  });
}

let closedStdioIgnored = false;

/**
 * Prevents `EPIPE` on stdout or stderr from aborting a CLI process before its
 * Effect finalizers remove discovery records and stop child servers.
 */
export const ignoreClosedStdio: Effect.Effect<void> = Effect.sync(() => {
  if (closedStdioIgnored) {
    return;
  }
  closedStdioIgnored = true;
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") {
        throw error;
      }
    });
  }
});

/**
 * Ends standard output and error, and resolves once they took everything written to them
 * or their reader left.
 *
 * `process.exit` drops what a pipe has not taken yet, such as the end of a long result
 * that `jq` still reads. Bun reports a stream as drained while its pipe is full, and only
 * `end` waits for all of it.
 */
export const endStdio = async (): Promise<void> => {
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) =>
        new Promise<void>((resolve) => {
          stream.once("close", resolve);
          stream.end(() => resolve());
        }),
    ),
  );
};

/**
 * Schedules a quiet notice on stderr if teardown takes longer than 500ms after a
 * shutdown signal. Returns a cancel callback so fast shutdowns print nothing.
 */
export function scheduleShutdownFeedback(
  delayMs = SHUTDOWN_FEEDBACK_DELAY_MS,
): () => void {
  const timer = setTimeout(() => {
    process.stderr.write(`\n${paint("dim", "Shutting down...")}\n`);
  }, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}
