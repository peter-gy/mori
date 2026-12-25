/**
 * Waits for the signals that ask `mori` to shut down and protects teardown stdio.
 *
 * `Ctrl-C` sends `SIGINT`, process managers, `kill`, and container runtimes send
 * `SIGTERM`, and a terminal that closes sends `SIGHUP`. All go through the same shutdown
 * path, so a server's finalizers, such as removing its discovery record and the files of
 * its results, run either way. A process that `nohup` started keeps ignoring `SIGHUP`.
 *
 * @module
 */
import * as NodeModule from "node:module";
import { Effect } from "effect";
import { paint } from "./Terminal.ts";

/** How long a shutdown runs before it says so, and before another signal cuts it off. */
const SHUTDOWN_FEEDBACK_DELAY_MS = 500;

/** The part of `bun:ffi` that {@link ignoresHangup} calls. */
interface Ffi {
  readonly dlopen: (
    library: string,
    symbols: Readonly<Record<"sigaction", { args: Array<string>; returns: string }>>,
  ) => {
    readonly symbols: {
      readonly sigaction: (signal: number, next: null, current: number) => number;
    };
    readonly close: () => void;
  };
  readonly ptr: (view: BigUint64Array) => number;
}

/**
 * Whether the process was started with `SIGHUP` ignored, as `nohup` starts it.
 *
 * A listener replaces that setting, and no runtime reports it, so this asks the C
 * library. Answers true where it cannot, which leaves `SIGHUP` as it was.
 */
function ignoresHangup(): boolean {
  try {
    const loaded: unknown = NodeModule.createRequire(import.meta.url)("bun:ffi");
    // SAFETY: Bun documents both functions, and the workspace has no types for them. Any
    // other runtime fails to load the module above.
    // @ts-expect-error The module's type is unknown.
    const ffi: Ffi = loaded;
    const library = ffi.dlopen(
      process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6",
      { sigaction: { args: ["i32", "ptr", "ptr"], returns: "i32" } },
    );
    // `struct sigaction` starts with the handler on both systems, where 1 is SIG_IGN.
    const current = new BigUint64Array(32);
    const failed = library.symbols.sigaction(1, null, ffi.ptr(current)) !== 0;
    library.close();

    return failed || current[0] === 1n;
  } catch {
    return true;
  }
}

let known: ReadonlyArray<NodeJS.Signals> | undefined;

/** The signals {@link shutdown} waits for, read before it first listens to them. */
const signals = () =>
  (known ??= ignoresHangup() ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP"]);

/**
 * Resolves with the first shutdown signal the process receives.
 *
 * Until `signal` aborts, the signals do not end the process on their own. One keypress
 * or one closed terminal can deliver a signal twice, as through a wrapper that passes it
 * on, so repeats change nothing at first. Once the shutdown said that it takes a while,
 * another signal ends the process at once, whatever is left to clean up. A `signal` that
 * already aborted leaves the process's handlers as they were, and the promise then never
 * settles.
 */
export function shutdown(signal?: AbortSignal): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    let since: number | undefined;

    const stop = () => {
      for (const name of signals()) {
        process.off(name, received);
      }
      signal?.removeEventListener("abort", stop);
    };

    const received = (name: NodeJS.Signals) => {
      if (since === undefined) {
        since = performance.now();
        resolve(name);
      } else if (performance.now() - since >= SHUTDOWN_FEEDBACK_DELAY_MS) {
        stop();
        process.kill(process.pid, name);
      }
    };

    if (signal?.aborted === true) {
      return;
    }
    for (const name of signals()) {
      process.on(name, received);
    }
    signal?.addEventListener("abort", stop, { once: true });
  });
}

let closedStdioIgnored = false;

/** What a write fails with once the reader of a pipe or the terminal is gone. */
const gone = new Set(["EPIPE", "EIO"]);

/**
 * Prevents a closed stdout or stderr from aborting a CLI process before its Effect
 * finalizers remove discovery records and stop child servers.
 */
export const ignoreClosedStdio: Effect.Effect<void> = Effect.sync(() => {
  if (closedStdioIgnored) {
    return;
  }
  closedStdioIgnored = true;
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === undefined || !gone.has(error.code)) {
        throw error;
      }
    });
  }
});

/**
 * Resolves once the reader of standard output is gone, as `head` is after its last line.
 * Until `signal` aborts, a command that only prints can end then.
 */
export const outputClosed = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const closed = () => resolve();
    const failed = (error: NodeJS.ErrnoException) => {
      if (error.code !== undefined && gone.has(error.code)) {
        resolve();
      }
    };
    process.stdout.on("close", closed);
    process.stdout.on("error", failed);
    signal.addEventListener(
      "abort",
      () => {
        process.stdout.off("close", closed);
        process.stdout.off("error", failed);
      },
      { once: true },
    );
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

/** What a shutdown has to wait for now, as its notice names it. */
let underWay: string | undefined;

/** Runs work that a shutdown waits for, so its notice says `once <what>`. */
export const naming = <A, E, R>(what: string, work: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      underWay = what;
    }),
    () => work,
    () =>
      Effect.sync(() => {
        underWay = undefined;
      }),
  );

/**
 * Schedules a quiet notice on stderr if teardown takes longer than 500ms after a
 * shutdown signal, with what it waits for. Returns a cancel callback so fast shutdowns
 * print nothing.
 */
export function scheduleShutdownFeedback(
  delayMs = SHUTDOWN_FEEDBACK_DELAY_MS,
): () => void {
  const timer = setTimeout(() => {
    const notice =
      underWay === undefined ? "Shutting down..." : `Shutting down once ${underWay}...`;

    process.stderr.write(
      `\n${paint("dim", `${notice} Ctrl-C again stops at once.`)}\n`,
    );
  }, delayMs);
  timer.unref();
  return () => clearTimeout(timer);
}
