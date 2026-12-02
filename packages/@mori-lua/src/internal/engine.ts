/**
 * Owns the worker thread of one Lua runtime and the executions sent to it.
 *
 * An interrupt or a cancellation first asks the execution to stop through shared
 * memory, which the prelude's count hook reads, so a busy loop ends and the namespace
 * survives. Work the hook cannot reach, such as one long call into a library function,
 * keeps the worker busy. When the execution has not ended {@link grace} milliseconds
 * after the request, the engine terminates the worker and starts a fresh one with an
 * empty namespace, and calls {@link Handlers.reset} so the runtime forgets what was
 * bound.
 *
 * A worker that sends a message outside {@link Messages.Reply} is terminated, which
 * ends the runtime as if the worker had exited.
 *
 * @module
 */
import type { ReadResult } from "@mori/core/Value";
import * as NodeWorker from "node:worker_threads";
import { Result, Schema } from "effect";
import * as Messages from "./messages.ts";

/** How long an interrupted execution has to end before its worker is replaced. */
const grace = 1000;

/** What the engine tells its runtime about. */
export interface Handlers {
  readonly console: (
    executionId: string,
    stream: "stdout" | "stderr",
    text: string,
  ) => void;
  /** The worker was replaced after an interrupt, so the namespace is empty. */
  readonly reset: () => void;
  /** The worker exited without being asked to, or broke the protocol. */
  readonly exit: (reason: string) => void;
}

/** What the worker evaluates for one execution, before the engine stamps its epoch. */
type Execution =
  | Omit<typeof Messages.Run.Type, "epoch">
  | Omit<typeof Messages.Load.Type, "epoch">
  | Omit<typeof Messages.Export.Type, "epoch">;

/** How an execution ended, and the tracked values it changed. */
export interface Done {
  readonly result: Messages.Result;
  readonly updated: ReadonlyArray<typeof Messages.Variable.Type>;
}

/** A running worker. */
export interface Engine {
  /** The Lua version the worker runs, such as `Lua 5.4`. */
  readonly version: string;
  readonly read: (
    name: string,
    executionId: string,
    update: number,
    accept?: string,
  ) => Promise<ReadResult | null>;
  /**
   * Evaluates an execution. Resolves `cancelled` when the worker stops or is replaced.
   *
   * The execution stops at the next interrupt after this call.
   */
  readonly run: (request: Execution) => Promise<Done>;
  readonly forget: (names: ReadonlyArray<string>) => void;
  /**
   * Replaces a bound live value with the JSON `text` and advances its update. With
   * `float`, a whole number binds as a Lua float.
   */
  readonly assign: (name: string, text: string, float: boolean) => void;
  /**
   * Stops every execution started so far.
   *
   * Executions that start later are unaffected, so an idle worker is left as it was.
   */
  readonly interrupt: () => void;
  /** Stops the executions of `run`. */
  readonly cancel: (run: number) => void;
  readonly stop: () => Promise<void>;
}

const url = new URL("worker.ts", import.meta.url);
const decodeReply = Schema.decodeUnknownResult(Messages.Reply);
const cancelled: Done = { result: { status: "cancelled" }, updated: [] };

interface Launched {
  readonly worker: NodeWorker.Worker;
  readonly version: string;
  /** The interrupt counter, then the last cancelled run. */
  readonly signals: Int32Array;
}

/** Starts a worker and resolves once it is ready to evaluate. */
export async function spawn(handlers: Handlers): Promise<Engine> {
  let pending: {
    executionId: string;
    run: number;
    resolve: (done: Done) => void;
  } | null = null;
  let serial = 0;
  const readers = new Map<
    number,
    (sample: (typeof Messages.Sample.Type)["result"]) => void
  >();
  const closeReaders = () => {
    for (const deliver of readers.values()) {
      deliver(null);
    }
    readers.clear();
  };
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Launched | null = null;
  let replacing: Promise<Launched> | null = null;

  const settle = (done: Done) => {
    const waiting = pending;

    pending = null;
    clearTimeout(timer);
    waiting?.resolve(done);
  };

  const launch = () =>
    new Promise<Launched>((resolve, reject) => {
      const flag = new SharedArrayBuffer(8);
      const worker = new NodeWorker.Worker(url, { workerData: { flag } });
      let ready = false;
      let reason: string | null = null;

      worker.on("message", (message: unknown) => {
        const decoded = decodeReply(message);

        if (Result.isFailure(decoded)) {
          reason ??= "The worker sent an invalid message: " + decoded.failure.message;
          void worker.terminate();
          return;
        }

        const reply = decoded.success;

        if (reason !== null) {
          return;
        }

        switch (reply.kind) {
          case "sample":
            readers.get(reply.id)?.(reply.result);
            readers.delete(reply.id);
            break;
          case "ready":
            ready = true;
            resolve({ worker, version: reply.version, signals: new Int32Array(flag) });
            break;
          case "console":
            handlers.console(reply.executionId, reply.stream, reply.text);
            break;
          case "done":
            if (
              pending?.executionId === reply.executionId &&
              current?.worker === worker
            ) {
              settle({ result: reply.result, updated: reply.updated });
            }
            break;
        }
      });
      worker.on("error", (error: Error) => {
        reason ??= error.message;
      });
      worker.on("exit", (code) => {
        if (!ready) {
          reject(new Error(reason ?? "The worker exited with code " + code));
          return;
        }

        if (current?.worker !== worker || stopping) {
          return;
        }

        current = null;
        closeReaders();
        settle(cancelled);
        handlers.exit(reason ?? "The worker exited with code " + code);
      });
    });

  const first = await launch();

  current = first;

  /** Replaces a worker that ignored an interrupt. */
  const replace = (stuck: Launched) => {
    if (current !== stuck) {
      return;
    }

    current = null;
    closeReaders();
    replacing = launch();
    void stuck.worker.terminate();
    void replacing.then(
      (next) => {
        replacing = null;

        if (stopping) {
          void next.worker.terminate();
          return;
        }

        current = next;
        settle(cancelled);
        handlers.reset();
      },
      (error: unknown) => {
        replacing = null;
        settle(cancelled);
        handlers.exit(String(error));
      },
    );
  };

  const ready = async () => current ?? (await replacing);

  /** Replaces the worker when the execution in progress has not ended in time. */
  const escalate = (launched: Launched) => {
    clearTimeout(timer);
    timer = setTimeout(() => replace(launched), grace);
  };

  return {
    version: first.version,
    read: async (name, executionId, update, accept) => {
      if (!current || stopping) {
        return null;
      }
      const id = ++serial;
      const { promise, resolve } =
        Promise.withResolvers<(typeof Messages.Sample.Type)["result"]>();
      readers.set(id, resolve);
      try {
        current.worker.postMessage({
          kind: "read",
          accept,
          name,
          executionId,
          update,
          id,
        } satisfies Messages.Request);
        const sample = await promise;
        if (sample === null) {
          return null;
        }
        if ("error" in sample) {
          throw new Error(sample.error);
        }
        return { ...sample, mode: "sample" };
      } finally {
        readers.delete(id);
      }
    },
    run: async (request) => {
      const launched = await ready();

      if (launched === null || stopping) {
        return cancelled;
      }

      const { promise, resolve } = Promise.withResolvers<Done>();

      pending = { executionId: request.executionId, run: request.run, resolve };
      launched.worker.postMessage({
        ...request,
        epoch: Atomics.load(launched.signals, 0),
      } satisfies typeof Messages.Request.Type);

      return promise;
    },
    forget: (names) => {
      current?.worker.postMessage({ kind: "forget", names } satisfies Messages.Request);
    },
    assign: (name, text, float) => {
      current?.worker.postMessage({
        kind: "assign",
        name,
        text,
        float,
      } satisfies Messages.Request);
    },
    interrupt: () => {
      const launched = current;

      if (launched === null) {
        return;
      }

      Atomics.add(launched.signals, 0, 1);

      if (pending !== null) {
        escalate(launched);
      }
    },
    cancel: (run) => {
      const launched = current;

      if (launched === null) {
        return;
      }

      Atomics.store(launched.signals, 1, run);
      launched.worker.postMessage({ kind: "cancel", run } satisfies Messages.Request);

      if (pending?.run === run) {
        escalate(launched);
      }
    },
    stop: async () => {
      stopping = true;
      closeReaders();
      const launched = current;

      current = null;
      settle(cancelled);
      await launched?.worker.terminate();
      await replacing?.then(
        (next) => next.worker.terminate(),
        () => undefined,
      );
    },
  };
}
