/**
 * Supervises a worker thread that holds a runtime’s namespace.
 *
 * An engine built with `@mori/core/Cells` starts its sessions with {@link session},
 * passing the URL of its worker module and how it compiles a cell. The worker decodes
 * each {@link Request}, evaluates it, and answers with a {@link Reply}. Both sides
 * decode what they receive, since structured clone carries no types.
 *
 * Shared memory holds an interrupt counter and the last cancelled run, which the
 * worker reads while code runs. An interrupt or a cancellation first asks the worker to
 * stop through it and through a message, so a busy loop ends and the namespace
 * survives. Code the worker cannot reach, such as one long call into a library, keeps
 * it busy. When the execution has not ended {@link Options.grace} milliseconds after the
 * request, the supervisor terminates the worker and reports a reset, since the runtime
 * lost its namespace with it, and the document replaces the runtime with a fresh one.
 * A read can hold the worker as well, since a getter is code of a cell and a large value is
 * slow to write down. One whose caller left goes on, because the runtime belongs to others
 * too. It gives way once somebody needs the worker, by running a cell or interrupting, and
 * then has the same time to end.
 *
 * A worker that keeps its namespace in shared memory loses nothing. It sends `saved` with
 * what a worker needs to continue, and the supervisor starts the next worker with that.
 * The execution ends `cancelled`, with the namespace as it was before it. What the runtime
 * asks for meanwhile waits for the next worker.
 *
 * Such a worker can also try a cell. What it saved before the trial stays untouched, so a
 * trial that fails, stops, or is taken back leaves the namespace as it was.
 *
 * A worker that sends a message outside {@link Reply} is terminated, which ends the
 * runtime as if the worker had exited.
 *
 * Console text travels in shared memory, which `@mori/core/Console` describes. The
 * supervisor reads it before it handles any other message and before it reports the
 * worker's end, so text an execution printed always comes before its result.
 *
 * Cells evaluate in UTC, so a clock time without a zone, such as the `TIMESTAMP` of a SQL
 * table, reads as the same moment on every server. Threads share the zone of their
 * process, so starting a worker sets `TZ` to `UTC` for the whole process.
 *
 * @example
 * ```ts
 * import * as Worker from "@mori/core/Worker";
 *
 * const launch = (context) =>
 *   Worker.session({
 *     url: new URL("worker.ts", import.meta.url),
 *     context,
 *     compile: ({ code }) => ({ source: code }),
 *   });
 * ```
 *
 * @module
 */
import * as NodeWorker from "node:worker_threads";
import { Effect, Schema } from "effect";
import type { Scope } from "effect";
import * as Backend from "./Backend.ts";
import * as Cells from "./Cells.ts";
import * as Console from "./Console.ts";
import type { ReadResult } from "./Value.ts";
import { lock, Reply } from "./WorkerMessages.ts";
import type {
  Export,
  Load,
  Request,
  Result,
  Run,
  Sample,
  Solve,
  Variable,
  WorkerData,
} from "./WorkerMessages.ts";

/** How long an interrupted execution has to end before its worker is replaced, unless an engine says. */
const patience = 1000;

/** What the supervisor tells its runtime about. */
interface Handlers {
  readonly console: Console.Report;
  /**
   * The supervisor terminated a worker that ignored an interrupt, so the runtime lost
   * its namespace and the supervisor has no worker left. `cause` is what held the worker.
   */
  readonly reset: (cause: "cell" | "read") => void;
  /** The worker exited without being asked to, or broke the protocol. */
  readonly exit: (reason: string) => void;
}

/** What the worker evaluates for one execution, before the supervisor stamps its epoch. */
type Execution =
  | Omit<typeof Run.Type, "epoch">
  | Omit<typeof Load.Type, "epoch">
  | Omit<typeof Export.Type, "epoch">
  | Omit<typeof Solve.Type, "epoch">;

/** How an execution ended, and the tracked values it changed. */
interface Done {
  readonly result: Result;
  readonly updated: ReadonlyArray<typeof Variable.Type>;
}

/** A running worker. */
interface Supervisor {
  /** The language version the worker reported, or undefined. */
  readonly version: string | undefined;
  readonly read: (
    name: string,
    executionId: string,
    update: number,
    accept: string | undefined,
    /** Aborts once nobody waits for the answer. */
    signal: AbortSignal,
  ) => Promise<ReadResult | null>;
  /**
   * Evaluates an execution. Resolves `cancelled` when the worker stops or is terminated.
   *
   * The execution stops at the next interrupt after this call.
   */
  readonly run: (request: Execution) => Promise<Done>;
  readonly forget: (names: ReadonlyArray<string>) => void;
  readonly assign: (name: string, text: string, float: boolean) => void;
  /**
   * Stops every execution started so far, with the work they left running.
   *
   * Executions that start later are unaffected, so an idle worker without background
   * work is left as it was.
   */
  readonly interrupt: () => void;
  /** Stops the executions of `run` and the work they left running. */
  readonly cancel: (run: number) => void;
  /** Keeps what the last trial did, or answers false when there is nothing to keep. */
  readonly keep: () => boolean;
  /** Takes back what the last trial did, unless it was kept. */
  readonly undo: () => void;
  readonly stop: () => Promise<void>;
}

const decodeReply = Schema.decodeUnknownResult(Reply);
const cancelled: Done = { result: { status: "cancelled" }, updated: [] };

interface Launched {
  readonly worker: NodeWorker.Worker;
  readonly version: string | undefined;
  /** The interrupt counter, then the last cancelled run. */
  readonly signals: Int32Array;
  /** The console text the worker wrote. */
  readonly console: Console.Reader;
}

/** What a worker saved last, and the lock that says who may touch it. */
interface Saved {
  readonly state: unknown;
  readonly lock: Int32Array;
  /** How many of the requests it was told are part of it. */
  readonly seen: number;
}

/** Starts the worker at `url` and resolves once it is ready to evaluate. */
async function spawn(url: URL, grace: number, handlers: Handlers): Promise<Supervisor> {
  // Neither Node.js nor Bun follows the `TZ` of a worker's own environment.
  process.env.TZ = "UTC";
  let pending: {
    request: Execution;
    /** The last read that the worker got before it. */
    after: number;
    resolve: (done: Done) => void;
  } | null = null;
  let serial = 0;
  /** The reads the worker has not answered, in the order it takes them. */
  const readers = new Map<
    number,
    { deliver: (sample: (typeof Sample.Type)["result"]) => void; left: boolean }
  >();
  const closeReaders = () => {
    for (const { deliver } of readers.values()) {
      deliver(null);
    }
    readers.clear();
    relieve();
  };
  /** The read the worker is at, or null when an execution is before every other. */
  const reading = () => {
    const [first] = readers;

    return first === undefined || (pending !== null && first[0] > pending.after)
      ? null
      : { id: first[0], left: first[1].left };
  };
  /** Whether somebody interrupted the worker since it began its reads. */
  let wanted = false;
  /** Runs while a read that nobody waits for keeps the worker from somebody. */
  let giving: { readonly id: number; readonly timer: NodeJS.Timeout } | undefined;
  /** Gives the read the worker is at its time to end, once it is in somebody's way. */
  const relieve = () => {
    const read = reading();
    const launched = current;

    wanted &&= read !== null;
    const inTheWay =
      read !== null && read.left && (wanted || pending !== null) ? read.id : null;

    if (giving?.id === inTheWay) {
      return;
    }
    clearTimeout(giving?.timer);
    giving =
      inTheWay === null || launched === null
        ? undefined
        : { id: inTheWay, timer: setTimeout(() => terminate(launched), grace) };
  };
  let stopping = false;
  /** Runs from the first request to stop the pending execution until it ends. */
  let timer: NodeJS.Timeout | undefined;
  let current: Launched | null = null;
  let saved: Saved | null = null;
  /** What a trial left, until it is kept or taken back. */
  let tried: Saved | null = null;
  /** What the worker was told that no saved namespace has yet, by its number. */
  let told: Array<{ readonly number: number; readonly request: Request }> = [];
  let tellings = 0;
  /** The pending execution while no worker has it, which the next one evaluates. */
  let waiting: Execution | null = null;
  /** Whether a worker is on its way that continues from what the last one saved. */
  let succeeding = false;
  /** The last worker's replacement, which a stop waits for. */
  let replacing: Promise<void> = Promise.resolve();

  const take = (next: Saved) => {
    saved = next;
    told = told.filter(({ number }) => number > next.seen);
  };

  const settle = (done: Done) => {
    const ended = pending;

    pending = null;
    waiting = null;
    if (saved === null) {
      // A worker that saves nothing has no successor to tell again.
      told = [];
    }
    clearTimeout(timer);
    timer = undefined;
    relieve();
    ended?.resolve(done);
  };

  const launch = () =>
    new Promise<Launched>((resolve, reject) => {
      const shared: WorkerData = {
        signals: new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT),
        console: Console.allocate(),
        saved: saved && { state: saved.state },
      };
      const worker = new NodeWorker.Worker(url, { workerData: shared });
      let ready = false;
      let reason: string | null = null;
      /** Terminates a worker that broke the protocol, which its exit then reports. */
      const refuse = (cause: string) => {
        reason ??= cause;
        void worker.terminate();
      };
      const text = Console.reader(shared.console, handlers.console, refuse);

      worker.on("message", (message: unknown) => {
        const decoded = decodeReply(message);

        if (decoded._tag === "Failure") {
          refuse("The worker sent an invalid message: " + decoded.failure.message);
          return;
        }

        const reply = decoded.success;

        if (reason !== null) {
          return;
        }

        if (reply.kind === "console") {
          text.signal();
          return;
        }
        text.drain();

        switch (reply.kind) {
          case "sample":
            readers.get(reply.id)?.deliver(reply.result);
            readers.delete(reply.id);
            relieve();
            break;
          case "ready":
            ready = true;
            resolve({
              worker,
              version: reply.version,
              signals: new Int32Array(shared.signals),
              console: text,
            });
            break;
          case "saved": {
            const next = {
              state: reply.state,
              lock: new Int32Array(reply.lock),
              seen: reply.seen,
            };

            if (reply.trial === true) {
              tried = next;
            } else {
              take(next);
            }
            break;
          }
          case "done":
            if (
              pending?.request.executionId === reply.executionId &&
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
        text.drain();
        closeReaders();
        settle(cancelled);
        handlers.exit(reason ?? "The worker exited with code " + code);
      });
    });

  const first = await launch();

  current = first;

  /**
   * Sends a request that no reply answers, once there is a worker to take it.
   *
   * A worker can end before it reads the request, or before it saves what came of it. The
   * next one is then told again.
   */
  const tell = (request: Request) => {
    told.push({ number: ++tellings, request });
    current?.worker.postMessage(request);
  };

  /** Has a worker evaluate the pending execution. */
  const send = ({ worker, signals }: Launched, request: Execution) => {
    worker.postMessage({
      ...request,
      epoch: Atomics.load(signals, 0),
    } satisfies Request);
  };

  /** Ends the execution that waits for the next worker, or its run `run` alone. */
  const forgo = (run?: number) => {
    if (waiting !== null && (run === undefined || waiting.run === run)) {
      settle(cancelled);
    }
  };

  /**
   * Starts a worker from what the one before it saved, and then ends its execution, or has
   * the new one evaluate the one that came meanwhile.
   */
  const succeed = async (ended: Promise<number>, kept: Saved) => {
    try {
      await ended;
      Atomics.store(kept.lock, 0, lock.free);
      const next = await launch();

      if (stopping) {
        await next.worker.terminate();
        return;
      }
      current = next;
      succeeding = false;
      const again = told;

      told = [];
      tellings = 0;
      for (const { request } of again) {
        tell(request);
      }
      if (waiting === null) {
        settle(cancelled);
      } else {
        send(next, waiting);
        waiting = null;
      }
    } catch (error) {
      succeeding = false;
      settle(cancelled);
      if (!stopping) {
        handlers.exit(message(error));
      }
    }
  };

  /**
   * Ends a worker that ignored an interrupt. Another continues from what it saved. When
   * it saved nothing, the supervisor has no worker after it, and the runtime it served
   * has lost its namespace.
   */
  const terminate = (stuck: Launched) => {
    if (current !== stuck) {
      return;
    }
    const kept = saved;
    const cause = reading() === null ? "cell" : "read";

    // The worker is saving its namespace, which takes it a moment.
    if (
      kept !== null &&
      Atomics.compareExchange(kept.lock, 0, lock.free, lock.ended) !== lock.free
    ) {
      const again = setTimeout(() => terminate(stuck), 1);

      if (timer !== undefined) {
        timer = again;
      } else if (giving !== undefined) {
        giving = { ...giving, timer: again };
      }
      return;
    }

    current = null;
    closeReaders();
    const ended = stuck.worker.terminate();

    stuck.console.drain();
    if (kept === null) {
      handlers.reset(cause);
      settle(cancelled);
    } else {
      succeeding = true;
      // Nobody asked an execution to stop that waited behind a read.
      if (pending !== null && timer === undefined) {
        waiting = pending.request;
      }
      replacing = succeed(ended, kept);
    }
  };

  /**
   * Ends the worker when the execution in progress has not ended in time, counted from
   * the first request, so asking again never gives a stuck worker longer.
   */
  const escalate = (launched: Launched) => {
    timer ??= setTimeout(() => terminate(launched), grace);
  };

  return {
    version: first.version,
    read: async (name, executionId, update, accept, signal) => {
      if (succeeding) {
        await replacing;
      }
      const launched = current;

      if (launched === null || stopping) {
        return null;
      }
      const id = ++serial;
      const { promise, resolve } =
        Promise.withResolvers<(typeof Sample.Type)["result"]>();
      const reader = { deliver: resolve, left: false };
      readers.set(id, reader);
      const leave = () => {
        reader.left = true;
        relieve();
      };

      signal.addEventListener("abort", leave, { once: true });
      try {
        launched.worker.postMessage({
          kind: "read",
          accept,
          name,
          executionId,
          update,
          id,
        } satisfies Request);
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
        signal.removeEventListener("abort", leave);
      }
    },
    run: (request) => {
      const launched = current;

      if (stopping || (launched === null && !succeeding)) {
        return Promise.resolve(cancelled);
      }

      const { promise, resolve } = Promise.withResolvers<Done>();

      pending = { request, after: serial, resolve };
      tried = null;
      if (launched === null) {
        waiting = request;
      } else {
        send(launched, request);
      }
      relieve();

      return promise;
    },
    forget: (names) => {
      tell({ kind: "forget", names });
    },
    assign: (name, text, float) => {
      tell({ kind: "assign", name, text, float });
    },
    interrupt: () => {
      const launched = current;

      if (launched === null) {
        forgo();
        return;
      }

      Atomics.add(launched.signals, 0, 1);
      launched.worker.postMessage({ kind: "interrupt" } satisfies Request);

      if (pending !== null) {
        escalate(launched);
      } else {
        wanted = true;
        relieve();
      }
    },
    cancel: (run) => {
      const launched = current;

      if (launched === null) {
        forgo(run);
        return;
      }

      Atomics.store(launched.signals, 1, run);
      launched.worker.postMessage({ kind: "cancel", run } satisfies Request);

      if (pending?.request.run === run) {
        escalate(launched);
      }
    },
    keep: () => {
      if (tried === null || current === null) {
        return false;
      }
      // The next worker continues from here, whether or not this one hears of it.
      take(tried);
      tried = null;
      current.worker.postMessage({ kind: "keep" } satisfies Request);

      return true;
    },
    undo: () => {
      if (tried !== null) {
        tried = null;
        current?.worker.postMessage({ kind: "undo" } satisfies Request);
      }
    },
    stop: async () => {
      stopping = true;
      closeReaders();
      const launched = current;

      current = null;
      launched?.console.drain();
      settle(cancelled);
      if (launched) {
        // Bun cannot end a thread that WebAssembly keeps, so code that asks is told first.
        Atomics.add(launched.signals, 0, 1);
      }
      await launched?.worker.terminate();
      await replacing;
    },
  };
}

/** What a worker evaluates for a cell's code: its source and the names it supplies. */
export interface Compiled {
  readonly source: string;
  /** Names the worker supplies itself, which the source receives before its inputs. */
  readonly provide?: ReadonlyArray<string> | undefined;
  /** What the source needs beside its text, such as a compiled program. */
  readonly payload?: unknown;
}

/** How {@link session} runs one engine's cells in its worker. */
export interface Options<C extends Cells.Cell> {
  /** The module the worker thread runs. */
  readonly url: URL;
  readonly context: Cells.Launch<C>;
  /** The source the worker evaluates for an execution, or null for a cell that cannot run. */
  readonly compile: (execution: Cells.Execution<C>) => Compiled | null;
  /**
   * How many milliseconds an interrupted execution has to end before its worker is
   * replaced. Defaults to a second.
   */
  readonly grace?: number | undefined;
  /**
   * Whether a whole number committed to the live value `cell` declares binds as a
   * floating-point number. Defaults to never.
   */
  readonly float?: ((cell: C) => boolean) | undefined;
}

const message = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** The session's view of how an execution in the worker ended. */
const done =
  (code: string) =>
  ({ result, updated }: Done): Cells.Done => ({
    updated,
    result:
      result.status === "failed"
        ? {
            status: "failed",
            name: result.name,
            message: result.message,
            traceback: result.traceback,
            range: Cells.lineRange(code, result.line),
          }
        : result,
  });

/** A session in a worker, with what a worker that saves its namespace can do besides. */
export interface Session<C extends Cells.Cell> extends Cells.Session<C> {
  /** Replaces the value of a live binding, as {@link Cells.Spec.assign} does. */
  readonly assign: (commit: Cells.Commit<C>) => Effect.Effect<void>;
  /** Evaluates an execution as a trial, which {@link undo} takes back until it is kept. */
  readonly attempt: Cells.Session<C>["run"];
  /** Keeps what the last trial did, or answers false when there is nothing to keep. */
  readonly keep: Effect.Effect<boolean>;
  readonly undo: Effect.Effect<void>;
  /** Hands the worker a question whose answer arrives as the result's `json`. */
  readonly ask: (question: {
    readonly executionId: string;
    readonly token: number;
    readonly source: string;
  }) => Effect.Effect<Cells.Result>;
}

/** Starts the worker of one runtime as its session, which closing the scope stops. */
export const session = <C extends Cells.Cell>(
  options: Options<C>,
): Effect.Effect<Session<C>, Backend.BackendError, Scope.Scope> => {
  const { context } = options;
  const float = options.float ?? (() => false);

  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        spawn(options.url, options.grace ?? patience, {
          console: context.console,
          reset: (cause) =>
            context.reset(
              cause === "read"
                ? "Reading a value did not end within a second of somebody needing its engine, so the worker was terminated and the runtime replaced"
                : "A cell did not stop within a second of being asked to, so its worker was terminated and the runtime replaced",
            ),
          exit: context.exit,
        }),
      catch: (cause) => new Backend.BackendError({ message: message(cause) }),
    }),
    (worker) => Effect.promise(() => worker.stop()),
  ).pipe(
    Effect.map((worker): Session<C> => {
      const run = (execution: Cells.Execution<C>, trial: { readonly trial?: true }) => {
        const compiled = options.compile(execution);

        if (compiled === null) {
          return Effect.succeed<Cells.Done>({
            result: { status: "cancelled" },
            updated: [],
          });
        }

        const { payload } = compiled;
        const request: Execution = {
          kind: "run",
          executionId: execution.executionId,
          run: execution.token,
          source: compiled.source,
          label: execution.label,
          provide: compiled.provide ?? [],
          inputs: execution.inputs,
          outputs: execution.outputs,
          track: execution.track,
          ...trial,
        };

        return Effect.promise(() =>
          worker.run(payload === undefined ? request : { ...request, payload }),
        ).pipe(Effect.map(done(execution.code)));
      };

      return {
        version: worker.version,
        run: (execution) => run(execution, {}),
        attempt: (execution) => run(execution, { trial: true }),
        keep: Effect.sync(() => worker.keep()),
        undo: Effect.sync(() => worker.undo()),
        ask: ({ executionId, token, source }) =>
          Effect.promise(() =>
            worker.run({ kind: "solve", executionId, run: token, source }),
          ).pipe(Effect.map((answer) => done("")(answer).result)),
        load: ({ executionId, token, name, cell, text }) =>
          Effect.promise(() =>
            worker.run({
              kind: "load",
              executionId,
              run: token,
              name,
              text,
              float: float(cell),
            }),
          ).pipe(Effect.map(done(""))),
        export: ({ executionId, token, name, limit }) =>
          Effect.promise(() =>
            worker.run({ kind: "export", executionId, run: token, name, limit }),
          ).pipe(Effect.map(done(""))),
        assign: ({ name, text, cell }) =>
          Effect.sync(() => worker.assign(name, text, float(cell))),
        forget: (names) => Effect.sync(() => worker.forget(names)),
        read: (name, revision, accept) =>
          Effect.tryPromise({
            try: (signal) =>
              worker.read(name, revision.execution_id, revision.update, accept, signal),
            catch: (cause) => new Backend.BackendError({ message: message(cause) }),
          }),
        stops: {
          all: Effect.sync(() => worker.interrupt()),
          run: (token) => Effect.sync(() => worker.cancel(token)),
        },
      };
    }),
  );
};
