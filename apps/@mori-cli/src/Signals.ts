/**
 * Waits for the signals that ask `mori` to shut down.
 *
 * `Ctrl-C` sends `SIGINT`, and process managers, `kill`, and container runtimes send
 * `SIGTERM`. Both go through the same shutdown path, so a server's finalizers, such as
 * removing its discovery record, run either way.
 *
 * @module
 */

/** The signals {@link shutdown} waits for. */
const signals = ["SIGINT", "SIGTERM"] as const;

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
