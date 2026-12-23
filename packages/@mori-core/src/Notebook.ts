/**
 * One notebook: its document, its runtime, the runs against it, and their results.
 *
 * A notebook applies commands and backend reports under the host lock and publishes
 * what changed on the host's {@link StreamLog.Log}, so every attached client sees the
 * same sequence. Runs start one at a time in acceptance order. The document and
 * retained results stay when the runtime stops.
 *
 * Hosts create notebooks through `Host.registerNotebook`, which also places them in the
 * catalog.
 *
 * @module
 */
import type * as Syntax from "@mori/protocol/Syntax";
import type { Context } from "effect";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Queue,
  Ref,
  Result,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import * as Bindings from "@mori/protocol/Bindings";
import type * as Config from "@mori/protocol/Config";
import * as Relations from "@mori/protocol/Relations";
import * as RuntimeBindings from "./internal/bindings.ts";
import type * as Backend from "./Backend.ts";
import * as AppConfig from "./internal/config.ts";
import * as Document from "./Document.ts";
import * as Ids from "./Ids.ts";
import * as Value from "./Value.ts";
import * as Values from "@mori/protocol/Values";
import * as Engine from "./internal/engine.ts";
import { Executions } from "./internal/executions.ts";
import type { Change } from "./internal/executions.ts";
import { Problems, Schemas } from "./Protocol.ts";
import type * as Protocol from "./Protocol.ts";
import * as StreamLog from "./StreamLog.ts";

/** A failure a notebook command answers with. */
export type Problem =
  | Protocol.Problems.InvalidRequestProblem
  | Protocol.Problems.ForbiddenProblem
  | Protocol.Problems.NotFoundProblem
  | Protocol.Problems.ConflictProblem
  | Protocol.Problems.NoRuntimeProblem
  | Protocol.Problems.PreconditionFailedProblem
  | Protocol.Problems.DecisionRequiredProblem
  | Protocol.Problems.UnsupportedOperationProblem
  | Protocol.Problems.InternalProblem;

/** Who opened a notebook stream, as its `Marimo-Attachment-*` headers say. */
export interface AttachmentInput {
  readonly identity?: string | undefined;
  /** Defaults to `client`. */
  readonly kind?: string | undefined;
  /** An empty name is null. */
  readonly name?: string | undefined;
}

/** The commands and state of one notebook. */
export interface Interface {
  /** Reads the retained table if the execution still displays the requested revision. */
  readonly queryRelation: (
    executionId: Protocol.ExecutionId,
    revision: string,
    query: Relations.Query,
  ) => Effect.Effect<
    Relations.Result,
    | Problems.InvalidRequestProblem
    | Problems.NotFoundProblem
    | Problems.UnsupportedOperationProblem
    | Problems.InternalProblem
    | Relations.StaleRelationProblem
  >;
  /** Writes the selected rows of the current relation revision as Parquet. */
  readonly exportRelation: (
    executionId: Protocol.ExecutionId,
    revision: string,
    selection: Relations.ExportSelection,
    destination: string,
  ) => Effect.Effect<void, Effect.Error<ReturnType<Interface["queryRelation"]>>>;
  /** Applies a revision-checked value to a binding owned by the ready runtime. */
  readonly commitBinding: (
    id: string,
    commit: Bindings.Commit,
    requestId: string | null,
  ) => Effect.Effect<Bindings.Binding, Problem | Bindings.StaleBindingProblem>;
  /**
   * Runs `read` against the table the execution displays at `revision`.
   *
   * The revision is checked under the notebook lock before `read` starts and again
   * once it returns, so a reply never describes rows the execution replaced meanwhile.
   * A changed revision fails with `StaleRelationProblem`, and an execution without a
   * table, or a `read` that answers null, with `NotFoundProblem`.
   */
  readonly relation: <A, E>(
    executionId: Protocol.ExecutionId,
    revision: string,
    read: (relation: Relations.Descriptor) => Effect.Effect<A | null, E>,
  ) => Effect.Effect<
    A,
    | E
    | Problems.NotFoundProblem
    | Problems.UnsupportedOperationProblem
    | Problems.InternalProblem
    | Relations.StaleRelationProblem
  >;
  /**
   * Calls `f` with a service the engine offers to host features under `key`, as one
   * backend command.
   *
   * Answers `UnsupportedOperationProblem` when the engine offers no such service,
   * and `InternalProblem` when the engine was released or `f` dies or throws.
   */
  readonly use: <I, S, A, E>(
    key: Context.Key<I, S>,
    f: (service: S) => Effect.Effect<A, E>,
  ) => Effect.Effect<
    A,
    E | Problems.UnsupportedOperationProblem | Problems.InternalProblem
  >;
  /** Reads the full text identified by an output preview. */
  readonly readOutput: (
    id: string,
    revision: string,
  ) => Effect.Effect<string, Problems.NotFoundProblem>;
  /** Reads bytes while the name holds the requested revision. */
  readonly readValue: (
    name: string,
    revision: Protocol.Revision,
    accept?: string,
  ) => Effect.Effect<
    Value.Capture,
    | Problems.NotFoundProblem
    | Problems.NoRuntimeProblem
    | Problems.UnsupportedOperationProblem
    | Values.StaleRevisionProblem
    | Values.NotAcceptableProblem
  >;
  readonly id: Protocol.NotebookId;
  /** The current revision of the document. */
  readonly document: Effect.Effect<Document.State>;
  /** The runtime, kept after it ends until another starts. */
  readonly runtime: Effect.Effect<Protocol.Runtime | null>;
  /** The latest analysis, which may describe an earlier revision. */
  readonly analysis: Effect.Effect<Protocol.Analysis | null>;
  /** The bindings the runtime declared, at their current values, empty without a ready runtime. */
  readonly bindings: Effect.Effect<ReadonlyArray<Bindings.Binding>>;
  /** A run the notebook still retains. */
  readonly run: (runId: string) => Effect.Effect<Protocol.Run | undefined>;
  /**
   * Applies an edit as one unit and publishes its effects.
   *
   * The changed cells, a `cell.removed` for each deleted cell, and then the document
   * arrive together. An edit that changes nothing publishes nothing.
   */
  readonly edit: (
    changes: ReadonlyArray<Protocol.Change>,
    requestId: string | null,
  ) => Effect.Effect<Protocol.EditResponse, Problem>;
  /**
   * Sets and removes top-level app config keys if the app config is still the one
   * `baseEtag` names, and publishes the document.
   *
   * `mori.canvas` and `mori.guide` must match their schemas. Other `mori.` keys belong
   * to the host and are refused.
   */
  readonly configure: (
    baseEtag: string,
    change: Config.Change,
    requestId: string | null,
  ) => Effect.Effect<Protocol.EditResponse, Problem>;
  /**
   * Writes the document to the store, or records it as saved without a store.
   *
   * `ifMatch` lists document etags the client accepts.
   */
  readonly save: (options: {
    readonly ifMatch?: ReadonlyArray<string> | undefined;
    readonly decisions?: Readonly<Record<string, string>> | undefined;
    readonly requestId: string | null;
  }) => Effect.Effect<Protocol.EditResponse, Problem>;
  /**
   * Starts a runtime unless one is live. `started` says whether this call started it.
   *
   * `decisions` reach the backend's `start` unchanged. A notebook being deleted
   * refuses to start.
   */
  readonly start: (
    requestId: string | null,
    decisions?: Readonly<Record<string, string>>,
  ) => Effect.Effect<
    { readonly runtime: Protocol.Runtime; readonly started: boolean },
    Problem
  >;
  /**
   * Stops the live runtime, which ends once the backend reports it stopped, and answers
   * with the runtime as the stream last published it when the backend's `stop` returned.
   *
   * Queued runs are cancelled at once, and none is handed to the backend afterwards.
   * With no live runtime but a start's preparation under way, it cancels the
   * preparation, whose starts answer `conflict`, and answers `no-runtime`. The backend's
   * `prepare` is interrupted and its scope closes, so what it acquired is released
   * before the next preparation begins.
   */
  readonly stop: (requestId: string | null) => Effect.Effect<Protocol.Runtime, Problem>;
  /**
   * Stops a ready runtime and answers with its replacement, `starting`.
   *
   * The replacement starts once the runtime has ended and the backend's `stop` has
   * returned, so no backend command of one runtime overlaps one of the other. Queued
   * runs are cancelled at once, as for {@link Interface.stop}.
   */
  readonly restart: (
    requestId: string | null,
  ) => Effect.Effect<Protocol.Runtime, Problem>;
  /** Queues a run of the requested cells. A stale cell etag is a precondition failure. */
  readonly runCells: (
    cells: ReadonlyArray<{
      readonly id: Protocol.CellId;
      readonly etag?: string | undefined;
    }>,
    requestId: string | null,
  ) => Effect.Effect<Protocol.Run, Problem>;
  /** Queues scratch code on the runtime. */
  readonly execute: (
    code: string,
    requestId: string | null,
  ) => Effect.Effect<Protocol.Run, Problem>;
  /** Ends queued runs and interrupts active work, keeping the runtime alive. */
  readonly interrupt: (
    requestId: string | null,
  ) => Effect.Effect<Protocol.Runtime, Problem>;
  /**
   * Cancels one queued or running run, and answers with the run as the stream last
   * published it once the cancellation took effect.
   *
   * A run still in the notebook's queue answers completed `cancelled`. A run the
   * backend holds answers with every report the backend made before its cancellation
   * returned applied, so a run that answers queued never starts, and one the notebook
   * released meanwhile answers with its last state.
   */
  readonly cancel: (
    runId: string,
    requestId: string | null,
  ) => Effect.Effect<Protocol.Run, Problem>;
  /** Delivers the answer to a pending input and publishes it `answered`. */
  readonly replyInput: (
    inputId: string,
    value: string,
    requestId: string | null,
  ) => Effect.Effect<Protocol.Input, Problem>;
  /** Publishes a custom event on the notebook stream. */
  readonly emit: (
    custom: { readonly type: string; readonly data: Protocol.Json },
    requestId: string | null,
  ) => Effect.Effect<void, Problem>;
  /** Waits for a run to complete, returning it completed, or undefined if it is gone. */
  readonly awaitRun: (runId: string) => Effect.Effect<Protocol.Run | undefined>;
  /** Waits until a runtime is ready, has ended, or was dropped before it started. */
  readonly awaitRuntime: (runtimeId: string) => Effect.Effect<void>;
  /** Waits until a runtime has ended or left the notebook. */
  readonly awaitEnded: (runtimeId: string) => Effect.Effect<void>;
}

/**
 * The parts of a notebook its host drives while holding the lock.
 *
 * Calling these without the lock breaks the ordering guarantees of the stream.
 */
export interface Handle extends Interface {
  /** Whether the engine serves queries of its retained display tables. */
  readonly acceptsRelationQueries: boolean;
  /** Whether the engine exports its retained tables as Parquet. */
  readonly acceptsRelationExports: boolean;
  /** Whether this notebook has an engine that accepts commits to live bindings. */
  readonly acceptsBindings: boolean;
  /** The services the engine offers to host features. */
  readonly services: Context.Context<never>;
  /** The notebook snapshot in protocol order, or its runtime and attachments for the catalog. */
  readonly snapshot: (scope?: "catalog" | "notebook") => ReadonlyArray<StreamLog.Entry>;
  /**
   * Adds an attachment for the scope's lifetime. It takes the host lock itself to
   * publish the attachment and to remove it, so it runs without the lock held.
   */
  readonly attach: (input: AttachmentInput) => Effect.Effect<void, never, Scope.Scope>;
  /** Lets a backend begin work deferred until a client uses the notebook. */
  readonly markUsed: Effect.Effect<void>;
  /** Whether the runtime has not ended. */
  readonly live: () => boolean;
  /**
   * Marks the notebook as being deleted, so it refuses to start a runtime.
   *
   * Fails with a conflict while a runtime is live or another deletion holds it.
   */
  readonly reserveDeletion: () => Effect.Effect<
    void,
    Protocol.Problems.ConflictProblem
  >;
  /** Lets the notebook start runtimes again after a deletion failed. */
  readonly releaseDeletion: () => void;
  /** Removes the notebook's state, children first, before the host removes the notebook. */
  readonly dispose: (requestId: string | null) => Effect.Effect<void>;
}

/** How a notebook is created. */
export interface Options {
  readonly document: Document.State;
  readonly backend: Backend.Make;
  readonly log: StreamLog.Log;
  readonly lock: Semaphore.Semaphore;
  /** Caps inline text when the notebook offers full output reads. */
  readonly previewOutputs?: boolean | undefined;
  /** Lists export formats in table descriptors when the notebook offers relation exports. */
  readonly exportRelations?: boolean | undefined;
  /**
   * How long completed scratch results and runs without executions stay visible.
   *
   * Defaults to 60 seconds.
   */
  readonly retention?: Duration.Input | undefined;
}

type QueuedRun =
  | {
      readonly kind: "cells";
      readonly runId: Protocol.RunId;
      readonly document: Document.State;
      readonly cellIds: ReadonlyArray<Protocol.CellId>;
    }
  | { readonly kind: "code"; readonly runId: Protocol.RunId; readonly code: string };

interface Runner {
  readonly runtimeId: string;
  readonly scope: Scope.Closeable;
  readonly queue: Queue.Queue<QueuedRun>;
  /** Whether queued runs may still reach the backend. Stop and restart close it. */
  open: boolean;
}

/** How many analyzed sources a notebook remembers the references of. */
const rememberedSources = 512;
const isRelationQuery = Schema.is(Relations.Query);
const internal = (fault: Engine.Fault) =>
  new Problems.InternalProblem({ detail: fault.message });
const isExportSelection = Schema.is(Relations.ExportSelection);

type RecordKind =
  | "cell"
  | "document"
  | "analysis"
  | "runtime"
  | "attachment"
  | "mori.binding"
  | "run"
  | "execution"
  | "output"
  | "console"
  | "variable"
  | "input";

/** The lifecycle of a runtime preparation: pending, adopted by one runtime, or discarded. */
type PreparationState =
  | { readonly kind: "pending"; readonly fiber: Fiber.Fiber<unknown> | null }
  | { readonly kind: "adopted"; readonly runtime: Protocol.Runtime }
  | { readonly kind: "discarded" };

/** A runtime's preparation, from the start that asked for it until a runtime adopts it. */
interface Preparation {
  readonly decisions: Readonly<Record<string, string>> | undefined;
  readonly scope: Scope.Closeable;
  /**
   * Done once the backend prepared, or failed to, which a start reports. A stop that
   * cancelled the preparation fails it with a conflict.
   */
  readonly done: Deferred.Deferred<
    Result.Result<Engine.Prepared, Engine.Fault>,
    Problems.DecisionRequiredProblem | Problems.ConflictProblem
  >;
  state: PreparationState;
}

type Decided<A> =
  | { readonly _tag: "Ran"; readonly value: A }
  | { readonly _tag: "Owed"; readonly runtime: Protocol.Runtime };

const message = (
  kind: string,
  body: Protocol.Json,
  requestId: string | null,
): StreamLog.Entry["data"] =>
  requestId === null ? { [kind]: body } : { [kind]: body, request_id: requestId };

/**
 * Creates a notebook and its backend in the current scope.
 *
 * Closing the scope stops the notebook's fibers and releases the backend. The host
 * calls {@link Handle.dispose} first to publish removals.
 */
export const make = Effect.fnUntraced(function* (options: Options) {
  const { log, lock } = options;
  const notebookId = options.document.notebookId;
  const clock = yield* Clock.Clock;
  const scope = yield* Scope.Scope;
  const retention = Duration.toMillis(options.retention ?? "60 seconds");

  const now = (): Protocol.Timestamp =>
    Schemas.Timestamp.make(new Date(clock.currentTimeMillisUnsafe()).toISOString());

  // Retention measures elapsed time, so wall-clock jumps neither expire nor keep results.
  const elapsed = () => Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n);

  const document = yield* Ref.make(options.document);
  let published = Document.record(options.document);
  let runtime: Protocol.Runtime | null = null;
  let bindings = new Map<string, Bindings.Binding>();
  /** The runtime a restart reserved to replace the live one, with the restart's request. */
  let replacement: {
    readonly runtime: Protocol.Runtime;
    readonly requestId: string | null;
  } | null = null;
  /**
   * A replacement the notebook published `starting` whose backend `start` is still to
   * go out. The next holder of control sends it before anything else, so no command
   * reaches the backend ahead of it.
   */
  let launching: Protocol.Runtime | null = null;
  /** The preparation starts share while it runs, until a runtime adopts it or none can. */
  let preparing: Preparation | null = null;
  /**
   * Done once the last cancelled preparation's scope has closed. The next preparation
   * waits for it, so what the backend acquires anew is never what the cancelled one is
   * still releasing.
   */
  let releasing: Deferred.Deferred<void> | null = null;
  /** The scope of each runtime's preparation, which closes once the runtime has ended. */
  const prepared = new Map<string, Scope.Closeable>();
  /** The decisions each runtime started with, which a restart's replacement reuses. */
  const decided = new Map<string, Readonly<Record<string, string>> | undefined>();
  /** The latest published state of each run a cancellation is answering for. */
  const answering = new Map<string, Protocol.Run>();
  let runtimeRequest: string | null = null;
  let composite: Protocol.Composite | null = null;
  let links: Protocol.Links | null = null;
  /** The segments the backend reported for each run it still holds, by run id. */
  const segments = new Map<string, Map<string, Protocol.Segment>>();
  let analysis: Protocol.Analysis | null = null;
  /** The syntax of the current document, once the backend describes its cells. */
  let syntax: Syntax.Syntax | null = null;
  /** The description of each cell code the current document holds. */
  let described = new Map<string, Syntax.Description>();
  let runner: Runner | null = null;
  let closed = false;
  let deleting = false;
  /**
   * Runs the backend is working on: the one the runner handed over, and any the
   * runtime scheduled itself. The runner hands over the next run only once it is empty.
   */
  const inFlight = new Set<string>();
  let idle: Deferred.Deferred<void> | null = null;
  /** The names each analyzed source reads, by code fingerprint, newest last. */
  const sources = new Map<string, ReadonlyArray<string>>();
  const executions = new Executions();
  const attachments = new Map<string, Protocol.Attachment>();
  /** Runs accepted by the notebook that the backend has not received yet. */
  const pending = new Set<string>();
  const runWaiters = new Map<string, Deferred.Deferred<Protocol.Run | undefined>>();
  const runtimeWaiters = new Map<string, Deferred.Deferred<void>>();
  const endWaiters = new Map<string, Deferred.Deferred<void>>();
  /**
   * Orders the commands that hand work to the backend or take it back: dispatch,
   * start, stop, restart, interrupt, cancel, and input replies. A command holds it
   * across its backend call, which runs without the host lock, and takes the host lock
   * only to change state, so a backend that waits delays this notebook alone and may
   * call its host about other notebooks. It is never taken while the host lock is held.
   */
  const control = yield* Semaphore.make(1);
  const controlled = <A, E>(effect: Effect.Effect<A, E>) =>
    control.withPermits(1)(effect);
  /**
   * Runs `effect` under the host lock. Waiting for the lock can be interrupted, but a
   * section that holds it runs to its end, so the stream never shows half a change.
   */
  const locked = <A, E>(effect: Effect.Effect<A, E>) =>
    lock.withPermits(1)(Effect.uninterruptible(effect));
  /** Reports the backend made that the notebook has not applied yet, oldest first. */
  const inbox: Array<Backend.Event> = [];
  const arrived = yield* Queue.sliding<void>(1);
  const analyses = yield* Queue.sliding<string | null>(1);
  const used = Deferred.makeUnsafe<void>();
  const markUsed = Deferred.succeed(used, undefined).pipe(Effect.asVoid);

  /** Waits for a run to complete, and answers it, or undefined once the notebook let it go. */
  const awaitRun = (runId: string) =>
    Effect.suspend(() => {
      const waiter = runWaiters.get(runId);

      if (waiter) {
        return Deferred.await(waiter);
      }

      return Effect.sync(() => executions.run(runId));
    });

  // The engine holds the backend, and every call goes through it.
  const engine = yield* Engine.make(options.backend, {
    notebookId,
    document: options.document,
    awaitUse: Deferred.await(used),
    currentDocument: () => Ref.getUnsafe(document),
    updateConfig: (change) =>
      locked(
        Effect.gen(function* () {
          if (closed) {
            return;
          }
          const previous = Ref.getUnsafe(document);
          const appConfig = change(previous);
          if (!appConfig) {
            return;
          }
          const applied = Document.replace(previous, {
            cells: [...previous.cells.values()].map(Document.cellInput),
            appConfig,
          });
          yield* publishChanged(previous, applied, null);
        }),
      ),
    schedule: (runtimeId, etag, cellIds) =>
      locked(
        Effect.gen(function* () {
          const current = yield* Ref.get(document);
          if (
            runtime?.id !== runtimeId ||
            runtime.state.status !== "ready" ||
            current.etag !== etag ||
            !cellIds.length ||
            !runner?.open
          ) {
            return null;
          }
          const run = yield* accept(
            runtime,
            { kind: "runtime" },
            (runId) => ({ kind: "cells", runId, document: current, cellIds }),
            null,
          );

          return { runId: run.id, completed: Effect.asVoid(awaitRun(run.id)) };
        }),
      ),
    report: (event) =>
      Effect.sync(() => {
        inbox.push(event);
        Queue.offerUnsafe(arrived, undefined);
      }),
  });

  // A table lists the formats this notebook writes for it: Parquet when the engine
  // exports, unless the backend listed its own, and none when the notebook does not
  // offer exports.
  const exports =
    options.exportRelations === true && engine.exportRelation !== undefined;
  const exportable = ({
    export: formats,
    ...table
  }: Relations.Descriptor): Relations.Descriptor => {
    const listed = exports ? (formats ?? ["parquet"]) : [];
    return listed.length === 0 ? table : { ...table, export: listed };
  };

  /** Runs the notebook released that the backend has yet to forget, oldest first. */
  const released: Array<Protocol.RunId> = [];
  const forgetting = yield* Queue.sliding<void>(1);
  // A run leaves the list only as its `forget` goes out, outside the host lock, so an
  // interruption forgets no run twice and loses none.
  const forget: Effect.Effect<void> = Effect.suspend(() => {
    const runId = released.shift();

    return runId === undefined
      ? Effect.void
      : Effect.andThen(
          engine
            .forget(runId)
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("The engine could not forget a run", error.message),
              ),
            ),
          forget,
        );
  });

  yield* Queue.take(forgetting).pipe(
    Effect.andThen(Effect.uninterruptible(forget)),
    Effect.forever,
    Effect.forkScoped,
  );

  // ---- publication ----------------------------------------------------

  const publish = (
    kind:
      | RecordKind
      | "custom"
      | "mori.composite"
      | "mori.links"
      | "mori.syntax"
      | "mori.segment",
    body: Protocol.Json,
    requestId: string | null,
    runId: string | null = null,
  ) =>
    log.append({
      event: kind,
      data: message(kind, body, requestId),
      notebookId,
      runId,
    });

  const remove = (
    kind:
      | Exclude<RecordKind, "document" | "analysis" | "input" | "output">
      | "mori.segment",
    id: string,
    requestId: string | null,
    runId: string | null = null,
  ) =>
    log.append({
      event: `${kind}.removed`,
      data: requestId === null ? { id } : { id, request_id: requestId },
      notebookId,
      runId,
    });

  const settleRun = (runId: string, run: Protocol.Run | undefined) => {
    const waiter = runWaiters.get(runId);

    if (!waiter) {
      return;
    }
    runWaiters.delete(runId);
    Deferred.doneUnsafe(waiter, Exit.succeed(run));
  };

  const settleRuntime = (runtimeId: string) => {
    const waiter = runtimeWaiters.get(runtimeId);

    if (!waiter) {
      return;
    }
    runtimeWaiters.delete(runtimeId);
    Deferred.doneUnsafe(waiter, Exit.void);
  };

  const settleEnded = (runtimeId: string) => {
    const waiter = endWaiters.get(runtimeId);

    if (!waiter) {
      return;
    }
    endWaiters.delete(runtimeId);
    Deferred.doneUnsafe(waiter, Exit.void);
  };

  /** Records that the backend is done with a run, waking the runner once it is idle. */
  const landed = (runId: string) => {
    if (!inFlight.delete(runId) || inFlight.size > 0 || idle === null) {
      return;
    }
    const waiting = idle;
    idle = null;
    Deferred.doneUnsafe(waiting, Exit.void);
  };

  const whenIdle = Effect.suspend(() => {
    if (inFlight.size === 0) {
      return Effect.void;
    }
    idle ??= Deferred.makeUnsafe<void>();

    return Deferred.await(idle);
  });

  /** The names a source reads, by its fingerprint, when an analysis described it. */
  const refsOf = (fingerprint: string) => sources.get(fingerprint);

  const apply = (changes: ReadonlyArray<Change>) =>
    Effect.sync(() => {
      for (const change of changes) {
        switch (change._tag) {
          case "Run":
            publish("run", change.run, change.requestId, change.run.id);

            if (answering.has(change.run.id)) {
              answering.set(change.run.id, change.run);
            }

            if (change.run.state.status === "completed") {
              pending.delete(change.run.id);
              landed(change.run.id);
              settleRun(change.run.id, change.run);
            }

            break;
          case "Execution":
            publish(
              "execution",
              change.execution,
              change.requestId,
              change.execution.run_id,
            );
            break;
          case "Item":
            publish(change.kind, change.item, change.requestId, change.runId);
            break;
          case "Removed":
            remove(change.kind, change.id, change.requestId, change.runId);
            break;
          case "Released":
            for (const id of segments.get(change.runId)?.keys() ?? []) {
              remove("mori.segment", id, null, change.runId);
            }
            segments.delete(change.runId);
            pending.delete(change.runId);
            landed(change.runId);
            settleRun(change.runId, undefined);
            released.push(change.runId);
            Queue.offerUnsafe(forgetting, undefined);
            break;
        }
      }
    });

  const require = Effect.fnUntraced(function* () {
    if (closed) {
      return yield* new Problems.NotFoundProblem({
        detail: `No document ${notebookId}`,
      });
    }
  });

  const requireLive = Effect.fnUntraced(function* () {
    yield* require();

    if (runtime === null || runtime.state.status === "ended") {
      return yield* new Problems.NoRuntimeProblem({
        detail: `Document ${notebookId} has no runtime. Start one first.`,
      });
    }

    return runtime;
  });

  const requireReady = Effect.fnUntraced(function* () {
    const live = yield* requireLive();

    if (live.state.status !== "ready") {
      return yield* new Problems.ConflictProblem({
        detail: `The runtime is ${live.state.status}`,
      });
    }

    return live;
  });

  // ---- document -------------------------------------------------------

  /** Describes the syntax of `state`, reusing the description of code that did not change. */
  const describe = Effect.fnUntraced(function* (state: Document.State) {
    const parser = engine.syntax;

    if (parser === undefined) {
      return;
    }
    const cells: Record<string, Syntax.Cell> = {};
    const next = new Map<string, Syntax.Description>();

    for (const cell of state.cells.values()) {
      let description = next.get(cell.code) ?? described.get(cell.code);

      if (description === undefined) {
        try {
          description = parser.describe(cell.code);
        } catch (error) {
          // A cell the parser cannot describe reads as code in the notebook's language.
          yield* Effect.logWarning("Syntax description failed", String(error));
          continue;
        }
      }
      next.set(cell.code, description);
      cells[cell.id] = { etag: cell.etag, ...description };
    }
    described = next;
    syntax = {
      notebook_id: notebookId,
      document_etag: state.etag,
      language: parser.language,
      cells,
    };
  });

  const refresh = (requestId: string | null) => {
    const record = Document.record(Ref.getUnsafe(document));

    if (JSON.stringify(record) === JSON.stringify(published)) {
      return;
    }
    published = record;
    publish("document", record, requestId);
  };

  const publishChanged = Effect.fnUntraced(function* (
    previous: Document.State,
    applied: Document.Applied,
    requestId: string | null,
  ) {
    yield* Ref.set(document, applied.state);
    const state = applied.state;
    const revised = state.etag !== previous.etag;

    // A client draws between any two events and reads a cell by the description at its
    // etag, so the description of a revision arrives before the cells it describes.
    if (revised) {
      yield* describe(state);
      if (syntax !== null) {
        publish("mori.syntax", syntax, requestId);
      }
    }

    for (const cell of applied.changed) {
      publish("cell", Document.cellRecord(state, cell), requestId);
    }

    for (const id of applied.removed) {
      yield* apply(executions.removeCell(id));
      remove("cell", id, requestId);
    }

    refresh(requestId);

    if (revised) {
      yield* Queue.offer(analyses, requestId);
    }
  });

  const response = (cells: Protocol.EditResponse["cells"]): Protocol.EditResponse => ({
    document: Document.record(Ref.getUnsafe(document)),
    cells,
  });

  const stale = (index: number, cell: Protocol.Cell | null, detail: string) =>
    new Problems.PreconditionFailedProblem({
      detail,
      index,
      cell,
      document: Document.record(Ref.getUnsafe(document)),
    });

  // ---- runtime --------------------------------------------------------

  const newRuntime = (): Protocol.Runtime => {
    const created: Protocol.Runtime = {
      id: Ids.runtime(),
      notebook_id: notebookId,
      marimo_version: null,
      created_at: now(),
      state: { status: "starting", message: null },
    };

    runtimeWaiters.set(created.id, Deferred.makeUnsafe<void>());

    return created;
  };

  const clearBindings = (requestId: string | null) => {
    for (const id of bindings.keys()) {
      remove("mori.binding", id, requestId);
    }
    bindings.clear();
  };

  const setRuntime = (next: Protocol.Runtime) => {
    if (next.state.status !== "ready") {
      clearBindings(runtimeRequest);
    }
    runtime = next;
    publish("runtime", next, runtimeRequest);

    if (next.state.status === "ready" || next.state.status === "ended") {
      runtimeRequest = null;
      settleRuntime(next.id);
    }

    if (next.state.status === "ended") {
      settleEnded(next.id);
    }
  };

  const removeRuntime = (requestId: string | null) => {
    if (runtime === null) {
      return;
    }
    clearBindings(requestId);
    const removed = runtime;
    runtime = null;
    remove("runtime", removed.id, requestId);
    settleRuntime(removed.id);
    settleEnded(removed.id);
  };

  /**
   * Reserves a queued run for the backend under the host lock. Answers `send` once the
   * run is in flight, `drop` when it can no longer run, and `wait` while the backend is
   * busy with another run, including one the runtime scheduled itself.
   */
  const reserve = (owner: Runner, next: QueuedRun): "send" | "drop" | "wait" => {
    if (closed || runner !== owner || !owner.open) {
      return "drop";
    }
    const run = executions.run(next.runId);

    if (run === undefined || run.state.status === "completed") {
      return "drop";
    }

    if (inFlight.size > 0) {
      return "wait";
    }
    pending.delete(next.runId);
    inFlight.add(next.runId);

    return "send";
  };

  /** Hands a reserved run to the backend. */
  const send = (next: QueuedRun) =>
    next.kind === "cells"
      ? engine.runCells({
          runId: next.runId,
          document: next.document,
          cellIds: next.cellIds,
        })
      : (engine.execute?.({ runId: next.runId, code: next.code }) ?? Effect.void);

  const openRunner = Effect.fnUntraced(function* (runtimeId: string) {
    const runnerScope = yield* Scope.fork(scope);
    const queue = yield* Queue.unbounded<QueuedRun>();
    const owner: Runner = { runtimeId, scope: runnerScope, queue, open: true };
    runner = owner;

    const handOver = (next: QueuedRun): Effect.Effect<void> =>
      whenIdle.pipe(
        Effect.andThen(
          controlled(
            decide(
              Effect.sync(() => reserve(owner, next)),
              (decision) =>
                decision === "send"
                  ? send(next).pipe(
                      Effect.catch((error) => faulted(owner.runtimeId, error)),
                    )
                  : Effect.void,
            ),
          ),
        ),
        Effect.flatMap(([decision]) =>
          decision === "wait" ? handOver(next) : Effect.void,
        ),
      );

    yield* Queue.take(queue).pipe(
      Effect.flatMap(handOver),
      Effect.forever,
      Effect.forkIn(runnerScope),
    );
  });

  /** Stops handing runs to the backend and cancels every run still queued. */
  const closeDispatch = Effect.fnUntraced(function* () {
    if (runner !== null) {
      runner.open = false;
    }
    const at = now();

    for (const runId of pending) {
      yield* apply(executions.finish(runId, "cancelled", null, at, elapsed()));
    }
  });

  const closeRunner = Effect.fnUntraced(function* () {
    if (runner === null) {
      return;
    }
    const closing = runner;
    runner = null;
    closing.open = false;
    pending.clear();

    for (const runId of inFlight) {
      landed(runId);
    }
    // The runner may be in a backend call, which no one waits for under the host lock,
    // so its scope closes in a fiber of its own.
    yield* Scope.close(closing.scope, Exit.void).pipe(Effect.forkIn(scope));
  });

  const endRuntime = Effect.fnUntraced(function* (
    current: Protocol.Runtime,
    outcome:
      | { readonly kind: "stopped" }
      | { readonly kind: "failed"; readonly message: string | null },
  ) {
    const failure =
      outcome.kind === "failed" ? (outcome.message ?? "The runtime exited") : null;

    yield* apply(executions.interrupt(failure, now(), elapsed()));
    // The runtime's namespace is gone, so later results never depend on its bindings.
    executions.forgetBindings();
    setRuntime({
      ...current,
      state: { status: "ended", ended_at: now(), outcome },
    });
    yield* closeRunner();

    const preparation = prepared.get(current.id);

    prepared.delete(current.id);

    // Closing the preparation may call the backend, which no one does under the host
    // lock, so it closes in a fiber of its own.
    if (preparation !== undefined) {
      yield* Scope.close(preparation, Exit.void).pipe(Effect.forkIn(scope));
    }
  });

  /** Publishes a runtime `starting` and opens its runner, ahead of the backend's `start`. */
  const begin = Effect.fnUntraced(function* (next: Protocol.Runtime) {
    setRuntime(next);
    yield* openRunner(next.id);
  });

  /**
   * Publishes the replacement a restart reserved once the runtime before it has ended.
   * Its `start` goes to the backend under control, from a fiber of its own unless a
   * command takes control first and sends it, so it waits for every call the old
   * runtime's commands still have out.
   */
  const takeOver = Effect.fnUntraced(function* () {
    if (
      replacement === null ||
      (runtime !== null && runtime.state.status !== "ended")
    ) {
      return;
    }

    const { runtime: next, requestId } = replacement;

    replacement = null;
    removeRuntime(requestId);
    runtimeRequest = requestId;
    yield* begin(next);
    launching = next;
    yield* controlled(decide(Effect.void, () => Effect.void)).pipe(
      Effect.forkIn(scope),
    );
  });

  const observeRuntime = Effect.fnUntraced(function* (
    event: Extract<
      Backend.Event,
      { readonly _tag: "Starting" | "Running" | "Stopped" | "Exited" | "Reset" }
    >,
  ) {
    if (runtime === null || event.runtimeId !== runtime.id) {
      return;
    }
    const current = runtime;

    switch (event._tag) {
      case "Starting":
        if (current.state.status === "starting") {
          setRuntime({
            ...current,
            state: { status: "starting", message: event.message ?? null },
          });
        }

        return;
      case "Running":
        if (current.state.status === "starting" || current.state.status === "ready") {
          const requestId = runtimeRequest;
          if (current.state.status === "starting" && event.bindings?.length) {
            const declared = RuntimeBindings.initial(current.id, event.bindings);
            if (typeof declared === "string" || !engine.commitBinding) {
              return yield* endRuntime(current, {
                kind: "failed",
                message:
                  typeof declared === "string"
                    ? declared
                    : "Writable bindings require a commitBinding handler",
              });
            }
            bindings = declared;
          }
          setRuntime({
            ...current,
            marimo_version: event.version ?? null,
            state: { status: "ready" },
          });
          if (current.state.status === "starting") {
            for (const binding of bindings.values()) {
              publish("mori.binding", binding, requestId);
            }
          }
        }

        return;
      case "Stopped":
      case "Exited": {
        if (current.state.status === "ended") {
          return;
        }
        const failed = event._tag === "Exited" && current.state.status !== "stopping";
        yield* endRuntime(
          current,
          failed
            ? { kind: "failed", message: event.reason ?? null }
            : { kind: "stopped" },
        );

        yield* takeOver();

        return;
      }
      case "Reset": {
        if (current.state.status !== "ready" || replacement !== null) {
          return;
        }
        // The runtime lost its namespace, so it ends and a replacement takes over, as
        // after a restart, and no result it produced is live any more.
        const next = newRuntime();
        replacement = { runtime: next, requestId: null };
        decided.set(next.id, decided.get(current.id));
        yield* endRuntime(current, { kind: "failed", message: event.reason });
        yield* takeOver();

        return;
      }
    }
  });

  const observe = Effect.fnUntraced(function* (event: Backend.Event) {
    if (closed) {
      return;
    }

    switch (event._tag) {
      case "Composite":
        if (event.composite.document_etag === Ref.getUnsafe(document).etag) {
          composite = event.composite;
          publish("mori.composite", composite, null);
        }
        return;
      case "Links":
        if (event.links.document_etag === Ref.getUnsafe(document).etag) {
          links = event.links;
          publish("mori.links", links, null);
        }
        return;
      case "Segment": {
        const runId = event.segment.run_id;

        if (executions.run(runId) === undefined) {
          return;
        }

        const held = segments.get(runId) ?? new Map<string, Protocol.Segment>();

        segments.set(runId, held.set(event.segment.id, event.segment));
        publish("mori.segment", event.segment, null, runId);

        return;
      }
      case "Starting":
      case "Running":
      case "Stopped":
      case "Exited":
      case "Reset":
        return yield* observeRuntime(event);
      case "Scheduled": {
        if (
          runtime === null ||
          runtime.state.status === "ended" ||
          runtime.id !== event.runtimeId
        ) {
          return;
        }

        const changes = executions.schedule({
          id: event.runId,
          notebook_id: notebookId,
          runtime_id: runtime.id,
          origin: event.origin,
          created_at: now(),
          state: { status: "queued" },
        });

        // The runtime is busy with its own run, so the runner waits for it to end.
        if (changes.length > 0) {
          inFlight.add(event.runId);
        }

        return yield* apply(changes);
      }

      case "Planned": {
        const run = executions.run(event.runId);

        if (run === undefined) {
          return;
        }

        return yield* apply(
          executions.plan(event.runId, event.executions, run.runtime_id, now(), refsOf),
        );
      }

      case "Caused":
        return yield* apply(executions.cause(event.executionId, event.causedById));
      case "Started":
        return yield* apply(executions.start(event.executionId, event.at ?? now()));
      case "Completed":
        return yield* apply(
          executions.complete(
            event.executionId,
            event.outcome,
            event.dependsOn,
            event.at ?? now(),
            refsOf,
          ),
        );
      case "OutputDisplayed":
        return yield* apply(
          executions.display(
            event.executionId,
            event.media ?? null,
            options.previewOutputs === true,
            event.relation && exportable(event.relation),
          ),
        );
      case "ConsoleAppended":
        return yield* apply(
          executions.appendConsole(event.executionId, event.content, event.id),
        );
      case "ConsoleCleared":
        return yield* apply(executions.clearConsole(event.executionId));
      case "VariableBound":
        return yield* apply(
          executions.bind(
            event.executionId,
            event.name,
            event.type ?? null,
            event.preview ?? null,
            event.revision,
          ),
        );
      case "VariableUpdated":
        return runtime?.id !== event.runtimeId || runtime.state.status === "ended"
          ? undefined
          : yield* apply(
              executions.update(
                event.name,
                event.type,
                event.preview,
                event.exemptCell,
              ),
            );
      case "Advanced":
        return runtime?.id !== event.runtimeId || runtime.state.status === "ended"
          ? undefined
          : yield* apply(executions.advance(event.executionId, event.name));
      case "VariableUnbound":
        return runtime?.id !== event.runtimeId || runtime.state.status === "ended"
          ? undefined
          : yield* apply(executions.unbind(event.name));
      case "BindingRemoved":
        if (
          runtime?.id === event.runtimeId &&
          runtime.state.status !== "ended" &&
          bindings.delete(event.id)
        ) {
          remove("mori.binding", event.id, null);
        }

        return;
      case "InputRequested":
        return yield* apply(
          executions.request(
            event.executionId,
            event.prompt,
            event.password ?? false,
            event.id,
          ),
        );
      case "RunDone":
        return yield* apply(
          executions.finish(
            event.runId,
            event.outcome,
            event.message ?? null,
            now(),
            elapsed(),
          ),
        );
      case "DocumentChanged": {
        const previous = yield* Ref.get(document);

        const applied = Document.replace(previous, {
          cells: event.cells,
          appConfig: event.appConfig,
          saved: event.saved,
        });

        return yield* publishChanged(previous, applied, null);
      }
    }
  });

  // ---- background work ------------------------------------------------

  /**
   * Whether an input's answer is on its way to the backend. The backend's reports wait
   * in the inbox meanwhile, so the input is answered before anything the answer led to,
   * such as its execution's completion, which would otherwise cancel it first.
   */
  let delivering = false;

  /**
   * Applies every report the backend has made, in order, unless an answer is being
   * delivered. Runs under the lock.
   *
   * The applier and a command that must answer with what the backend reported both
   * take reports from the one inbox, so no report is applied twice or out of order.
   */
  const absorb = Effect.gen(function* () {
    while (!delivering) {
      const event = inbox.shift();

      if (event === undefined) {
        return;
      }

      yield* observe(event);
    }
  });

  /**
   * The runtime `answer` names as the stream last published it, once every report the
   * backend made is applied, so a command's answer is never older than the stream.
   */
  const answered = (answer: Protocol.Runtime) =>
    locked(
      Effect.gen(function* () {
        yield* absorb;

        return runtime?.id === answer.id ? runtime : answer;
      }),
    );

  /**
   * Runs a command's `step` under the host lock, then its backend `call` without it.
   *
   * Waiting for the lock can be interrupted. Once the lock is held, the step, the lock's
   * release, and the call run to their end, so the stream never shows a decision whose
   * call never reached the backend. A start the backend is owed is claimed and sent the
   * same way before the step, so no command reaches the backend ahead of it. Only the
   * holder of control runs it.
   */
  const decide = <A, B, E, E2 = never>(
    step: Effect.Effect<A, E>,
    call: (decided: A) => Effect.Effect<B, E2>,
  ): Effect.Effect<readonly [A, B], E | E2> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        for (;;) {
          const decided: Decided<A> = yield* Effect.scoped(
            Effect.gen(function* () {
              yield* restore(lock.takeScoped(1));
              const owed = launching;

              if (owed !== null) {
                launching = null;

                return { _tag: "Owed", runtime: owed } as const;
              }

              return { _tag: "Ran", value: yield* step } as const;
            }),
          );

          if (decided._tag === "Ran") {
            return [decided.value, yield* call(decided.value)] as const;
          }

          yield* relaunch(decided.runtime);
        }
      }),
    );

  /**
   * Prepares and starts a restart's replacement with the decisions the runtime it
   * replaces started with. Runs under control. A preparation that asks for a new
   * decision ends the replacement `failed`, naming it, and the client answers it with
   * an explicit start.
   */
  const relaunch = (next: Protocol.Runtime) =>
    Effect.gen(function* () {
      const own = yield* Scope.fork(scope);
      const ready = yield* engine
        .prepare(decided.get(next.id))
        .pipe(Scope.provide(own), Effect.result);

      if (Result.isSuccess(ready)) {
        prepared.set(next.id, own);

        return yield* engine
          .start(next.id, ready.success)
          .pipe(Effect.catch((error) => faulted(next.id, error)));
      }

      yield* Scope.close(own, Exit.void);
      const failure = ready.failure;

      yield* faulted(
        next.id,
        failure._tag === "Fault"
          ? failure
          : new Engine.Fault({
              operation: "prepare",
              message: `The runtime needs a decision: ${failure.decisions
                .map((decision) => decision.id)
                .join(", ")}`,
            }),
      );
    });

  /**
   * The preparation a start adopts, shared with every start that arrives while it
   * runs. It runs in a fiber of the notebook's own, outside control, so a client that
   * goes away leaves it to the others, and a request for decisions fails every start
   * that shared it.
   */
  const prepare = (decisions: Readonly<Record<string, string>> | undefined) =>
    Effect.suspend(() => {
      if (preparing !== null && preparing.state.kind !== "discarded") {
        return Effect.succeed(preparing);
      }

      return Effect.gen(function* () {
        const own = yield* Scope.fork(scope);
        const preparation: Preparation = {
          decisions,
          scope: own,
          done: Deferred.makeUnsafe(),
          state: { kind: "pending", fiber: null },
        };
        const released = releasing;

        preparing = preparation;
        const fiber = yield* Effect.andThen(
          released === null ? Effect.void : Deferred.await(released),
          // A stop may cancel the preparation before its fiber first runs.
          Effect.suspend(() =>
            preparation.state.kind !== "pending"
              ? Effect.interrupt
              : engine.prepare(decisions).pipe(Scope.provide(own)),
          ),
        ).pipe(
          Effect.matchEffect({
            onSuccess: (value) =>
              Deferred.succeed(preparation.done, Result.succeed(value)),
            onFailure: (failure) =>
              failure._tag === "Fault"
                ? Deferred.succeed(preparation.done, Result.fail(failure))
                : Effect.andThen(
                    discard(preparation),
                    Deferred.fail(preparation.done, failure),
                  ),
          }),
          Effect.onInterrupt(() => Deferred.interrupt(preparation.done)),
          Effect.forkIn(scope),
        );
        if (preparation.state.kind === "pending") {
          preparation.state = { kind: "pending", fiber };
        }

        return preparation;
      });
    });

  /**
   * Cancels the preparation under way, which no runtime adopted, for a stop. The starts
   * that share it answer `conflict`, and its scope closes once the backend's `prepare`
   * has stopped, so the release in the scope undoes what it acquired. Answers whether
   * there was one to cancel.
   *
   * It runs under the lock, and the interruption and the scope's close may call the
   * backend, so they run in a fiber of their own.
   */
  const cancelPreparation = Effect.suspend(() => {
    const preparation = preparing;

    if (preparation === null || preparation.state.kind !== "pending") {
      return Effect.succeed(false);
    }

    const released = Deferred.makeUnsafe<void>();
    const { fiber } = preparation.state;

    preparation.state = { kind: "discarded" };
    preparing = null;
    releasing = released;
    Deferred.doneUnsafe(
      preparation.done,
      Exit.fail(
        new Problems.ConflictProblem({
          detail: "A stop cancelled the runtime's preparation",
        }),
      ),
    );

    return Effect.andThen(
      fiber === null ? Effect.void : Fiber.interrupt(fiber),
      Scope.close(preparation.scope, Exit.void),
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          Deferred.doneUnsafe(released, Exit.void);

          if (releasing === released) {
            releasing = null;
          }
        }),
      ),
      Effect.forkIn(scope),
      Effect.as(true),
    );
  });

  /** Closes a preparation no runtime adopted, so no later start adopts it. */
  const discard = (preparation: Preparation) =>
    Effect.suspend(() => {
      if (preparation.state.kind !== "pending") {
        return Effect.void;
      }

      preparation.state = { kind: "discarded" };

      if (preparing === preparation) {
        preparing = null;
      }

      return Scope.close(preparation.scope, Exit.void);
    });

  /**
   * Publishes an input `answered`, once the backend arranged its delivery, then applies
   * the reports the backend made since the delivery began.
   */
  const publishAnswer = (input: Protocol.Input, requestId: string | null) =>
    locked(
      Effect.gen(function* () {
        if (executions.input(input.id)?.status === "pending") {
          yield* apply(executions.answer(input, requestId ?? ""));
        }

        yield* delivered;
      }),
    );

  /** Ends a delivery, applying the reports it held. Runs under the lock. */
  const delivered = Effect.suspend(() => {
    delivering = false;

    return absorb;
  });

  /**
   * Ends the run of an input whose answer never reached the backend, as the protocol
   * requires: the run fails naming the reply, which cancels the execution that asked,
   * and the backend drops the run's work. The reply itself stays accepted.
   */
  const undelivered = (input: Protocol.Input, fault: Engine.Fault) =>
    Effect.gen(function* () {
      const run = yield* locked(
        Effect.gen(function* () {
          const runId = executions.runOf(input.execution_id);
          const run = runId === undefined ? undefined : executions.run(runId);

          if (run !== undefined) {
            yield* apply(
              executions.finish(
                run.id,
                "failed",
                `The answer to input ${input.id} did not reach the runtime: ${fault.message}`,
                now(),
                elapsed(),
              ),
            );
          }

          return run;
        }),
      );

      if (run !== undefined) {
        yield* engine
          .cancel(run.id)
          .pipe(Effect.catch((error) => faulted(run.runtime_id, error)));
      }
    });

  /**
   * Ends `runtimeId` `failed` once a command of its backend faulted, since the engine's
   * state is unknown after that. A replacement a restart reserved takes over as usual.
   */
  const faulted = (runtimeId: string, fault: Engine.Fault) =>
    locked(
      Effect.gen(function* () {
        yield* absorb;

        if (
          runtime === null ||
          runtime.id !== runtimeId ||
          runtime.state.status === "ended"
        ) {
          return;
        }

        yield* endRuntime(runtime, {
          kind: "failed",
          message: `The engine's ${fault.operation} failed: ${fault.message}`,
        });
        yield* takeOver();
      }),
    );

  yield* Queue.take(arrived).pipe(
    Effect.andThen(locked(absorb)),
    Effect.forever,
    Effect.forkScoped,
  );

  // Teardown waits for the engine's calls in flight before the backend's resources go,
  // after the analysis worker has stopped and before the notebook's other fibers do.
  yield* Effect.addFinalizer(() => engine.retire);

  yield* describe(options.document);

  if (engine.analyze) {
    const analyze = engine.analyze;
    yield* Effect.gen(function* () {
      const requestId = yield* Queue.take(analyses);
      const analyzed = yield* Ref.get(document);

      const cells = yield* analyze(analyzed).pipe(
        Effect.tapError((error) => Effect.logWarning("Analysis failed", error.message)),
        Effect.option,
      );

      if (cells._tag === "None") {
        return;
      }
      yield* locked(
        Effect.sync(() => {
          if (closed || Ref.getUnsafe(document).etag !== analyzed.etag) {
            return;
          }

          for (const cell of analyzed.cells.values()) {
            const refs = cells.value[cell.id]?.refs;

            if (refs === undefined) {
              continue;
            }
            sources.delete(cell.code_fingerprint);
            sources.set(cell.code_fingerprint, refs);
          }

          for (const fingerprint of sources.keys()) {
            if (sources.size <= rememberedSources) {
              break;
            }
            sources.delete(fingerprint);
          }

          analysis = {
            notebook_id: notebookId,
            document_etag: analyzed.etag,
            cells: cells.value,
          };
          publish("analysis", analysis, requestId);
        }),
      );
    }).pipe(Effect.forever, Effect.forkScoped);
    yield* Queue.offer(analyses, null);
  }

  yield* locked(
    Effect.suspend(() =>
      closed ? Effect.void : apply(executions.expire(elapsed(), retention)),
    ),
  ).pipe(
    Effect.delay(Duration.millis(Math.max(10, Math.min(retention, 1000)))),
    Effect.forever,
    Effect.forkScoped,
  );

  // ---- commands -------------------------------------------------------

  const accept = Effect.fnUntraced(function* (
    live: Protocol.Runtime,
    origin: Protocol.RunOrigin,
    queued: (runId: Protocol.RunId) => QueuedRun,
    requestId: string | null,
  ) {
    const run: Protocol.Run = {
      id: Ids.run(),
      notebook_id: notebookId,
      runtime_id: live.id,
      origin,
      created_at: now(),
      state: { status: "queued" },
    };

    runWaiters.set(run.id, Deferred.makeUnsafe());
    pending.add(run.id);
    yield* apply(executions.begin(run, requestId));

    if (runner !== null) {
      yield* Queue.offer(runner.queue, queued(run.id));
    }

    return run;
  });

  const relation = Effect.fnUntraced(function* <A, E>(
    executionId: Protocol.ExecutionId,
    revision: string,
    read: (relation: Relations.Descriptor) => Effect.Effect<A | null, E>,
  ) {
    const missing = new Problems.NotFoundProblem({
      detail: `Execution ${executionId} has no retained table`,
    });
    const current = locked(
      Effect.gen(function* () {
        yield* absorb;
        yield* require();
        const retained = executions.relation(executionId);
        if (retained === null) {
          return yield* missing;
        }
        if (retained.revision !== revision) {
          return yield* new Relations.StaleRelationProblem({
            revision: retained.revision,
          });
        }
        return retained;
      }),
    );
    const result = yield* Effect.result(read(yield* current));
    yield* current;
    if (Result.isFailure(result)) {
      return yield* Effect.fail(result.failure);
    }
    if (result.success === null) {
      return yield* missing;
    }
    return result.success;
  });

  const queryRelation: Interface["queryRelation"] = (executionId, revision, query) => {
    const read = engine.queryRelation;
    if (!read) {
      return Effect.fail(
        new Problems.UnsupportedOperationProblem({
          detail: "This engine cannot query retained tables",
        }),
      );
    }
    return relation<
      Relations.Result,
      Problems.InvalidRequestProblem | Problems.InternalProblem
    >(executionId, revision, (retained) =>
      isRelationQuery(query) && Relations.admits(retained.columns.length, query)
        ? read(executionId, revision, query).pipe(Effect.mapError(internal))
        : Effect.fail(
            new Problems.InvalidRequestProblem({
              detail: "Expected a bounded table query with valid column ordinals",
            }),
          ),
    );
  };

  const exportRelation: Interface["exportRelation"] = (
    executionId,
    revision,
    selection,
    destination,
  ) => {
    const write = engine.exportRelation;
    if (!write) {
      return Effect.fail(
        new Problems.UnsupportedOperationProblem({
          detail: "This engine cannot export retained tables",
        }),
      );
    }
    return relation<
      true,
      | Problems.InvalidRequestProblem
      | Problems.InternalProblem
      | Problems.UnsupportedOperationProblem
    >(executionId, revision, (retained) =>
      isExportSelection(selection) &&
      Relations.admits(retained.columns.length, selection)
        ? write(executionId, revision, selection, destination).pipe(
            Effect.map((written) => (written ? true : null)),
            Effect.catchTag("Fault", (fault) => Effect.fail(internal(fault))),
          )
        : Effect.fail(
            new Problems.InvalidRequestProblem({
              detail: "Expected an export selection with valid column ordinals",
            }),
          ),
    ).pipe(Effect.asVoid);
  };

  const use: Interface["use"] = (key, f) =>
    engine
      .use(key, f)
      ?.pipe(Effect.catchIf(Engine.isFault, (fault) => Effect.fail(internal(fault)))) ??
    Effect.fail(
      new Problems.UnsupportedOperationProblem({
        detail: `This engine offers no ${key.key}`,
      }),
    );

  const readValue: Interface["readValue"] = Effect.fnUntraced(
    function* (name, revision, accept) {
      const read = engine.readValue;
      if (!read) {
        return yield* new Problems.UnsupportedOperationProblem({
          detail: "This engine cannot read values",
        });
      }
      const check = locked(
        Effect.gen(function* () {
          yield* absorb;
          yield* require();
          if (!runtime || runtime.state.status === "ended") {
            return false;
          }
          const variable = executions.variable(name);
          if (
            variable?.revision.execution_id !== revision.execution_id ||
            variable.revision.update !== revision.update
          ) {
            return yield* new Values.StaleRevisionProblem({
              variable: variable ?? null,
            });
          }
          return true;
        }),
      );
      const live = yield* check;
      const result = yield* Effect.result(read(name, revision, accept));
      const stillLive = yield* check;
      if (
        (!live || !stillLive) &&
        !(Result.isSuccess(result) && result.success?.mode === "snapshot")
      ) {
        return yield* new Problems.NoRuntimeProblem({
          detail: "The document has no live runtime or held capture of this revision",
        });
      }
      if (Result.isFailure(result) || result.success === null) {
        return yield* new Values.NotAcceptableProblem({
          encodings: [],
          detail: Result.isFailure(result)
            ? result.failure.message
            : "The engine holds no capture of this binding",
        });
      }
      if (
        !("chunks" in result.success) ||
        !Value.accepts(accept, result.success.encoding)
      ) {
        return yield* new Values.NotAcceptableProblem({
          encodings: [result.success.encoding],
        });
      }
      return result.success;
    },
  );

  const handle: Handle = {
    acceptsRelationQueries: engine.queryRelation !== undefined,
    queryRelation,
    acceptsRelationExports: engine.exportRelation !== undefined,
    exportRelation,
    acceptsBindings: engine.commitBinding !== undefined,
    services: engine.services,
    relation,
    use,

    readOutput: (id, revision) =>
      Effect.suspend(() => {
        const text = executions.outputText(id, revision);

        return text === undefined
          ? Effect.fail(
              new Problems.NotFoundProblem({
                detail: "The output is no longer retained.",
              }),
            )
          : Effect.succeed(text);
      }),
    readValue,
    id: notebookId,
    document: Ref.get(document),
    runtime: Effect.sync(() => runtime),
    analysis: Effect.sync(() => analysis),
    bindings: Effect.sync(() => [...bindings.values()]),
    run: (runId) => Effect.sync(() => executions.run(runId)),

    edit: (changes, requestId) =>
      locked(
        Effect.gen(function* () {
          yield* require();
          const previous = yield* Ref.get(document);
          const result = Document.apply(previous, changes);

          if (result._tag === "Stale") {
            return yield* stale(
              result.index,
              result.cell,
              `Change ${result.index} names a state the document no longer has`,
            );
          }

          if (result._tag === "Invalid") {
            return yield* new Problems.InvalidRequestProblem({
              detail: result.message,
            });
          }

          yield* publishChanged(previous, result, requestId);

          return response(result.cells);
        }),
      ),

    configure: (baseEtag, change, requestId) =>
      locked(
        Effect.gen(function* () {
          yield* require();
          const refused = AppConfig.check(change);
          if (refused !== null) {
            return yield* refused;
          }
          const previous = yield* Ref.get(document);
          if (baseEtag !== "*" && baseEtag !== previous.appConfigEtag) {
            return yield* stale(
              0,
              null,
              "The app config has changed since it was read",
            );
          }
          const applied = Document.replace(previous, {
            cells: [...previous.cells.values()].map(Document.cellInput),
            appConfig: AppConfig.apply(previous.appConfig, change),
          });
          yield* publishChanged(previous, applied, requestId);

          return response({});
        }),
      ),

    save: ({ ifMatch, decisions = {}, requestId }) =>
      Effect.gen(function* () {
        const saving = yield* locked(
          Effect.gen(function* () {
            yield* require();
            const current = yield* Ref.get(document);

            if (ifMatch !== undefined && !ifMatch.includes(current.etag)) {
              return yield* stale(
                0,
                null,
                "The document has changed since it was read",
              );
            }

            return current;
          }),
        );

        const saved = engine.save
          ? yield* engine
              .save(saving, decisions)
              .pipe(
                Effect.catchTag("Fault", (fault) =>
                  Effect.fail(new Problems.InternalProblem({ detail: fault.message })),
                ),
              )
          : undefined;

        return yield* locked(
          Effect.gen(function* () {
            yield* require();
            const current = yield* Ref.get(document);

            const rewritten =
              saved?.cells !== undefined || saved?.appConfig !== undefined;

            if (rewritten && current.etag === saving.etag) {
              const applied = Document.replace(current, {
                cells:
                  saved.cells ?? [...current.cells.values()].map(Document.cellInput),
                appConfig: saved.appConfig,
                saved: true,
              });

              yield* publishChanged(current, applied, requestId);

              return response(applied.cells);
            }

            // The document changed while the store wrote it. The store holds what the
            // save wrote, so that revision's etag is the saved one, and the newer
            // edits stay in the document.
            const stored = rewritten
              ? Document.replace(saving, {
                  cells:
                    saved.cells ?? [...saving.cells.values()].map(Document.cellInput),
                  appConfig: saved.appConfig,
                }).state.etag
              : saving.etag;

            yield* Ref.set(document, Document.markSaved(current, stored));
            refresh(requestId);

            return response({});
          }),
        );
      }),

    start: (requestId, decisions) =>
      Effect.gen(function* () {
        const admissible = locked(
          Effect.gen(function* () {
            yield* require();

            if (deleting) {
              return yield* new Problems.ConflictProblem({
                detail: `Document ${notebookId} is being deleted`,
              });
            }

            return runtime !== null && runtime.state.status !== "ended"
              ? runtime
              : null;
          }),
        );
        const live = yield* admissible;
        yield* markUsed;

        if (live !== null) {
          return { runtime: live, started: false };
        }

        const preparation = yield* prepare(decisions);
        const ready = yield* Deferred.await(preparation.done);

        const [began] = yield* controlled(
          decide(
            Effect.gen(function* () {
              yield* require();

              // A start that shared the preparation answers with the runtime that
              // adopted it, and one that finds another runtime live leaves it unused.
              if (preparation.state.kind === "adopted") {
                return { runtime: preparation.state.runtime, started: false };
              }

              if (runtime !== null && runtime.state.status !== "ended") {
                return { runtime, started: false };
              }

              if (deleting || preparation.state.kind === "discarded") {
                return yield* new Problems.ConflictProblem({
                  detail: deleting
                    ? `Document ${notebookId} is being deleted`
                    : "Another start gave up the runtime's preparation",
                });
              }

              removeRuntime(requestId);
              const next = newRuntime();
              runtimeRequest = requestId;
              preparation.state = { kind: "adopted", runtime: next };

              if (preparing === preparation) {
                preparing = null;
              }

              prepared.set(next.id, preparation.scope);
              decided.set(next.id, preparation.decisions);
              yield* begin(next);

              return { runtime: next, started: true };
            }),
            ({ runtime: next, started }) =>
              !started
                ? Effect.void
                : Result.isSuccess(ready)
                  ? engine
                      .start(next.id, ready.success)
                      .pipe(Effect.catch((error) => faulted(next.id, error)))
                  : faulted(next.id, ready.failure),
          ),
        ).pipe(Effect.ensuring(discard(preparation)));

        return began;
      }),

    stop: (requestId) =>
      controlled(
        decide(
          Effect.gen(function* () {
            // A runtime still preparing is not public yet, so the stop cancels the
            // preparation and answers that there is no runtime.
            if (
              (runtime === null || runtime.state.status === "ended") &&
              (yield* cancelPreparation)
            ) {
              return yield* new Problems.NoRuntimeProblem({
                detail: `Document ${notebookId} has no runtime. The stop cancelled the one being prepared.`,
              });
            }

            const live = yield* requireLive();
            runtimeRequest = requestId;

            if (replacement !== null) {
              settleRuntime(replacement.runtime.id);
              replacement = null;
            }

            if (live.state.status === "stopping") {
              return { answer: live, stopping: false };
            }
            const answer: Protocol.Runtime = {
              ...live,
              state: { status: "stopping" },
            };
            setRuntime(answer);
            yield* apply(executions.cancelInputs(undefined, requestId));
            yield* closeDispatch();

            return { answer, stopping: true };
          }),
          (stopped) =>
            stopped.stopping
              ? engine
                  .stop(stopped.answer.id)
                  .pipe(Effect.catch((error) => faulted(stopped.answer.id, error)))
              : Effect.void,
        ).pipe(
          Effect.flatMap(([stopped]) =>
            stopped.stopping
              ? answered(stopped.answer)
              : Effect.succeed(stopped.answer),
          ),
        ),
      ),

    restart: (requestId) =>
      controlled(
        decide(
          Effect.gen(function* () {
            const live = yield* requireLive();

            if (live.state.status !== "ready") {
              return yield* new Problems.ConflictProblem({
                detail: `The runtime is ${live.state.status}; only a ready one restarts`,
              });
            }

            runtimeRequest = requestId;
            const next = newRuntime();
            replacement = { runtime: next, requestId };
            decided.set(next.id, decided.get(live.id));
            setRuntime({ ...live, state: { status: "stopping" } });
            yield* apply(executions.cancelInputs(undefined, requestId));
            yield* closeDispatch();

            return { live, next };
          }),
          // The replacement takes over once the old runtime has ended, and the answer
          // is the replacement as the restart reserved it, `starting`.
          ({ live }) =>
            engine.stop(live.id).pipe(Effect.catch((error) => faulted(live.id, error))),
        ),
      ).pipe(Effect.map(([{ next }]) => next)),

    runCells: (cells, requestId) =>
      locked(
        Effect.gen(function* () {
          const live = yield* requireReady();
          const current = yield* Ref.get(document);
          const cellIds: Array<Protocol.CellId> = [];

          for (const [index, requested] of cells.entries()) {
            const cell = current.cells.get(requested.id);

            if (cell === undefined) {
              return yield* stale(
                index,
                null,
                `Cell ${requested.id} is not in the document`,
              );
            }

            if (requested.etag !== undefined && requested.etag !== cell.etag) {
              return yield* stale(
                index,
                Document.cellRecord(current, cell),
                `Cell ${requested.id} has changed since it was read`,
              );
            }

            cellIds.push(cell.id);
          }

          const [first, ...rest] = cellIds;

          if (first === undefined) {
            return yield* new Problems.InvalidRequestProblem({
              detail: "A run names at least one cell",
            });
          }

          return yield* accept(
            live,
            { kind: "cells", cell_ids: [first, ...rest] },
            (runId) => ({ kind: "cells", runId, document: current, cellIds }),
            requestId,
          );
        }),
      ),

    execute: (code, requestId) =>
      locked(
        Effect.gen(function* () {
          if (!engine.execute) {
            return yield* new Problems.UnsupportedOperationProblem({
              detail: "This document's engine has no scratch execution",
            });
          }

          const live = yield* requireReady();

          return yield* accept(
            live,
            { kind: "code", code },
            (runId) => ({ kind: "code", runId, code }),
            requestId,
          );
        }),
      ),

    interrupt: (requestId) =>
      controlled(
        decide(
          Effect.gen(function* () {
            const live = yield* requireReady();
            yield* apply(executions.cancelInputs(undefined, requestId));
            const at = now();

            for (const runId of pending) {
              yield* apply(executions.finish(runId, "cancelled", null, at, elapsed()));
            }

            return live;
          }),
          // Runs accepted meanwhile wait for the control the interrupt holds, so it
          // reaches only work handed over before it.
          (live) =>
            engine.interrupt.pipe(Effect.catch((error) => faulted(live.id, error))),
        ).pipe(Effect.flatMap(([live]) => answered(live))),
      ),

    cancel: (runId, requestId) =>
      controlled(
        decide(
          Effect.gen(function* () {
            yield* require();
            const run = executions.run(runId);

            if (run === undefined) {
              return yield* new Problems.NotFoundProblem({
                detail: `Document ${notebookId} has no run ${runId}`,
              });
            }

            if (run.state.status === "completed") {
              return yield* new Problems.ConflictProblem({
                detail: `Run ${runId} has already ended`,
              });
            }

            answering.set(runId, run);
            yield* apply(executions.cancelInputs(runId, requestId));

            if (pending.has(runId)) {
              yield* apply(
                executions.finish(runId, "cancelled", null, now(), elapsed()),
              );

              return { run: answering.get(runId) ?? run, held: false };
            }

            return { run, held: true };
          }),
          (found) =>
            found.held
              ? engine
                  .cancel(found.run.id)
                  .pipe(Effect.catch((error) => faulted(found.run.runtime_id, error)))
              : Effect.void,
        ).pipe(
          // The answer is the run as the stream last published it once the backend's
          // reports are applied, so a run the backend started answers with its start
          // even if the notebook released it meanwhile, and a run answered queued never
          // starts.
          Effect.flatMap(([found]) =>
            found.held
              ? locked(
                  Effect.gen(function* () {
                    yield* absorb;

                    return answering.get(runId) ?? found.run;
                  }),
                )
              : Effect.succeed(found.run),
          ),
          Effect.ensuring(Effect.sync(() => answering.delete(runId))),
        ),
      ),

    commitBinding: (id, commit, requestId) =>
      controlled(
        decide(
          Effect.gen(function* () {
            yield* absorb;
            const live = yield* requireReady();
            return yield* RuntimeBindings.prepare(
              live.id,
              bindings.get(id),
              id,
              commit,
            );
          }),
          (before) =>
            Effect.gen(function* () {
              if (RuntimeBindings.sameValue(before.value, commit.value)) {
                return before;
              }
              const write = engine.commitBinding;
              if (!write) {
                return yield* new Problems.UnsupportedOperationProblem({
                  detail: "The engine does not accept binding commits",
                });
              }
              const value = structuredClone(commit.value);
              yield* write(id, structuredClone(value)).pipe(
                Effect.catchTag("Fault", (fault) =>
                  faulted(before.runtime_id, fault).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new Problems.InternalProblem({ detail: fault.message }),
                      ),
                    ),
                  ),
                ),
              );
              return yield* locked(
                Effect.gen(function* () {
                  yield* absorb;
                  yield* requireReady();
                  if (bindings.get(id) !== before) {
                    return yield* new Bindings.StaleBindingProblem({
                      binding: bindings.get(id) ?? null,
                    });
                  }
                  const next = { ...before, revision: before.revision + 1, value };
                  bindings.set(id, next);
                  publish("mori.binding", next, requestId);
                  yield* apply(
                    executions.update(
                      id,
                      undefined,
                      typeof value === "string" ? value : JSON.stringify(value),
                      undefined,
                      requestId,
                    ),
                  );
                  return next;
                }),
              );
            }),
        ),
      ).pipe(Effect.map(([, binding]) => binding)),
    replyInput: (inputId, value, requestId) =>
      controlled(
        decide(
          Effect.gen(function* () {
            yield* require();
            const input = executions.input(inputId);

            if (input === undefined) {
              return yield* new Problems.NotFoundProblem({
                detail: `No input ${inputId}`,
              });
            }

            if (input.status !== "pending") {
              return yield* new Problems.ConflictProblem({
                detail: `Input ${inputId} is ${input.status}`,
              });
            }

            return input;
          }),
          // The backend arranges delivery first and the input is answered once it
          // has, so the reply is accepted. A delivery whose outcome is unknown is
          // accepted too, and ends the input's run. The backend's reports wait until
          // the delivery ends, so `answered` comes before what the answer led to.
          (input) =>
            Effect.suspend(() => {
              delivering = true;

              return engine.replyInput(input.id, value);
            }).pipe(
              Effect.matchEffect({
                onSuccess: () => Effect.as(publishAnswer(input, requestId), null),
                onFailure: (error) =>
                  error._tag === "Fault"
                    ? publishAnswer(input, requestId).pipe(
                        Effect.andThen(undelivered(input, error)),
                        Effect.as(null),
                      )
                    : Effect.as(locked(delivered), error),
              }),
              Effect.ensuring(
                Effect.suspend(() => (delivering ? locked(delivered) : Effect.void)),
              ),
            ),
        ),
      ).pipe(
        Effect.flatMap(([input, refused]) =>
          refused === null
            ? Effect.succeed({ ...input, status: "answered" as const })
            : Effect.fail(refused),
        ),
      ),

    emit: (custom, requestId) =>
      locked(
        Effect.gen(function* () {
          yield* require();
          publish("custom", { type: custom.type, data: custom.data }, requestId);
        }),
      ),

    awaitRun,

    awaitRuntime: (runtimeId) =>
      Effect.suspend(() => {
        const waiter = runtimeWaiters.get(runtimeId);

        return waiter ? Deferred.await(waiter) : Effect.void;
      }),

    awaitEnded: (runtimeId) =>
      Effect.suspend(() => {
        if (closed || runtime?.id !== runtimeId || runtime.state.status === "ended") {
          return Effect.void;
        }

        let waiter = endWaiters.get(runtimeId);

        if (!waiter) {
          waiter = Deferred.makeUnsafe<void>();
          endWaiters.set(runtimeId, waiter);
        }

        return Deferred.await(waiter);
      }),

    snapshot: (scope = "notebook") => {
      const routing = { notebookId };
      const entries: Array<StreamLog.Entry> = [];

      if (scope === "notebook") {
        const state = Ref.getUnsafe(document);
        for (const cell of state.cells.values()) {
          entries.push(
            StreamLog.snapshot(
              "cell",
              { cell: Document.cellRecord(state, cell) },
              routing,
            ),
          );
        }

        entries.push(
          StreamLog.snapshot("document", { document: Document.record(state) }, routing),
        );

        if (analysis !== null) {
          entries.push(StreamLog.snapshot("analysis", { analysis }, routing));
        }

        if (syntax !== null) {
          entries.push(
            StreamLog.snapshot("mori.syntax", { "mori.syntax": syntax }, routing),
          );
        }
      }
      if (
        composite !== null &&
        composite.document_etag === Ref.getUnsafe(document).etag
      ) {
        entries.push(
          StreamLog.snapshot(
            "mori.composite",
            { "mori.composite": composite },
            routing,
          ),
        );
      }
      if (runtime !== null) {
        entries.push(StreamLog.snapshot("runtime", { runtime }, routing));
      }

      for (const attachment of attachments.values()) {
        entries.push(StreamLog.snapshot("attachment", { attachment }, routing));
      }

      if (scope === "catalog") {
        return entries;
      }

      if (links !== null && links.document_etag === Ref.getUnsafe(document).etag) {
        entries.push(
          StreamLog.snapshot("mori.links", { "mori.links": links }, routing),
        );
      }

      for (const binding of bindings.values()) {
        entries.push(
          StreamLog.snapshot("mori.binding", { "mori.binding": binding }, routing),
        );
      }

      for (const change of executions.records()) {
        if (change._tag === "Run") {
          const requestId = executions.snapshotRequest(change.run.id);
          entries.push(
            StreamLog.snapshot("run", message("run", change.run, requestId), {
              notebookId,
              runId: change.run.id,
            }),
          );
        } else if (change._tag === "Execution") {
          const runId = change.execution.run_id;
          entries.push(
            StreamLog.snapshot(
              "execution",
              message("execution", change.execution, executions.snapshotRequest(runId)),
              { notebookId, runId },
            ),
          );
        } else if (change._tag === "Item") {
          entries.push(
            StreamLog.snapshot(
              change.kind,
              message(
                change.kind,
                change.item,
                executions.snapshotRequest(change.runId),
              ),
              { notebookId, runId: change.runId },
            ),
          );
        }
      }

      for (const [runId, held] of segments) {
        for (const segment of held.values()) {
          entries.push(
            StreamLog.snapshot(
              "mori.segment",
              { "mori.segment": segment },
              { notebookId, runId },
            ),
          );
        }
      }

      return entries;
    },

    attach: (input) =>
      Effect.acquireRelease(
        locked(
          Effect.sync(() => {
            const attachment: Protocol.Attachment = {
              id: Ids.attachment(),
              notebook_id: notebookId,
              identity: input.identity ?? null,
              kind: input.kind ?? "client",
              name: input.name ? input.name : null,
              created_at: now(),
            };

            attachments.set(attachment.id, attachment);
            publish("attachment", attachment, null);

            return attachment.id;
          }),
        ),
        (id) =>
          locked(
            Effect.sync(() => {
              if (attachments.delete(id)) {
                remove("attachment", id, null);
              }
            }),
          ),
      ).pipe(Effect.andThen(markUsed)),

    markUsed,
    live: () => runtime !== null && runtime.state.status !== "ended",

    reserveDeletion: () =>
      Effect.suspend(() => {
        if (runtime !== null && runtime.state.status !== "ended") {
          return Effect.fail(
            new Problems.ConflictProblem({ detail: "The document has a runtime" }),
          );
        }

        if (deleting) {
          return Effect.fail(
            new Problems.ConflictProblem({ detail: "The document is being deleted" }),
          );
        }

        deleting = true;

        return Effect.void;
      }),

    releaseDeletion: () => {
      deleting = false;
    },

    dispose: (requestId) =>
      Effect.gen(function* () {
        if (closed) {
          return;
        }
        yield* apply(executions.interrupt(null, now(), elapsed()));
        yield* apply(executions.clear());

        for (const id of attachments.keys()) {
          remove("attachment", id, null);
        }
        attachments.clear();
        removeRuntime(requestId);

        if (replacement !== null) {
          settleRuntime(replacement.runtime.id);
        }
        replacement = null;
        launching = null;
        closed = true;

        for (const id of runtimeWaiters.keys()) {
          settleRuntime(id);
        }

        for (const id of endWaiters.keys()) {
          settleEnded(id);
        }

        for (const id of runWaiters.keys()) {
          settleRun(id, undefined);
        }
        yield* closeRunner();
      }),
  };

  return handle;
});
