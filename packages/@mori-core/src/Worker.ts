/**
 * A runtime whose namespace lives in a worker thread: the messages between the runtime
 * and its worker, and the supervisor that owns the worker.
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
 * it busy. When the execution has not ended {@link grace} milliseconds after the
 * request, the supervisor terminates the worker and reports a reset, since the runtime
 * lost its namespace with it, and the document replaces the runtime with a fresh one.
 * A worker that sends a message outside {@link Reply} is terminated, which ends the
 * runtime as if the worker had exited.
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
import * as Rows from "@mori/relations";
import { Effect, Schema } from "effect";
import type { Scope } from "effect";
import * as Backend from "./Backend.ts";
import * as Cells from "./Cells.ts";
import type { ReadResult } from "./Value.ts";

/** Protocol media, as the worker renders it. */
export const Media = Schema.Struct({ mimetype: Schema.String, data: Schema.String });

/** Evaluates one compiled cell or scratch execution. */
export const Run = Schema.Struct({
  kind: Schema.Literal("run"),
  executionId: Schema.String,
  /** The run the execution belongs to, which a cancellation names. */
  run: Schema.Number,
  /** The interrupt count when the execution was sent, which later interrupts exceed. */
  epoch: Schema.Number,
  source: Schema.String,
  /** The cell's name, or its id for an anonymous cell, or `scratch`, which errors name. */
  label: Schema.String,
  /** Names the worker supplies itself, which the source receives before its inputs. */
  provide: Schema.Array(Schema.String),
  /** Namespace names the execution reads, whose values the source receives in order. */
  inputs: Schema.Array(Schema.String),
  /** Names to bind to the values the execution leaves when it succeeds. */
  outputs: Schema.Array(Schema.String),
  /** Namespace names whose values to compare before and after, to report changes. */
  track: Schema.Array(Schema.String),
});

/**
 * Binds `name` to a fresh value decoded from JSON text, as an import cell or a live
 * value does.
 *
 * The runtime resolved the text from its spool or its live bindings, so the worker
 * never reads a value it was not handed.
 */
export const Load = Schema.Struct({
  kind: Schema.Literal("load"),
  executionId: Schema.String,
  run: Schema.Number,
  epoch: Schema.Number,
  name: Schema.String,
  text: Schema.String,
  /** Whether a whole number binds as a floating-point number. */
  float: Schema.Boolean,
});

/**
 * Serializes the value bound to `name` under the transfer contract, as an export cell
 * does.
 *
 * The text arrives as the result's `json`, a table as Arrow IPC in `arrow`, or the
 * execution fails with the refusal. The writer stops once the text passes `limit`
 * bytes.
 */
export const Export = Schema.Struct({
  kind: Schema.Literal("export"),
  executionId: Schema.String,
  run: Schema.Number,
  epoch: Schema.Number,
  name: Schema.String,
  limit: Schema.Number,
});

/**
 * Replaces the value of a live binding the namespace holds and advances its update, so
 * the cells that read it run with the value a client committed.
 */
const Assign = Schema.Struct({
  kind: Schema.Literal("assign"),
  name: Schema.String,
  text: Schema.String,
  float: Schema.Boolean,
});

/** Removes names from the namespace. */
const Forget = Schema.Struct({
  kind: Schema.Literal("forget"),
  names: Schema.Array(Schema.String),
});

/** Stops every execution started so far, including work they left running. */
const Interrupt = Schema.Struct({ kind: Schema.Literal("interrupt") });

/** Stops the executions of one run, including work they left running. */
const Cancel = Schema.Struct({ kind: Schema.Literal("cancel"), run: Schema.Number });

/** Samples the value of `name` while it holds the requested revision. */
const Read = Schema.Struct({
  kind: Schema.Literal("read"),
  accept: Schema.optional(Schema.String),
  id: Schema.Number,
  name: Schema.String,
  executionId: Schema.String,
  update: Schema.Int,
});

/** A message the worker receives. */
export const Request = Schema.Union([
  Run,
  Load,
  Export,
  Assign,
  Forget,
  Interrupt,
  Cancel,
  Read,
]);

export type Request = typeof Request.Type;

/** A namespace value as the runtime publishes it. */
export const Variable = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  preview: Schema.String,
});

/** An execution's result. */
export const Result = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("succeeded"),
    output: Schema.NullOr(Media),
    rows: Schema.optionalKey(Rows.Snapshot),
    variables: Schema.Array(Variable),
    /** The JSON an export serialized. */
    json: Schema.optionalKey(Schema.String),
    /** The Arrow IPC stream an export serialized a table to. */
    arrow: Schema.optionalKey(Schema.Array(Schema.Uint8Array)),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    name: Schema.NullOr(Schema.String),
    message: Schema.String,
    traceback: Schema.String,
    /** The cell's one-based line the error came from, when the worker knows. */
    line: Schema.NullOr(Schema.Number),
  }),
  Schema.Struct({ status: Schema.Literal("cancelled") }),
]);

export type Result = typeof Result.Type;

/** A value sample the worker sends for a read. */
export const Sample = Schema.Struct({
  kind: Schema.Literal("sample"),
  id: Schema.Number,
  result: Schema.Union([
    Schema.Struct({
      encoding: Schema.Literals(["arrow", "json"]),
      chunks: Schema.Array(Schema.Uint8Array),
      capturedAt: Schema.String,
    }),
    Schema.Struct({ encoding: Schema.Literals(["arrow", "json"]) }),
    Schema.Struct({ error: Schema.String }),
    Schema.Null,
  ]),
});

/** A message the worker sends. */
export const Reply = Schema.Union([
  Sample,
  /** The worker is ready to evaluate, and runs `version` of its language, if it says. */
  Schema.Struct({
    kind: Schema.Literal("ready"),
    version: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("console"),
    executionId: Schema.String,
    stream: Schema.Literals(["stdout", "stderr"]),
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("done"),
    executionId: Schema.String,
    result: Result,
    /** Tracked values whose contents the execution changed. */
    updated: Schema.Array(Variable),
  }),
]);

export type Reply = typeof Reply.Type;

/** How long an interrupted execution has to end before its worker is replaced. */
const grace = 1000;

/** What the supervisor tells its runtime about. */
interface Handlers {
  readonly console: (
    executionId: string,
    stream: "stdout" | "stderr",
    text: string,
  ) => void;
  /**
   * The supervisor terminated a worker that ignored an interrupt, so the runtime lost
   * its namespace and the supervisor has no worker left.
   */
  readonly reset: () => void;
  /** The worker exited without being asked to, or broke the protocol. */
  readonly exit: (reason: string) => void;
}

/** What the worker evaluates for one execution, before the supervisor stamps its epoch. */
type Execution =
  | Omit<typeof Run.Type, "epoch">
  | Omit<typeof Load.Type, "epoch">
  | Omit<typeof Export.Type, "epoch">;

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
    accept?: string,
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
  readonly stop: () => Promise<void>;
}

const decodeReply = Schema.decodeUnknownResult(Reply);
const cancelled: Done = { result: { status: "cancelled" }, updated: [] };

interface Launched {
  readonly worker: NodeWorker.Worker;
  readonly version: string | undefined;
  /** The interrupt counter, then the last cancelled run. */
  readonly signals: Int32Array;
}

/** Starts the worker at `url` and resolves once it is ready to evaluate. */
async function spawn(url: URL, handlers: Handlers): Promise<Supervisor> {
  let pending: {
    executionId: string;
    run: number;
    resolve: (done: Done) => void;
  } | null = null;
  let serial = 0;
  const readers = new Map<number, (sample: (typeof Sample.Type)["result"]) => void>();
  const closeReaders = () => {
    for (const deliver of readers.values()) {
      deliver(null);
    }
    readers.clear();
  };
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Launched | null = null;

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

        if (decoded._tag === "Failure") {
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

  /**
   * Ends a worker that ignored an interrupt. The supervisor has no worker after it,
   * and the runtime it served has lost its namespace.
   */
  const terminate = (stuck: Launched) => {
    if (current !== stuck) {
      return;
    }

    current = null;
    closeReaders();
    void stuck.worker.terminate();
    handlers.reset();
    settle(cancelled);
  };

  /** Ends the worker when the execution in progress has not ended in time. */
  const escalate = (launched: Launched) => {
    clearTimeout(timer);
    timer = setTimeout(() => terminate(launched), grace);
  };

  return {
    version: first.version,
    read: async (name, executionId, update, accept) => {
      if (!current || stopping) {
        return null;
      }
      const id = ++serial;
      const { promise, resolve } =
        Promise.withResolvers<(typeof Sample.Type)["result"]>();
      readers.set(id, resolve);
      try {
        current.worker.postMessage({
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
      }
    },
    run: (request) => {
      const launched = current;

      if (launched === null || stopping) {
        return Promise.resolve(cancelled);
      }

      const { promise, resolve } = Promise.withResolvers<Done>();

      pending = { executionId: request.executionId, run: request.run, resolve };
      launched.worker.postMessage({
        ...request,
        epoch: Atomics.load(launched.signals, 0),
      } satisfies Request);

      return promise;
    },
    forget: (names) => {
      current?.worker.postMessage({ kind: "forget", names } satisfies Request);
    },
    assign: (name, text, float) => {
      current?.worker.postMessage({
        kind: "assign",
        name,
        text,
        float,
      } satisfies Request);
    },
    interrupt: () => {
      const launched = current;

      if (launched === null) {
        return;
      }

      Atomics.add(launched.signals, 0, 1);
      launched.worker.postMessage({ kind: "interrupt" } satisfies Request);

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
      launched.worker.postMessage({ kind: "cancel", run } satisfies Request);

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
    },
  };
}

/** What a worker evaluates for a cell's code: its source and the names it supplies. */
export interface Compiled {
  readonly source: string;
  /** Names the worker supplies itself, which the source receives before its inputs. */
  readonly provide?: ReadonlyArray<string> | undefined;
}

/** How {@link session} runs one engine's cells in its worker. */
export interface Options<C extends Cells.Cell> {
  /** The module the worker thread runs. */
  readonly url: URL;
  readonly context: Cells.Launch<C>;
  /** The source the worker evaluates for an execution, or null for a cell that cannot run. */
  readonly compile: (execution: Cells.Execution<C>) => Compiled | null;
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

/** Starts the worker of one runtime as its session, which closing the scope stops. */
export const session = <C extends Cells.Cell>(
  options: Options<C>,
): Effect.Effect<Cells.Session<C>, Backend.BackendError, Scope.Scope> => {
  const { context } = options;
  const float = options.float ?? (() => false);

  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        spawn(options.url, {
          console: context.console,
          reset: () =>
            context.reset(
              "A cell did not stop within a second of being asked to, so its worker was terminated and the runtime replaced",
            ),
          exit: context.exit,
        }),
      catch: (cause) => new Backend.BackendError({ message: message(cause) }),
    }),
    (worker) => Effect.promise(() => worker.stop()),
  ).pipe(
    Effect.map((worker): Cells.Session<C> => ({
      version: worker.version,
      run: (execution) => {
        const compiled = options.compile(execution);

        if (compiled === null) {
          return Effect.succeed({ result: { status: "cancelled" }, updated: [] });
        }

        return Effect.promise(() =>
          worker.run({
            kind: "run",
            executionId: execution.executionId,
            run: execution.token,
            source: compiled.source,
            label: execution.label,
            provide: compiled.provide ?? [],
            inputs: execution.inputs,
            outputs: execution.outputs,
            track: execution.track,
          }),
        ).pipe(Effect.map(done(execution.code)));
      },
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
      assign: (name, text, cell) =>
        Effect.sync(() => worker.assign(name, text, float(cell))),
      forget: (names) => Effect.sync(() => worker.forget(names)),
      read: (name, revision, accept) =>
        Effect.tryPromise({
          try: () => worker.read(name, revision.execution_id, revision.update, accept),
          catch: (cause) => new Backend.BackendError({ message: message(cause) }),
        }),
      interrupt: Effect.sync(() => worker.interrupt()),
      cancel: (token) => Effect.sync(() => worker.cancel(token)),
    })),
  );
};
