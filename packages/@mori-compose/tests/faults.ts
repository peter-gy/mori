import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import type * as Records from "@mori/core/Records";
import { Effect, Exit, Layer } from "effect";
import type * as Engine from "@mori/core/Engine";

/** The host operations the coordinator calls on an engine host. */
type Operation =
  | "create"
  | "delete"
  | "edit"
  | "start"
  | "stop"
  | "run"
  | "cancel"
  | "interrupt";

/** A call the coordinator made on an engine host, and what became of it. */
export interface Call {
  readonly operation: Operation;
  readonly notebookId: string | null;
  readonly body: unknown;
  /** When the call reached the host, on the test's {@link Clock}, or null. */
  reached: number | null;
  /** How the host answered, or null while it has not. */
  outcome: "succeeded" | "failed" | null;
  /** The host's answer, such as the run a `run` call admitted. */
  answer: unknown;
}

/**
 * What happens to the next call that matches.
 *
 * `hold` keeps the call from the host until `until` settles, `answer` keeps the host's
 * answer from the coordinator until then, and `refuse` answers with a conflict
 * without reaching the host. `before` runs as the call matches, and a fault with
 * `when` waits for a call `when` accepts.
 */
interface Fault {
  readonly operation: Operation;
  readonly kind: "hold" | "answer" | "refuse";
  readonly until?: Promise<void>;
  readonly before?: (call: Call) => void;
  readonly when?: (call: Call) => boolean;
}

/** Turns one entry of a child's log into the entries the coordinator receives instead. */
type Rewrite = (entry: Records.Written) => ReadonlyArray<Records.Written>;

/** An engine whose host calls and log the test controls. */
export interface Controlled {
  readonly engine: Engine.Engine;
  readonly calls: Array<Call>;
  /** Applies `fault` to the next call that matches it. */
  readonly inject: (fault: Fault) => void;
  /**
   * Holds the entries `held` selects from those the host delivers from now on, and
   * answers a function that delivers them in order and stops holding.
   */
  readonly hold: (
    held?: (entry: Records.Written, notebookId: string) => boolean,
  ) => () => void;
  /**
   * Rewrites every entry the host delivers from now on, until called with undefined.
   * `own` answers the host's id for an execution id that the rewriting replaced.
   */
  readonly rewrite: (
    rewrite: Rewrite | undefined,
    own?: (id: string) => string,
  ) => void;
  /** The engine's own host, which no fault reaches. */
  readonly host: () => Host.Interface;
  /** The execution child, the last notebook the coordinator started a runtime in. */
  readonly execution: () => string;
}

/** A counter one test shares among its controlled engines, to order calls and events. */
export interface Clock {
  /** Advances the clock and answers the new reading. */
  readonly tick: () => number;
}

/** A clock that starts at zero, for one test. */
export const clock = (): Clock => {
  let now = 0;

  return { tick: () => ++now };
};

/** Whether a call cancelled a child run. */
export const cancelled = (call: Call) => call.operation === "cancel";

/** The calls that admitted or asked to admit a child run. */
export const admissions = (calls: ReadonlyArray<Call>) =>
  calls.filter((call) => call.operation === "run" && call.reached !== null);

const isRecord = (value: unknown): value is Records.Written["data"] =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Rewrites an entry's data through its JSON text. */
export const edited = (
  entry: Records.Written,
  change: (text: string) => string,
): Records.Written => {
  const data: unknown = JSON.parse(change(JSON.stringify(entry.data)));

  if (!isRecord(data)) {
    throw new Error(`The edit turned the ${entry.event} entry into ${String(data)}`);
  }

  return { ...entry, data };
};

const same = (id: string) => id;

/**
 * Wraps the host an engine launches so a test can break it. Engines that share `time`
 * order their calls on one clock.
 */
export function controlled(base: Engine.Engine, time: Clock): Controlled {
  const calls: Array<Call> = [];
  const faults: Array<Fault> = [];
  let holding: {
    readonly test: (entry: Records.Written, notebookId: string) => boolean;
    readonly pending: Array<() => void>;
  } | null = null;
  let rewriting: Rewrite | undefined;
  let ownId = same;
  let raw: Host.Interface | undefined;
  let started = "";

  const take = (call: Call) => {
    const index = faults.findIndex(
      (fault) => fault.operation === call.operation && (fault.when?.(call) ?? true),
    );

    return index === -1 ? undefined : faults.splice(index, 1)[0];
  };

  const call = <A, E>(
    operation: Operation,
    notebookId: string | null,
    body: unknown,
    work: Effect.Effect<A, E>,
  ): Effect.Effect<A, E | Protocol.Problems.ConflictProblem> =>
    Effect.gen(function* () {
      const entry: Call = {
        operation,
        notebookId,
        body,
        reached: null,
        outcome: null,
        answer: null,
      };

      calls.push(entry);

      const fault = take(entry);

      fault?.before?.(entry);

      if (fault?.kind === "refuse") {
        entry.outcome = "failed";

        return yield* new Protocol.Problems.ConflictProblem({
          detail: `The test refused ${operation}`,
        });
      }

      if (fault?.kind === "hold") {
        yield* Effect.promise(() => fault.until ?? Promise.resolve());
      }

      entry.reached = time.tick();

      const exit = yield* Effect.exit(work);

      entry.outcome = Exit.isSuccess(exit) ? "succeeded" : "failed";
      entry.answer = Exit.isSuccess(exit) ? exit.value : null;

      if (fault?.kind === "answer") {
        yield* Effect.promise(() => fault.until ?? Promise.resolve());
      }

      return yield* exit;
    });

  const wrap = (host: Host.Interface): Host.Interface => ({
    ...host,
    notebook: (id) =>
      Effect.map(host.notebook(id), (handle) => ({
        ...handle,
        readValue: (name, revision, accept) =>
          handle.readValue(
            name,
            {
              ...revision,
              execution_id: Protocol.Schemas.ExecutionId.make(
                ownId(revision.execution_id),
              ),
            },
            accept,
          ),
      })),
    create: (request) => call("create", null, request.body, host.create(request)),
    delete: (request) =>
      call("delete", request.notebookId, request.body, host.delete(request)),
    edit: (request) =>
      call("edit", request.notebookId, request.body, host.edit(request)),
    start: (request) =>
      call("start", request.notebookId, request.body, host.start(request)).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            started = request.notebookId;
          }),
        ),
      ),
    stop: (request) =>
      call("stop", request.notebookId, request.body, host.stop(request)),
    run: (request) => call("run", request.notebookId, request.body, host.run(request)),
    cancel: (request) =>
      call("cancel", request.notebookId, request.body, host.cancel(request)),
    interrupt: (request) =>
      call("interrupt", request.notebookId, request.body, host.interrupt(request)),
    follow: (notebookId, deliver) =>
      host.follow(notebookId, (appended) => {
        for (const entry of rewriting?.(appended) ?? [appended]) {
          if (holding?.test(entry, notebookId) === true) {
            holding.pending.push(() => deliver(entry));
          } else {
            deliver(entry);
          }
        }
      }),
  });

  const load = base.load;
  const engine: Engine.Engine = {
    ...base,
    load:
      load &&
      (async () => {
        const implementation = await load();

        return {
          ...implementation,
          host: (options) =>
            Layer.effect(
              Host.Service,
              Effect.map(Host.build(implementation.host(options)), (host) => {
                raw = host;

                return wrap(host);
              }),
            ),
        };
      }),
  };

  return {
    engine,
    calls,
    inject: (fault) => {
      faults.push(fault);
    },
    hold: (test = () => true) => {
      const pending: Array<() => void> = [];

      holding = { test, pending };

      return () => {
        holding = null;

        for (const deliver of pending) {
          deliver();
        }
      };
    },
    rewrite: (next, own = same) => {
      rewriting = next;
      ownId = own;
    },
    host: () => {
      if (raw === undefined) {
        throw new Error(`The ${base.kind} engine has not launched`);
      }

      return raw;
    },
    execution: () => started,
  };
}
