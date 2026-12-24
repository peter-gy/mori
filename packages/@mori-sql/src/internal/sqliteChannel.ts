/**
 * A SQLite worker process that answers one call at a time.
 *
 * Every call carries an id and only the answer with that id settles it, so a caller
 * never receives another's answer. A call keeps its turn until its answer arrives or the
 * process has closed, whatever became of its caller.
 *
 * @module
 */
import * as Child from "node:child_process";
import { Effect, Semaphore } from "effect";
import { settled } from "./driver.ts";
import type {
  Answer,
  Calls,
  Database,
  Message,
  Op,
  Session,
} from "./sqliteProtocol.ts";

/** The Node.js executable that runs the workers. */
export const node = process.versions.bun ? "node" : process.execPath;

export interface Options {
  /** The database a new process opens. */
  readonly database: () => Database;
  /**
   * What an abandoned call does to the process. `stop` ends the process and frees the
   * channel at once. `finish` keeps the process for the state it holds and waits until
   * the call ends, which an abandoned `read` does within a few thousand rows.
   */
  readonly abandoned: "stop" | "finish";
  /** Identifies the contents a process opened. One that opened others is replaced. */
  readonly version?: () => string | undefined;
  /** Receives the session's state from every call that changed it, abandoned or not. */
  readonly onSession?: (session: Session) => void;
  /** Runs once a process has closed, before the call it was answering fails. */
  readonly onClose?: () => void;
}

interface Running {
  readonly child: Child.ChildProcess;
  readonly version: string | undefined;
  readonly closed: Promise<void>;
}

export const make = (options: Options) => {
  const turn = Semaphore.makeUnsafe(1);
  let running: Running | undefined;
  let answering = false;
  let ended = false;
  let calls = 0;

  const kill = () => running?.child.kill("SIGKILL");
  const close = async () => {
    kill();
    await running?.closed;
  };

  const spawn = (): Running => {
    const child = Child.fork(new URL("sqliteWorker.ts", import.meta.url), [], {
      execPath: node,
      execArgv: [],
      // SQLite's `localtime` follows the process.
      env: { ...process.env, TZ: "UTC" },
      // Bun and Node.js share only the JSON wire format.
      serialization: "json",
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const closed = new Promise<void>((resolve) => {
      child.once("close", () => {
        running = undefined;
        options.onClose?.();
        resolve();
      });
    });
    return { child, version: options.version?.(), closed };
  };

  const send = async <K extends Op>(
    { child, closed }: Running,
    op: K,
    request: Calls[K]["request"],
    signal?: AbortSignal,
  ) => {
    calls += 1;
    const id = calls;
    const call: Message<K> = { id, op, request };
    const answered = Promise.withResolvers<Calls[K]["reply"]>();
    const receive = (answer: Answer<K>) => {
      if (answer.id !== id) {
        return;
      }
      if (answer.session) {
        options.onSession?.(answer.session);
      }
      if ("error" in answer) {
        answered.reject(new Error(answer.error));
        return;
      }
      answered.resolve(answer.reply);
    };
    const abandon = () => {
      if (options.abandoned === "stop") {
        child.kill("SIGKILL");
      } else if (child.connected) {
        child.send({ abandon: id });
      }
    };

    child.on("message", receive);
    child.on("error", answered.reject);
    signal?.addEventListener("abort", abandon, { once: true });
    void closed.then(() => {
      answered.reject(new Error("SQLite execution interrupted"));
    });
    child.send(call, (error) => {
      if (error) {
        answered.reject(error);
      }
    });

    try {
      return await answered.promise;
    } finally {
      child.off("message", receive);
      child.off("error", answered.reject);
      signal?.removeEventListener("abort", abandon);
      // An answer can arrive from a process that is already being stopped.
      if (child.killed) {
        await closed;
      }
    }
  };

  const ready = async (signal: AbortSignal) => {
    if (running !== undefined) {
      const { child, version, closed } = running;
      if (version !== options.version?.()) {
        await close();
      } else if (child.killed || !child.connected) {
        // A stopped process stays connected until it closes, and drops what it receives.
        await closed;
      } else {
        return running;
      }
    }
    signal.throwIfAborted();
    if (ended) {
      // Nobody is left to stop another process.
      throw new Error("The database is closed");
    }
    const started = spawn();
    running = started;
    try {
      await send(started, "open", options.database());
      return started;
    } catch (error) {
      await close();
      throw error;
    }
  };

  return {
    /** Answers one call after the calls before it. An abandoned call in the queue never runs. */
    call: <K extends Op>(op: K, request: Calls[K]["request"]) =>
      turn.withPermits(1)(
        settled(async (signal) => {
          answering = true;
          try {
            const process = await ready(signal);
            signal.throwIfAborted();
            return await send(process, op, request, signal);
          } finally {
            answering = false;
          }
        }),
      ),
    /** Whether a process holds the channel's state. */
    active: () => running?.child.connected === true && !running.child.killed,
    /** Ends the process if it is answering a call, which then fails. */
    interrupt: Effect.sync(() => {
      if (answering) {
        kill();
      }
    }),
    /** Ends the process. The next call starts another. */
    stop: Effect.promise(close),
    /** Ends the process for good, so the calls in the queue fail. */
    end: Effect.promise(() => {
      ended = true;
      return close();
    }),
  };
};
