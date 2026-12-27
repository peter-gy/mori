/**
 * One child notebook a coordinator owns on an engine host.
 *
 * {@link open} creates the notebook, follows its records, and deletes it when the scope
 * closes. An engine host in the composite's process is called directly, so every
 * request answers with its result or with the problem the host refused it with, and
 * the host hands over each record as it appends it. A remote engine, such as the
 * private marimo, opens its children itself through {@link Inbox}, and answers an
 * ambiguity by losing the child.
 *
 * The child keeps the records its owner has not applied in log order, and
 * {@link Child.drain} applies them under the owner's lock, so the owner sees every
 * change in order and can apply what a call caused before it acts on the call's
 * answer. A child begins empty and without a runtime, so following it from its
 * creation misses nothing the owner acts on.
 *
 * @module
 */
import type { ReadResult } from "@mori/core/Value";
import type * as Backend from "@mori/core/Backend";
import type * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import type * as Bindings from "@mori/protocol/Bindings";
import type * as Relations from "@mori/protocol/Relations";
import type * as Results from "@mori/protocol/Results";
import type * as Sql from "@mori/protocol/Sql";
import { Features } from "@mori/sql/host";
import type { Scope } from "effect";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Queue,
  Result,
  Schema,
} from "effect";
import * as Trace from "@mori/core/Trace";
import type * as Engines from "./internal/engines.ts";

/** A request the child's host refused, or a child the owner can no longer use. */
export class ChildError extends Schema.TaggedError<ChildError>()(
  "@mori/compose/ChildError",
  {
    message: Schema.String,
  },
) {}

/** A decoded record of the child's log, as the owner observes it. */
export type Record =
  | { readonly _tag: "Runtime"; readonly runtime: Protocol.Runtime }
  | { readonly _tag: "Run"; readonly run: Protocol.Run }
  | { readonly _tag: "Execution"; readonly execution: Protocol.Execution }
  | { readonly _tag: "ExecutionRemoved"; readonly id: Protocol.ExecutionId }
  | { readonly _tag: "Output"; readonly output: Protocol.Output }
  | { readonly _tag: "Console"; readonly console: Protocol.Console }
  | { readonly _tag: "Input"; readonly input: Protocol.Input }
  | { readonly _tag: "Variable"; readonly variable: Protocol.Variable }
  | { readonly _tag: "VariableRemoved"; readonly id: Protocol.ItemId }
  /** A live value left the child's runtime, or the runtime that declared it ended. */
  | { readonly _tag: "BindingRemoved"; readonly id: string }
  /** The child applied every record it held, so nothing more follows for now. */
  | { readonly _tag: "Idle" }
  /** A record that does not decode, which breaks the protocol. */
  | { readonly _tag: "Invalid"; readonly message: string }
  /**
   * The owner's account of the child is gone, as when the child held more records than
   * its budget or its engine's process was retired. The child delivers nothing more.
   */
  | { readonly _tag: "Lost"; readonly message: string };

/** A cell of a child's document, as the owner wrote it. */
export interface Cell {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly config: Protocol.CellConfig;
  readonly etag: string;
}

/** A child's document, which its owner alone writes. */
export interface Contents {
  /** Cells in document order, by id. */
  readonly cells: ReadonlyMap<string, Cell>;
  readonly etag: string;
  readonly orderEtag: string;
}

/** The problems a child answers a refused input reply with. */
type Refusal = Protocol.Problems.ConflictProblem | Protocol.Problems.NotFoundProblem;

/** A child notebook and the calls the owner makes on it. */
export interface Child {
  readonly queryRelation?: (
    executionId: Protocol.ExecutionId,
    revision: string,
    query: Relations.Query,
  ) => Effect.Effect<Relations.Result | null, ChildError>;
  /** Writes a retained table as Parquet, or answers false when it is gone. */
  /** Reads the full text behind one of the child's capped outputs, or null once it is gone. */
  readonly readOutput?: (
    outputId: string,
    revision: string,
  ) => Effect.Effect<string | null>;
  readonly exportRelation?: (
    executionId: Protocol.ExecutionId,
    revision: string,
    selection: Relations.ExportSelection,
    destination: string,
  ) => Effect.Effect<boolean, ChildError>;
  /** Compiles a selection of a retained table into SQL, or answers null when it is gone. */
  readonly sqlSelectionQuery?: (
    executionId: Protocol.ExecutionId,
    revision: string,
    selection: Relations.ExportSelection,
  ) => Effect.Effect<Sql.SelectionQuery | null, ChildError>;
  /**
   * Reads the value `name` holds at `revision`, or answers null once the child holds it no
   * more. A value that cannot leave its engine is answered with the reason.
   */
  readonly readValue: (
    name: string,
    revision: Protocol.Revision,
    accept?: string,
  ) => Effect.Effect<ReadResult | null, ChildError>;
  /** The bindings the child's runtime holds, at their current values. */
  readonly bindings?: Effect.Effect<ReadonlyArray<Bindings.Binding>>;
  /**
   * Commits a value to a binding of the child's runtime. A refusal is the problem the
   * child answered with, and a `ChildError` leaves the outcome unknown.
   */
  readonly commitBinding?: (
    id: string,
    commit: Bindings.Commit,
  ) => Effect.Effect<
    Bindings.Binding,
    | ChildError
    | Protocol.Problems.InvalidRequestProblem
    | Bindings.StaleBindingProblem
    | Protocol.Problems.NotFoundProblem
  >;
  readonly id: string;
  /** How the coordinator writes the import cells this child runs. */
  readonly forms: Pick<Engines.Forms, "load">;
  /** The child's document as its owner last wrote it. */
  readonly document: Effect.Effect<Contents>;
  /** Applies changes to the child's document as one edit. */
  readonly edit: (
    changes: ReadonlyArray<Protocol.Change>,
  ) => Effect.Effect<Protocol.EditResponse, ChildError>;
  /**
   * Tries a cell before the child's document has it. Undefined for a child whose engine
   * cannot take a run back.
   */
  readonly rehearse?: (
    cell: Protocol.CellInput,
    admit: Effect.Effect<void>,
  ) => Effect.Effect<Backend.Rehearsed, ChildError>;
  /**
   * Finds the value of a live number that gives a result of a child's cell. Undefined for
   * a child whose engine cannot.
   */
  readonly solve?: (
    question: Results.Solve,
  ) => Effect.Effect<Results.Solved, ChildError>;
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
  /**
   * Delivers the answer to a pending input of the child's runtime. A refusal is the
   * problem the child answered with, and a `ChildError` leaves the delivery unknown.
   */
  readonly reply: (
    inputId: string,
    value: string,
  ) => Effect.Effect<void, ChildError | Refusal>;
  /** The child's analysis of the document `etag`, once its host has published it. */
  readonly analysis: (etag: string) => Effect.Effect<Protocol.Analysis, ChildError>;
  /** Hands the owner every record the child delivered and it has not seen, in log order. */
  readonly drain: Effect.Effect<void>;
  /** Whether the owner's account of the child is gone, after which it delivers nothing. */
  readonly lost: () => boolean;
}

/** How the owner receives a child's records. */
export interface Options {
  /** The child's name on its host, unique within the composite host process. */
  readonly name: string;
  /** Receives each record in log order, under `locked`. */
  readonly observe: (record: Record) => Effect.Effect<void>;
  /** Runs an effect under the owner's lock, which records are observed under. */
  readonly locked: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

const decoders = {
  runtime: Schema.decodeUnknownResult(
    Schema.Struct({ runtime: Protocol.Schemas.Runtime }),
  ),
  run: Schema.decodeUnknownResult(Schema.Struct({ run: Protocol.Schemas.Run })),
  execution: Schema.decodeUnknownResult(
    Schema.Struct({ execution: Protocol.Schemas.Execution }),
  ),
  output: Schema.decodeUnknownResult(
    Schema.Struct({ output: Protocol.Schemas.Output }),
  ),
  itemRemoved: Schema.decodeUnknownResult(
    Schema.Struct({ id: Protocol.Schemas.ItemId }),
  ),
  console: Schema.decodeUnknownResult(
    Schema.Struct({ console: Protocol.Schemas.Console }),
  ),
  input: Schema.decodeUnknownResult(Schema.Struct({ input: Protocol.Schemas.Input })),
  variable: Schema.decodeUnknownResult(
    Schema.Struct({ variable: Protocol.Schemas.Variable }),
  ),
  analysis: Schema.decodeUnknownResult(
    Schema.Struct({ analysis: Protocol.Schemas.Analysis }),
  ),
  bindingRemoved: Schema.decodeUnknownResult(Schema.Struct({ id: Schema.String })),
  executionRemoved: Schema.decodeUnknownResult(
    Schema.Struct({ id: Protocol.Schemas.ExecutionId }),
  ),
};

/** One entry of a child's log, as its host appends or sends it. */
export interface Entry {
  readonly event: string;
  readonly data: unknown;
}

type Decoded =
  | Record
  | { readonly _tag: "Analysis"; readonly analysis: Protocol.Analysis };

const unwrap = <A>(
  event: string,
  decoded: Result.Result<A, Schema.SchemaError>,
  build: (value: A) => Decoded,
): Decoded =>
  Result.isSuccess(decoded)
    ? build(decoded.success)
    : {
        _tag: "Invalid",
        message: `The ${event} record is invalid: ${decoded.failure.message}`,
      };

/** The record an entry carries, with a record that does not decode as invalid. */
export function decodeSafely(entry: Entry): Decoded | undefined {
  const { event, data } = entry;

  switch (event) {
    case "runtime":
      return unwrap(event, decoders.runtime(data), ({ runtime }) => ({
        _tag: "Runtime",
        runtime,
      }));
    case "run":
      return unwrap(event, decoders.run(data), ({ run }) => ({ _tag: "Run", run }));
    case "execution":
      return unwrap(event, decoders.execution(data), ({ execution }) => ({
        _tag: "Execution",
        execution,
      }));
    case "execution.removed":
      return unwrap(event, decoders.executionRemoved(data), ({ id }) => ({
        _tag: "ExecutionRemoved",
        id,
      }));
    case "output":
      return unwrap(event, decoders.output(data), ({ output }) => ({
        _tag: "Output",
        output,
      }));
    case "console":
      return unwrap(event, decoders.console(data), ({ console }) => ({
        _tag: "Console",
        console,
      }));
    case "input":
      return unwrap(event, decoders.input(data), ({ input }) => ({
        _tag: "Input",
        input,
      }));
    case "variable":
      return unwrap(event, decoders.variable(data), ({ variable }) => ({
        _tag: "Variable",
        variable,
      }));
    case "variable.removed":
      return unwrap(event, decoders.itemRemoved(data), ({ id }) => ({
        _tag: "VariableRemoved",
        id,
      }));
    case "mori.binding.removed":
      return unwrap(event, decoders.bindingRemoved(data), ({ id }) => ({
        _tag: "BindingRemoved",
        id,
      }));
    case "analysis":
      return unwrap(event, decoders.analysis(data), ({ analysis }) => ({
        _tag: "Analysis",
        analysis,
      }));
    default:
      return undefined;
  }
}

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

/** The records a child holds for its owner, and the analyses its owner waits for. */
interface Inbox {
  /** Holds an entry the host delivered, in order. It never waits. */
  readonly deliver: (entry: Entry) => void;
  /** Drops what the child holds and tells the owner its account of the child is gone. */
  readonly lose: (message: string) => void;
  readonly drain: Effect.Effect<void>;
  readonly analysis: (etag: string) => Effect.Effect<Protocol.Analysis, ChildError>;
  readonly lost: () => boolean;
}

/**
 * Holds a child's records for its owner within the budget, and applies them under the
 * owner's lock from a fiber in the current scope.
 */
export const inbox = Effect.fnUntraced(function* (options: Options) {
  /** Entries the host appended that the owner has not applied, oldest first, with their size. */
  const delivered: Array<{ readonly entry: Entry; readonly size: number }> = [];
  /** What the delivered entries count against the budget, the one being applied included. */
  let held = 0;
  /** Why the child holds nothing more, once its owner's account of it is gone. */
  let gone: string | null = null;
  let reported = false;
  const arrived = yield* Queue.sliding<void>(1);
  let analysis: Protocol.Analysis | null = null;
  const waiters = new Set<{
    readonly etag: string;
    readonly done: Deferred.Deferred<Protocol.Analysis, ChildError>;
  }>();

  const lose = (message: string) => {
    if (gone !== null) {
      return;
    }

    gone = message;
    delivered.length = 0;
    held = 0;
    Queue.offerUnsafe(arrived, undefined);
  };

  // Past the budget the child stops holding entries and only wakes the drain, which
  // reports the loss.
  const deliver = (entry: Entry) => {
    if (gone !== null) {
      return;
    }

    const size = Buffer.byteLength(JSON.stringify(entry.data), "utf8") + overhead;

    if (held + size > budget) {
      return lose(
        `${options.name} held more than ${budget} bytes of records its owner had not seen`,
      );
    }

    delivered.push({ entry, size });
    held += size;
    Queue.offerUnsafe(arrived, undefined);
  };

  // An entry stays charged while the owner applies it, and a loss meanwhile drops it
  // with the rest.
  const drain = Effect.gen(function* () {
    let applied = false;

    for (
      let item = delivered.at(0);
      item !== undefined && gone === null;
      item = delivered.at(0)
    ) {
      applied = true;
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

      if (gone === null) {
        delivered.shift();
        held -= item.size;
      }
    }

    if (applied && gone === null) {
      yield* options.observe({ _tag: "Idle" });
    }

    if (gone !== null && !reported) {
      reported = true;

      const lost = new ChildError({ message: gone });

      for (const waiter of waiters) {
        Deferred.doneUnsafe(waiter.done, Exit.fail(lost));
        waiters.delete(waiter);
      }

      yield* options.observe({ _tag: "Lost", message: gone });
    }
  });

  yield* Queue.take(arrived).pipe(
    Effect.andThen(options.locked(drain)),
    Effect.forever,
    Effect.forkScoped,
  );

  const self: Inbox = {
    deliver,
    lose,
    drain,
    analysis: (etag) =>
      Effect.suspend(() => {
        if (analysis?.document_etag === etag) {
          return Effect.succeed(analysis);
        }

        if (gone !== null) {
          return Effect.fail(new ChildError({ message: gone }));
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
    lost: () => gone !== null,
  };

  return self;
});

/**
 * How long a child in the composite's process may take to stop, to cancel a run, or to
 * leave, before the composite goes on without it.
 */
const patience = Duration.seconds(30);

/** What a fiber another scope owns ended with, or `closed` when that scope ended it. */
const outcome = <A, E>(
  fiber: Fiber.Fiber<A, E>,
  closed: Effect.Effect<never, ChildError>,
): Effect.Effect<A, E | ChildError> =>
  Effect.flatMap(Fiber.await(fiber), (exit): Effect.Effect<A, E | ChildError> =>
    Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? closed : exit,
  );

/**
 * Runs `effect` to its end in a fiber of `owner`. A caller that stops waiting leaves it
 * running, so a request it began is never given up halfway. Answers `closed` when the
 * owner closed first.
 */
export const within = <A, E>(
  owner: Scope.Scope,
  effect: Effect.Effect<A, E>,
  closed: Effect.Effect<never, ChildError>,
): Effect.Effect<A, E | ChildError> =>
  Effect.flatMap(Effect.forkIn(effect, owner), (fiber) => outcome(fiber, closed));

/**
 * Acquires a value for the current scope {@link within} `owner`. The scope can close while
 * the acquisition is under way: what it brings is released once it arrives, and nobody
 * waits for that. Nobody waits for a release past {@link patience} either.
 */
export const lend = <A, E>(
  owner: Scope.Scope,
  acquire: Effect.Effect<A, E>,
  release: (value: A) => Effect.Effect<void>,
  closed: Effect.Effect<never, ChildError>,
): Effect.Effect<A, E | ChildError, Scope.Scope> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const acquiring = yield* Effect.forkIn(acquire, owner);

      yield* Effect.addFinalizer(() =>
        Effect.forkIn(
          Effect.flatMap(Fiber.await(acquiring), (exit) =>
            Exit.isSuccess(exit) ? release(exit.value) : Effect.void,
          ),
          owner,
        ).pipe(
          Effect.flatMap((releasing) =>
            acquiring.pollUnsafe() === undefined
              ? Effect.void
              : Effect.asVoid(Effect.timeoutOption(Fiber.await(releasing), patience)),
          ),
        ),
      );

      return yield* restore(outcome(acquiring, closed));
    }),
  );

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

/** Creates a child notebook on an engine host in the composite's process. */
const embedded = Effect.fnUntraced(function* (
  { host, scope, forms, create }: Engines.Embedded,
  options: Options,
) {
  const closed = Effect.fail(
    new ChildError({ message: `The engine of ${options.name} was released` }),
  );
  // Every notebook the host created leaves with the scope, also one it was still creating
  // when the scope closed.
  const record = yield* lend(
    scope,
    host
      .create({ key: null, body: create(options.name) })
      .pipe(Effect.mapError(refused)),
    (created) => remove(host, created.id),
    closed,
  );
  const notebookId = record.id;
  const handle = yield* host.notebook(notebookId).pipe(Effect.mapError(refused));
  const records = yield* inbox(options);

  // The follower runs inside the host's append, so it never waits.
  yield* host.follow(notebookId, records.deliver).pipe(Effect.mapError(refused));

  const live = Effect.map(handle.runtime, (runtime) =>
    runtime !== null && runtime.state.status !== "ended" ? runtime : null,
  );

  const operations = host.record(notebookId)?.operations ?? [];

  /** Calls the host in a fiber of the engine's, and gives up on an answer that is late. */
  const patiently = <A, E, A2, E2>(
    call: Effect.Effect<A, E>,
    late: () => Effect.Effect<A2, E2>,
  ) =>
    within(scope, call, closed).pipe(
      Effect.timeoutOrElse({ duration: patience, orElse: late }),
    );

  const child: Child = {
    id: notebookId,
    forms,
    document: handle.document,
    ...(operations.includes("mori.relation.query") && {
      queryRelation: (executionId, revision, query) =>
        host.queryRelation(notebookId, executionId, revision, query).pipe(
          Effect.catchTags({
            NotFoundProblem: () => Effect.succeed(null),
            StaleRelationProblem: () => Effect.succeed(null),
          }),
          Effect.mapError(refused),
        ),
    }),
    ...(operations.includes("mori.output.read") && {
      readOutput: (outputId, revision) =>
        handle
          .readOutput(outputId, revision)
          .pipe(Effect.catchTag("NotFoundProblem", () => Effect.succeed(null))),
    }),
    ...(operations.includes("mori.relation.export") && {
      exportRelation: (executionId, revision, selection, destination) =>
        handle.exportRelation(executionId, revision, selection, destination).pipe(
          Effect.as(true),
          Effect.catchTags({
            NotFoundProblem: () => Effect.succeed(false),
            StaleRelationProblem: () => Effect.succeed(false),
          }),
          Effect.mapError(refused),
        ),
    }),
    ...(operations.includes("mori.sql.selection") && {
      sqlSelectionQuery: (executionId, revision, selection) =>
        Features.selectionQuery(handle, executionId, revision, selection).pipe(
          Effect.catchTags({
            NotFoundProblem: () => Effect.succeed(null),
            StaleRelationProblem: () => Effect.succeed(null),
          }),
          Effect.mapError(refused),
        ),
    }),
    ...(operations.includes("mori.binding.commit") && {
      bindings: handle.bindings,
      commitBinding: (id, commit) =>
        host
          .commitBinding({ key: null, notebookId, body: { id, ...commit } })
          .pipe(
            Effect.catch(
              (
                error,
              ): Effect.Effect<
                never,
                | ChildError
                | Protocol.Problems.InvalidRequestProblem
                | Bindings.StaleBindingProblem
                | Protocol.Problems.NotFoundProblem
              > =>
                error._tag === "InvalidRequestProblem" ||
                error._tag === "StaleBindingProblem" ||
                error._tag === "NotFoundProblem"
                  ? Effect.fail(error)
                  : Effect.fail(refused(error)),
            ),
          ),
    }),
    readValue: (name, revision, accept) =>
      handle.readValue(name, revision, accept).pipe(
        Effect.catchTags({
          StaleRevisionProblem: () => Effect.succeed(null),
          NoRuntimeProblem: () => Effect.succeed(null),
          NotAcceptableProblem: (error) => {
            const encoding = error.encodings[0];
            return Effect.succeed(
              encoding === undefined
                ? { refused: error.detail ?? "The engine cannot hand it over" }
                : { encoding, mode: "sample" as const },
            );
          },
        }),
        Effect.mapError(refused),
      ),
    ...(operations.includes("mori.cell.try") && {
      rehearse: (cell, admit) =>
        handle.rehearse(cell, admit).pipe(Effect.mapError(refused)),
    }),
    ...(operations.includes("mori.result.solve") && {
      solve: (question) => handle.solve(question).pipe(Effect.mapError(refused)),
    }),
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
    stop: patiently(
      Effect.gen(function* () {
        const stopped = yield* host.stop({ key: null, notebookId, body: {} }).pipe(
          Effect.catchTag("NoRuntimeProblem", () => Effect.succeed(null)),
          Effect.mapError(refused),
        );

        if (stopped !== null) {
          yield* handle.awaitEnded(stopped.id);
        }
      }),
      () =>
        Effect.fail(
          new ChildError({
            message: `${options.name} did not stop in ${Duration.format(patience)}`,
          }),
        ),
    ),
    run: (cells) =>
      host
        .run({ key: null, notebookId, body: { cells: cells.map(cellRef) } })
        .pipe(Effect.mapError(refused)),
    // A host refuses only to cancel a run that ended or is gone. Nobody can say what a run
    // does whose cancellation it does not answer, so the owner loses the child.
    cancel: (runId) =>
      patiently(host.cancel({ key: null, notebookId, body: { runId } }), () =>
        Effect.sync(() =>
          records.lose(
            `${options.name} did not cancel a run in ${Duration.format(patience)}`,
          ),
        ),
      ).pipe(Effect.ignore),
    reply: (inputId, value) =>
      host.reply({ key: null, notebookId, body: { inputId, value } }).pipe(
        Effect.asVoid,
        Effect.catch((error): Effect.Effect<never, ChildError | Refusal> =>
          error._tag === "ConflictProblem" || error._tag === "NotFoundProblem"
            ? Effect.fail(error)
            : Effect.fail(refused(error)),
        ),
      ),
    analysis: records.analysis,
    drain: records.drain,
    lost: records.lost,
  };

  return child;
});

/** Creates a child notebook on an engine, follows its records, and deletes it when the scope closes. */
export const open = (connection: Engines.Connection, options: Options) =>
  "open" in connection ? connection.open(options) : embedded(connection, options);

/**
 * `child` with a span on every call its owner makes, which names the call, its `engine`,
 * and the child notebook.
 */
export const traced = (child: Child, engine: string): Child => {
  const span = (name: string, ids: Trace.Ids = {}) =>
    Trace.span(`Child.${name}`, { ...ids, engine, child_id: child.id });
  const {
    queryRelation,
    readOutput,
    exportRelation,
    sqlSelectionQuery,
    commitBinding,
    rehearse,
    solve,
  } = child;

  return {
    ...child,
    ...(queryRelation && {
      queryRelation: (id, revision, query) =>
        queryRelation(id, revision, query).pipe(
          span("queryRelation", { execution_id: id }),
        ),
    }),
    ...(readOutput && {
      readOutput: (id, revision) => readOutput(id, revision).pipe(span("readOutput")),
    }),
    ...(exportRelation && {
      exportRelation: (id, revision, selection, destination) =>
        exportRelation(id, revision, selection, destination).pipe(
          span("exportRelation", { execution_id: id }),
        ),
    }),
    ...(sqlSelectionQuery && {
      sqlSelectionQuery: (id, revision, selection) =>
        sqlSelectionQuery(id, revision, selection).pipe(
          span("sqlSelectionQuery", { execution_id: id }),
        ),
    }),
    readValue: (name, revision, accept) =>
      child
        .readValue(name, revision, accept)
        .pipe(span("readValue", { execution_id: revision.execution_id })),
    ...(commitBinding && {
      commitBinding: (id, commit) =>
        commitBinding(id, commit).pipe(span("commitBinding", { binding_id: id })),
    }),
    ...(rehearse && {
      rehearse: (cell, admit) =>
        rehearse(cell, admit).pipe(span("rehearse", { cell_id: cell.id })),
    }),
    ...(solve && {
      solve: (question) =>
        solve(question).pipe(span("solve", { cell_id: question.cell_id })),
    }),
    edit: (changes) => child.edit(changes).pipe(span("edit")),
    start: child.start.pipe(span("start")),
    stop: child.stop.pipe(span("stop")),
    run: (cells) => child.run(cells).pipe(span("run")),
    cancel: (runId) => child.cancel(runId).pipe(span("cancel", { run_id: runId })),
    reply: (inputId, value) =>
      child.reply(inputId, value).pipe(span("reply", { input_id: inputId })),
    analysis: (etag) => child.analysis(etag).pipe(span("analysis")),
  };
};

/** A cell a run names, with the etag its host checks. */
const cellRef = (cell: { readonly id: string; readonly etag: string }) => ({
  id: Protocol.Schemas.CellId.make(cell.id),
  etag: cell.etag,
});
