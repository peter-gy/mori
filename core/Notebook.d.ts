import type { Context } from "effect";
import { Duration, Effect, Scope, Semaphore } from "effect";
import * as Bindings from "../protocol/extensions/bindings.js";
import type * as Config from "../protocol/extensions/config.js";
import type * as Relations from "../protocol/extensions/relations.js";
import * as Backend from "./Backend.js";
import * as Document from "./Document.js";
import type * as Value from "./Value.js";
import type * as ResultsProtocol from "../protocol/extensions/results.js";
import type * as Trials from "../protocol/extensions/cells.js";
import type * as Values from "../protocol/extensions/values.js";
import * as Engine from "./internal/engine.js";
import { Problems } from "./Protocol.js";
import type * as Protocol from "./Protocol.js";
import * as Records from "./Records.js";
/** The notebook is gone, or it has no runtime. */
export type Absent = Problems.NotFoundProblem | Problems.NoRuntimeProblem;
/** The notebook has no runtime, or one that is not ready. */
export type Unready = Absent | Problems.ConflictProblem;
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
    readonly queryRelation: (executionId: Protocol.ExecutionId, revision: string, query: Relations.Query) => Effect.Effect<Relations.Result, Problems.InvalidRequestProblem | Problems.NotFoundProblem | Problems.UnsupportedOperationProblem | Problems.InternalProblem | Relations.StaleRelationProblem>;
    /**
     * Writes the selected rows of the current relation revision in a format its
     * descriptor lists. A query that would not select these rows any more fails with
     * `ConflictProblem`.
     */
    readonly exportRelation: (executionId: Protocol.ExecutionId, revision: string, format: Relations.ExportFormat, selection: Relations.ExportSelection, destination: string) => Effect.Effect<void, Effect.Error<ReturnType<Interface["queryRelation"]>> | Problems.ConflictProblem>;
    /** Applies a revision-checked value to a binding owned by the ready runtime. */
    readonly commitBinding: (id: string, commit: Bindings.Commit, requestId: string | null) => Effect.Effect<Bindings.Binding, Unready | Problems.InvalidRequestProblem | Problems.UnsupportedOperationProblem | Problems.InternalProblem | Bindings.StaleBindingProblem>;
    /**
     * Runs `read` against the table the execution displays at `revision`.
     *
     * The revision is checked under the notebook lock before `read` starts and again
     * once it returns, so a reply never describes rows the execution replaced meanwhile.
     * A changed revision fails with `StaleRelationProblem`, and an execution without a
     * table, or a `read` that answers null, with `NotFoundProblem`.
     */
    readonly relation: <A, E>(executionId: Protocol.ExecutionId, revision: string, read: (relation: Relations.Descriptor) => Effect.Effect<A | null, E>) => Effect.Effect<A, E | Problems.NotFoundProblem | Problems.UnsupportedOperationProblem | Problems.InternalProblem | Relations.StaleRelationProblem>;
    /**
     * Calls `f` with a service the engine offers to host features under `key`, as one
     * backend command.
     *
     * Answers `UnsupportedOperationProblem` when the engine offers no such service,
     * and `InternalProblem` when the engine was released or `f` dies or throws.
     */
    readonly use: <I, S, A, E>(key: Context.Key<I, S>, f: (service: S) => Effect.Effect<A, E>) => Effect.Effect<A, E | Problems.UnsupportedOperationProblem | Problems.InternalProblem>;
    /** Reads the full text identified by an output preview. */
    readonly readOutput: (id: string, revision: string) => Effect.Effect<string, Problems.NotFoundProblem>;
    /** Reads bytes while the name holds the requested revision. */
    readonly readValue: (name: string, revision: Protocol.Revision, accept?: string) => Effect.Effect<Value.Capture, Problems.NotFoundProblem | Problems.NoRuntimeProblem | Problems.UnsupportedOperationProblem | Values.StaleRevisionProblem | Values.NotAcceptableProblem>;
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
    readonly edit: (changes: ReadonlyArray<Protocol.Change>, requestId: string | null) => Effect.Effect<Protocol.EditResponse, Problems.NotFoundProblem | Problems.InvalidRequestProblem | Problems.PreconditionFailedProblem>;
    /**
     * Sets and removes top-level app config keys if the app config is still the one
     * `baseEtag` names, and publishes the document.
     *
     * `mori.canvas` and `mori.guide` must match their schemas.
     */
    readonly configure: (baseEtag: string, change: Config.Change, requestId: string | null) => Effect.Effect<Protocol.EditResponse, Problems.NotFoundProblem | Problems.InvalidRequestProblem | Problems.PreconditionFailedProblem>;
    /**
     * Writes the document to the store, or records it as saved without a store.
     *
     * `ifMatch` lists document etags the client accepts.
     */
    readonly save: (options: {
        readonly ifMatch?: ReadonlyArray<string> | undefined;
        readonly decisions?: Readonly<Record<string, string>> | undefined;
        readonly requestId: string | null;
    }) => Effect.Effect<Protocol.EditResponse, Problems.NotFoundProblem | Problems.PreconditionFailedProblem | Problems.DecisionRequiredProblem | Problems.InternalProblem>;
    /**
     * Starts a runtime unless one is live. `started` says whether this call started it.
     *
     * `decisions` reach the backend's `start` unchanged. A notebook being deleted
     * refuses to start.
     */
    readonly start: (requestId: string | null, decisions?: Readonly<Record<string, string>>) => Effect.Effect<{
        readonly runtime: Protocol.Runtime;
        readonly started: boolean;
    }, Problems.NotFoundProblem | Problems.ConflictProblem | Problems.DecisionRequiredProblem>;
    /**
     * Stops the live runtime, which ends once the backend reports it stopped, and answers
     * with the runtime as the stream last published it when the backend's `stop` returned.
     *
     * Queued runs are cancelled at once, and none is handed to the backend afterwards.
     * With no live runtime but a start's preparation under way, it cancels the
     * preparation, whose starts answer `conflict`, and answers `no-runtime`. A replacement
     * that still prepares ends `stopped` at once, and the backend is never asked to start
     * it. In both cases the backend's `prepare` is interrupted and its scope closes.
     */
    readonly stop: (requestId: string | null) => Effect.Effect<Protocol.Runtime, Absent>;
    /**
     * Stops a ready runtime and answers with its replacement, `starting`.
     *
     * The replacement prepares once the runtime has ended, and starts once the backend's
     * `stop` has returned too, so no backend command of one runtime overlaps one of the
     * other. Queued runs are cancelled at once, as for {@link Interface.stop}.
     */
    readonly restart: (requestId: string | null) => Effect.Effect<Protocol.Runtime, Unready>;
    /**
     * Tries `code` in a cell, and edits the document and runs the cell once it fits.
     *
     * Code that does not compile, that fails, or that would keep another cell from running
     * changes nothing. A later try of the same cell stops this one, and so does anyone who
     * waits long for the runtime. Runs that earlier tries started make room for this one,
     * and what it interrupted runs again.
     */
    readonly tryCell: (cellId: Protocol.CellId, attempt: Trials.Try, requestId: string | null) => Effect.Effect<Trials.Tried, Unready | Problems.InvalidRequestProblem | Problems.PreconditionFailedProblem | Problems.InternalProblem>;
    /**
     * Tries a cell without changing the document, as a composite does with a cell of its
     * own. An edit that writes the cell and a run of it take over what the trial did.
     */
    readonly rehearse: (cell: Protocol.CellInput, admit: Effect.Effect<void>) => Effect.Effect<Backend.Rehearsed, Unready | Problems.InvalidRequestProblem | Problems.InternalProblem>;
    /**
     * Finds the value of a binding that gives a result, once the runs so far are done. A
     * later question stops it, and so does anyone who waits long for the runtime.
     */
    readonly solve: (question: ResultsProtocol.Solve) => Effect.Effect<ResultsProtocol.Solved, Unready | Problems.UnsupportedOperationProblem | Problems.PreconditionFailedProblem | Problems.InternalProblem>;
    /** Queues a run of the requested cells. A stale cell etag is a precondition failure. */
    readonly runCells: (cells: ReadonlyArray<{
        readonly id: Protocol.CellId;
        readonly etag?: string | undefined;
    }>, requestId: string | null) => Effect.Effect<Protocol.Run, Unready | Problems.InvalidRequestProblem | Problems.PreconditionFailedProblem>;
    /** Queues scratch code on the runtime. */
    readonly execute: (code: string, requestId: string | null) => Effect.Effect<Protocol.Run, Unready | Problems.UnsupportedOperationProblem>;
    /** Ends queued runs and interrupts active work, keeping the runtime alive. */
    readonly interrupt: (requestId: string | null) => Effect.Effect<Protocol.Runtime, Unready>;
    /**
     * Cancels one queued or running run, and answers with the run as the stream last
     * published it once the cancellation took effect.
     *
     * A run still in the notebook's queue answers completed `cancelled`. A run the
     * backend holds answers with every report the backend made before its cancellation
     * returned applied, so a run that answers queued never starts, and one the notebook
     * released meanwhile answers with its last state.
     */
    readonly cancel: (runId: string, requestId: string | null) => Effect.Effect<Protocol.Run, Problems.NotFoundProblem | Problems.ConflictProblem>;
    /** Delivers the answer to a pending input and publishes it `answered`. */
    readonly replyInput: (inputId: string, value: string, requestId: string | null) => Effect.Effect<Protocol.Input, Problems.NotFoundProblem | Problems.ConflictProblem>;
    /** Publishes a custom event on the notebook stream. */
    readonly emit: (custom: {
        readonly type: string;
        readonly data: Protocol.Json;
    }, requestId: string | null) => Effect.Effect<void, Problems.NotFoundProblem>;
    /** Waits for a run to complete, returning it completed, or undefined if it is gone. */
    readonly awaitRun: (runId: string) => Effect.Effect<Protocol.Run | undefined>;
    /** Waits until a runtime is ready, has ended, or was dropped before it started. */
    readonly awaitRuntime: (runtimeId: string) => Effect.Effect<void>;
    /** Waits until a runtime has ended or left the notebook. */
    readonly awaitEnded: (runtimeId: string) => Effect.Effect<void>;
}
/**
 * The parts of a notebook its host drives.
 *
 * A change to the notebook holds {@link Handle.lock}, and so does opening its stream, so
 * a reader never sees half a change. A lock is held for one notebook at a time, by code
 * that waits for nothing else meanwhile. A command that also takes the notebook's
 * control takes that first.
 */
export interface Handle extends Interface {
    /** The lock every change to the notebook takes. */
    readonly lock: Semaphore.Semaphore;
    /** The notebook's stream, which its host adds the notebook's own record to. */
    readonly records: Records.Records;
    /**
     * The operations that need something of the engine, each with whether it has it. A
     * notebook lists none its engine cannot serve.
     */
    readonly serves: Engine.Engine["serves"];
    /** The services the engine offers to host features. */
    readonly services: Context.Context<never>;
    /** Adds an attachment for the scope's lifetime, taking the lock itself. */
    readonly attach: (input: AttachmentInput) => Effect.Effect<void, never, Scope.Scope>;
    /**
     * Publishes that the store no longer holds the revision the document names as saved, as
     * when another program changed its file, so clients offer to save it. Runs under the
     * lock.
     */
    readonly doubtSaved: () => Effect.Effect<void>;
    /** Lets a backend begin work deferred until a client uses the notebook. */
    readonly markUsed: Effect.Effect<void>;
    /**
     * Marks the notebook as being deleted, so it refuses to start a runtime. Runs under
     * the lock.
     *
     * Fails with a conflict while a runtime is live or another deletion holds it, and
     * with `NotFoundProblem` once the notebook is gone.
     */
    readonly reserveDeletion: () => Effect.Effect<void, Problems.NotFoundProblem | Problems.ConflictProblem>;
    /** Lets the notebook start runtimes again after a deletion failed. */
    readonly releaseDeletion: () => void;
    /**
     * Removes the notebook's state, children first, before the host removes the notebook.
     * Runs under the lock.
     */
    readonly dispose: (requestId: string | null) => Effect.Effect<void>;
}
/** How a notebook is created. */
export interface Options {
    readonly document: Document.State;
    readonly backend: Backend.Make;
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
    /** What the notebook's stream keeps for replay and for slow readers. */
    readonly stream?: Records.Options | undefined;
}
/**
 * Creates a notebook and its backend in the current scope.
 *
 * Closing the scope stops the notebook's fibers and releases the backend. The host
 * calls {@link Handle.dispose} first to publish removals.
 */
export declare const make: (options: Options) => Effect.Effect<Handle, Backend.BackendError, Scope.Scope>;
