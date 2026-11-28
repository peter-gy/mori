/**
 * One child notebook a coordinator owns on an engine host in its own process.
 *
 * {@link open} creates the notebook, follows it through the host's log, and deletes it
 * when the scope closes. Every request is a direct call on the host's service, made
 * once, so it answers with its result or with the problem the host refused it with.
 * The host hands over each record of the child as it appends it, the child keeps them
 * in log order, and {@link Child.drain} applies them under the owner's lock, so the
 * owner sees every change in order and can apply what a call caused before it acts on
 * the call's answer. A child begins empty and without a runtime, so following it from
 * its creation misses nothing the owner acts on.
 *
 * @module
 */
import type { Capture } from "@mori/core/Value";
import type * as Document from "@mori/core/Document";
import type * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import type * as StreamLog from "@mori/core/StreamLog";
import { Deferred, Effect, Exit, Queue, Schema } from "effect";
import type * as Engines from "./Engines.ts";

/** A request the child's host refused, or a child the owner can no longer use. */
export class ChildError extends Schema.TaggedError<ChildError>()("ChildError", {
  message: Schema.String,
}) {}

/** A decoded record of the child's log, as the owner observes it. */
export type Record =
  | { readonly _tag: "Runtime"; readonly runtime: Protocol.Runtime }
  | { readonly _tag: "Run"; readonly run: Protocol.Run }
  | { readonly _tag: "Execution"; readonly execution: Protocol.Execution }
  | { readonly _tag: "ExecutionRemoved"; readonly id: string }
  | { readonly _tag: "Output"; readonly output: Protocol.Output }
  | { readonly _tag: "Console"; readonly console: Protocol.Console }
  | { readonly _tag: "Variable"; readonly variable: Protocol.Variable }
  | { readonly _tag: "VariableRemoved"; readonly id: string }
  /** A record that does not decode, which breaks the protocol. */
  | { readonly _tag: "Invalid"; readonly message: string }
  /** The child held more records for its owner than its budget, and dropped them. */
  | { readonly _tag: "Overflowed"; readonly message: string };

/** A child notebook and the calls the owner makes on it. */
export interface Child {
  readonly readValue?: (
    name: string,
    revision: Protocol.Revision,
  ) => Effect.Effect<Capture | null, ChildError>;
  readonly id: string;
  /** The child's document as its host holds it now. */
  readonly document: Effect.Effect<Document.State>;
  /** Applies changes to the child's document as one edit. */
  readonly edit: (
    changes: ReadonlyArray<Protocol.Change>,
  ) => Effect.Effect<Protocol.EditResponse, ChildError>;
  /** The child's runtime when one has not ended. */
  readonly live: Effect.Effect<Protocol.Runtime | null>;
  /**
   * Starts the child's runtime unless one is live, and answers it once it is ready.
   * Fails when the runtime ends instead.
   */
  readonly start: Effect.Effect<Protocol.Runtime, ChildError>;
  /** Stops the child's runtime and answers once it has ended, at once when none is live. */
  readonly stop: Effect.Effect<void, ChildError>;
  /**
   * Admits a run of `cells` and answers the child run. A failure is the problem the
   * host refused the run with, so nothing was admitted.
   */
  readonly run: (
    cells: ReadonlyArray<{ readonly id: string; readonly etag: string }>,
  ) => Effect.Effect<Protocol.Run, ChildError>;
  /**
   * Cancels a child run, done once the cancellation took effect: a queued run never
   * starts, and every start the child made before then is among its records. A run that
   * already ended or is gone is left alone.
   */
  readonly cancel: (runId: string) => Effect.Effect<void>;
  /** The child's analysis of the document `etag`, once its host has published it. */
  readonly analysis: (etag: string) => Effect.Effect<Protocol.Analysis, ChildError>;
  /** Hands the owner every record the child delivered and it has not seen, in log order. */
  readonly drain: Effect.Effect<void>;
  /** Whether the child outgrew its record budget, after which it delivers nothing. */
  readonly lost: () => boolean;
}

/** How to open a child notebook. */
export interface Options {
  readonly connection: Engines.Connection;
  /** The child's name on its host, unique within the composite host process. */
  readonly name: string;
  /** Receives each record in log order, under `locked`. */
  readonly observe: (record: Record) => Effect.Effect<void>;
  /** Runs an effect under the owner's lock, which records are observed under. */
  readonly locked: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

const decoders = {
  runtime: Schema.decodeUnknownSync(
    Schema.Struct({ runtime: Protocol.Schemas.Runtime }),
  ),
  run: Schema.decodeUnknownSync(Schema.Struct({ run: Protocol.Schemas.Run })),
  execution: Schema.decodeUnknownSync(
    Schema.Struct({ execution: Protocol.Schemas.Execution }),
  ),
  output: Schema.decodeUnknownSync(Schema.Struct({ output: Protocol.Schemas.Output })),
  console: Schema.decodeUnknownSync(
    Schema.Struct({ console: Protocol.Schemas.Console }),
  ),
  variable: Schema.decodeUnknownSync(
    Schema.Struct({ variable: Protocol.Schemas.Variable }),
  ),
  analysis: Schema.decodeUnknownSync(
    Schema.Struct({ analysis: Protocol.Schemas.Analysis }),
  ),
  removed: Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String })),
};

type Decoded =
  | Record
  | { readonly _tag: "Analysis"; readonly analysis: Protocol.Analysis };

/** The record an entry carries, or undefined for a kind the owner ignores. */
function decode(entry: StreamLog.Entry): Decoded | undefined {
  const data: unknown = entry.data;

  switch (entry.event) {
    case "runtime":
      return { _tag: "Runtime", runtime: decoders.runtime(data).runtime };
    case "run":
      return { _tag: "Run", run: decoders.run(data).run };
    case "execution":
      return { _tag: "Execution", execution: decoders.execution(data).execution };
    case "execution.removed":
      return { _tag: "ExecutionRemoved", id: decoders.removed(data).id };
    case "output":
      return { _tag: "Output", output: decoders.output(data).output };
    case "console":
      return { _tag: "Console", console: decoders.console(data).console };
    case "variable":
      return { _tag: "Variable", variable: decoders.variable(data).variable };
    case "variable.removed":
      return { _tag: "VariableRemoved", id: decoders.removed(data).id };
    case "analysis":
      return { _tag: "Analysis", analysis: decoders.analysis(data).analysis };
    default:
      return undefined;
  }
}

/** The record an entry carries, with a record that does not decode as invalid. */
function decodeSafely(entry: StreamLog.Entry): Decoded | undefined {
  try {
    return decode(entry);
  } catch (error) {
    return {
      _tag: "Invalid",
      message: `The ${entry.event} record is invalid: ${String(error)}`,
    };
  }
}

/**
 * Stops a child's runtime, then removes the child with what its store holds.
 *
 * The removal closes the notebook's scope, which ends a runtime that did not stop, so
 * the child and its file are gone however the stop went.
 */
const remove = (host: Host.Interface, notebookId: string) =>
  host
    .stop({ key: null, notebookId, body: {} })
    .pipe(
      Effect.ignore,
      Effect.andThen(host.removeNotebook(notebookId, { store: true })),
      Effect.ignore,
    );

/** The child error for a problem the host answered with. */
const refused = (problem: {
  readonly _tag: string;
  readonly detail?: string | undefined;
}) => new ChildError({ message: problem.detail ?? problem._tag });

/**
 * How much of a child's log the child holds for its owner. Each entry counts the bytes
 * of its UTF-8 JSON and {@link overhead} bytes more, from when the host appends it
 * until the owner has applied it, so many small entries are bounded as well as a few
 * large ones, and one entry larger than the budget is never held.
 */
const budget = 16 * 1024 ** 2;
const overhead = 256;

/** How long the child waits for its host to analyze a document it was given. */
const analysisTime = "30 seconds";

/** Creates a child notebook, follows its log, and deletes it when the scope closes. */
export const open = Effect.fnUntraced(function* (options: Options) {
  const host = options.connection.host;
  // Creating the notebook and registering its removal are one acquisition, which
  // interruption cannot split, so every notebook the host created leaves with the scope.
  const record = yield* Effect.acquireRelease(
    host
      .create({ key: null, body: options.connection.create(options.name) })
      .pipe(Effect.mapError(refused)),
    (created) => remove(host, created.id),
  );
  const notebookId = record.id;
  const handle = yield* host.notebook(notebookId).pipe(Effect.mapError(refused));

  /** Entries the host appended that the owner has not applied, oldest first, with their size. */
  const delivered: Array<{ readonly entry: StreamLog.Entry; readonly size: number }> =
    [];
  /** What the delivered entries count against the budget, the one being applied included. */
  let held = 0;
  /** Set once the entries outgrew the budget, after which the child holds none. */
  let overflowed = false;
  let reported = false;
  const arrived = yield* Queue.sliding<void>(1);
  let analysis: Protocol.Analysis | null = null;
  const waiters = new Set<{
    readonly etag: string;
    readonly done: Deferred.Deferred<Protocol.Analysis, ChildError>;
  }>();

  // The follower runs inside the host's append, so it never waits: past the budget it
  // stops holding entries and only wakes the drain, which reports the loss.
  yield* host
    .follow(notebookId, (entry) => {
      if (overflowed) {
        return;
      }

      const size = Buffer.byteLength(JSON.stringify(entry.data), "utf8") + overhead;

      if (held + size > budget) {
        overflowed = true;
        delivered.length = 0;
        held = 0;
      } else {
        delivered.push({ entry, size });
        held += size;
      }

      Queue.offerUnsafe(arrived, undefined);
    })
    .pipe(Effect.mapError(refused));

  // An entry stays charged while the owner applies it, and an overflow meanwhile drops
  // it with the rest.
  const drain = Effect.gen(function* () {
    for (
      let item = delivered.at(0);
      item !== undefined && !overflowed;
      item = delivered.at(0)
    ) {
      const decoded = decodeSafely(item.entry);

      if (decoded?._tag === "Analysis") {
        const published = decoded.analysis;

        analysis = published;

        for (const waiter of waiters) {
          if (waiter.etag === published.document_etag) {
            Deferred.doneUnsafe(waiter.done, Exit.succeed(published));
            waiters.delete(waiter);
          }
        }
      } else if (decoded !== undefined) {
        yield* options.observe(decoded);
      }

      if (!overflowed) {
        delivered.shift();
        held -= item.size;
      }
    }

    if (overflowed && !reported) {
      reported = true;

      const lost = new ChildError({
        message: `${options.name} held more than ${budget} bytes of records its owner had not seen`,
      });

      for (const waiter of waiters) {
        Deferred.doneUnsafe(waiter.done, Exit.fail(lost));
        waiters.delete(waiter);
      }

      yield* options.observe({ _tag: "Overflowed", message: lost.message });
    }
  });

  yield* Queue.take(arrived).pipe(
    Effect.andThen(options.locked(drain)),
    Effect.forever,
    Effect.forkScoped,
  );

  const live = Effect.map(handle.runtime, (runtime) =>
    runtime !== null && runtime.state.status !== "ended" ? runtime : null,
  );

  const child: Child = {
    id: notebookId,
    document: handle.document,
    readValue: (name, revision) =>
      handle.readValue(name, revision).pipe(Effect.mapError(refused)),
    edit: (changes) =>
      host
        .edit({ key: null, notebookId, body: { changes } })
        .pipe(Effect.mapError(refused)),
    live,
    start: Effect.gen(function* () {
      const { runtime } = yield* host
        .start({ key: null, notebookId, body: {} })
        .pipe(Effect.mapError(refused));

      yield* handle.awaitRuntime(runtime.id);

      const settled = yield* handle.runtime;

      if (settled?.id !== runtime.id || settled.state.status !== "ready") {
        return yield* new ChildError({
          message:
            settled?.state.status === "ended" && settled.state.outcome.kind === "failed"
              ? (settled.state.outcome.message ?? `${options.name} could not start`)
              : `${options.name} could not start`,
        });
      }

      return settled;
    }),
    stop: Effect.gen(function* () {
      const stopped = yield* host.stop({ key: null, notebookId, body: {} }).pipe(
        Effect.catchTag("NoRuntimeProblem", () => Effect.succeed(null)),
        Effect.mapError(refused),
      );

      if (stopped !== null) {
        yield* handle.awaitEnded(stopped.id);
      }
    }),
    run: (cells) =>
      host
        .run({ key: null, notebookId, body: { cells: cells.map(cellRef) } })
        .pipe(Effect.mapError(refused)),
    cancel: (runId) =>
      host.cancel({ key: null, notebookId, body: { runId } }).pipe(Effect.ignore),
    analysis: (etag) =>
      Effect.suspend(() => {
        if (analysis?.document_etag === etag) {
          return Effect.succeed(analysis);
        }

        if (overflowed) {
          return Effect.fail(
            new ChildError({ message: `${options.name} lost records of its analysis` }),
          );
        }

        const waiter = {
          etag,
          done: Deferred.makeUnsafe<Protocol.Analysis, ChildError>(),
        };

        waiters.add(waiter);

        return Deferred.await(waiter.done).pipe(
          Effect.timeoutOrElse({
            duration: analysisTime,
            orElse: () =>
              Effect.fail(
                new ChildError({
                  message: `${options.name} did not analyze its cells in ${analysisTime}`,
                }),
              ),
          }),
          Effect.ensuring(Effect.sync(() => waiters.delete(waiter))),
        );
      }),
    drain,
    lost: () => overflowed,
  };

  return child;
});

/** A cell a run names, with the etag its host checks. */
const cellRef = (cell: { readonly id: string; readonly etag: string }) => ({
  id: Protocol.Schemas.CellId.make(cell.id),
  etag: cell.etag,
});
