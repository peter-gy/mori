/**
 * The engine behind a notebook: what runs its cells and what it reports back.
 *
 * A host gives each notebook a {@link Backend} built by a {@link Make} function. The
 * notebook owns the protocol state and calls the backend's commands. Commands return
 * without waiting for the work they start, and the backend describes what happens
 * through {@link Context.report}, so a backend can be a kernel process, a database
 * connection, or an in-memory interpreter.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Backend from "mori/core/Backend";
 * import * as Ids from "mori/core/Ids";
 *
 * const make: Backend.Make = ({ report }) =>
 *   Effect.succeed({
 *     prepare: () => Effect.void,
 *     start: (runtimeId) => report(Backend.Event.Running({ runtimeId })),
 *     stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
 *     runCells: ({ runId, document, cellIds }) =>
 *       Effect.gen(function* () {
 *         const planned = cellIds.map((cellId) => ({
 *           id: Ids.execution(),
 *           cellId,
 *           codeFingerprint: document.cells.get(cellId)!.code_fingerprint,
 *         }));
 *         yield* report(Backend.Event.Planned({ runId, executions: planned }));
 *         for (const { id } of planned) {
 *           yield* report(Backend.Event.Started({ executionId: id }));
 *           yield* report(
 *             Backend.Event.Completed({ executionId: id, outcome: { kind: "succeeded" } }),
 *           );
 *         }
 *         yield* report(Backend.Event.RunDone({ runId, outcome: "succeeded" }));
 *       }),
 *     cancel: () => Effect.void,
 *     interrupt: Effect.void,
 *     forget: () => Effect.void,
 *   });
 * ```
 *
 * @module
 */
import type { Declaration } from "../protocol/extensions/bindings.js";
import type * as Results from "../protocol/extensions/results.js";
import type * as Relations from "../protocol/extensions/relations.js";
import type * as Syntax from "../protocol/extensions/syntax.js";
import type { ReadResult } from "./Value.js";
import { Data, Schema } from "effect";
import type { Context as Services, Effect, Scope } from "effect";
import type * as Document from "./Document.js";
import type * as Protocol from "./Protocol.js";
declare const BackendError_base: Schema.Class<BackendError, Schema.TaggedStruct<"@mori/core/BackendError", {
    readonly message: Schema.String;
}>, import("effect/Cause").YieldableError>;
/** A backend failure that is not the client's to resolve. */
export declare class BackendError extends BackendError_base {
}
/** A cell execution the runtime scheduled, reported before any of the run's executions starts. */
export interface PlannedExecution {
    /** Minted by the backend, usually with `Ids.execution()`. */
    readonly id: Protocol.ExecutionId;
    /** The cell, or null for scratch code. */
    readonly cellId: Protocol.CellId | null;
    /** The fingerprint of the source submitted for this execution. */
    readonly codeFingerprint: Protocol.CodeFingerprint;
    /** The execution whose code was running when this one was scheduled. */
    readonly causedById?: Protocol.ExecutionId | null | undefined;
}
/**
 * What changed a value: a run, whose own request the change belongs to, or a request that
 * is no run, such as a commit. A report leaves it out when nobody asked for the change, as
 * for a new sample of a link.
 */
export type Cause = {
    readonly runId: Protocol.RunId;
} | {
    readonly requestId: string | null;
};
/**
 * What a backend reports about its runtimes and runs. The cells belong to the host, so no
 * report changes them.
 *
 * Runtime reports name the runtime they concern, so a report about a runtime the
 * notebook has replaced is ignored. Reports about unknown executions are ignored too.
 */
export type Event = Data.TaggedEnum<{
    /** Replaces the link status and samples for a document revision. */
    Links: {
        readonly links: Protocol.Links;
    };
    /**
     * Adds or replaces one segment of a run, which the notebook publishes on the run's
     * stream and removes when it releases the run. A segment of a run the notebook no
     * longer holds is dropped.
     */
    Segment: {
        readonly segment: Protocol.Segment;
    };
    /** The runtime is still launching, with an optional status line. */
    Starting: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly message?: string | null | undefined;
    };
    /** The runtime can execute code. */
    Running: {
        readonly runtimeId: Protocol.RuntimeId;
        /** Writable values and defaults for this runtime, declared when it first becomes ready. */
        readonly bindings?: ReadonlyArray<Declaration> | undefined;
        /** The engine version clients show as `marimo_version`. */
        readonly version?: string | null | undefined;
    };
    /** The runtime stopped because the host asked it to. */
    Stopped: {
        readonly runtimeId: Protocol.RuntimeId;
    };
    /** The runtime failed to start or exited on its own. */
    Exited: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly reason?: string | null | undefined;
    };
    /**
     * The ready runtime lost every value it held while the backend can go on, as when an
     * engine terminated a worker that ignored an interrupt.
     *
     * The notebook ends the runtime `failed` with `reason` and starts a replacement under
     * a new id, as a restart does, so no result of the lost runtime reads current. The
     * backend has released what the runtime held by then, and receives `start` for the
     * replacement without a `stop`. A report for a runtime that is not ready is dropped.
     */
    Reset: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly reason: string;
    };
    /**
     * The runtime read a revision of the document with what only it knows, such as the type
     * of a value it imported, and answers every cell as {@link Backend.analyze} does.
     *
     * Report it before the executions whose outcome it explains. The notebook publishes it
     * in place of any analysis that began earlier. When the document changed since, or once
     * the runtime ended, it asks for a new analysis instead. A report for a runtime that is
     * no longer live is dropped.
     */
    Analyzed: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly documentEtag: Protocol.Etag;
        readonly cells: Readonly<Record<string, Protocol.CellAnalysis>>;
    };
    /**
     * The runtime started a run of its own, as when a value it watches changed. A run a
     * runtime that is no longer live scheduled is dropped.
     */
    Scheduled: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly runId: Protocol.RunId;
        readonly origin: {
            readonly kind: "runtime";
        } | {
            readonly kind: "code";
            readonly code: string;
        };
    };
    /**
     * The run's executions, published `queued`.
     *
     * The previous execution gives up its variable bindings before the new one appears.
     * Its display stays available until a successor completes.
     */
    Planned: {
        readonly runId: Protocol.RunId;
        readonly executions: ReadonlyArray<PlannedExecution>;
    };
    /**
     * An execution turned out to be scheduled while another execution of its run was
     * running, as a backend that plans executions before its engine evaluates them
     * learns.
     *
     * Sets the execution's `caused_by_id` while it has none and has not completed.
     */
    Caused: {
        readonly executionId: Protocol.ExecutionId;
        readonly causedById: Protocol.ExecutionId;
    };
    /**
     * An execution began evaluating code.
     *
     * `at` is when it began, for a backend that reports it later, as one mirroring
     * another host does. The notebook stamps the time it applies the report otherwise.
     */
    Started: {
        readonly executionId: Protocol.ExecutionId;
        readonly at?: Protocol.Timestamp | undefined;
    };
    /**
     * An execution ended.
     *
     * `dependsOn` records the variable revisions its result is valid against. When it
     * is omitted, the notebook records the current revision of each name the latest
     * analysis says the cell reads.
     */
    Completed: {
        readonly executionId: Protocol.ExecutionId;
        readonly outcome: Protocol.ExecutionOutcome;
        readonly dependsOn?: Readonly<Record<string, Protocol.Revision | null>> | undefined;
        /** When it ended, as for {@link Event.Started}. */
        readonly at?: Protocol.Timestamp | undefined;
    };
    /** Replaces the execution's output. Null media and an absent relation clear it. */
    OutputDisplayed: {
        readonly executionId: Protocol.ExecutionId;
        /** The base output for clients that render media. Defaults to null. */
        readonly media?: Protocol.Media | null | undefined;
        /**
         * The immutable table to query at this output revision.
         *
         * Its `export` defaults to Parquet when the engine has `exportRelation`. An engine
         * that writes other formats of a table, or none, lists those, and is asked for no
         * others.
         */
        readonly relation?: Relations.Descriptor | undefined;
    };
    /** Appends a console entry, or replaces the entry with the same `id`. */
    ConsoleAppended: {
        readonly executionId: Protocol.ExecutionId;
        readonly content: Protocol.ConsoleContent;
        readonly id?: Protocol.ItemId | undefined;
    };
    /** Removes the execution's console entries. */
    ConsoleCleared: {
        readonly executionId: Protocol.ExecutionId;
    };
    /**
     * A cell execution bound a name. Report it before the execution completes.
     *
     * `revision` names the value's revision when the execution carried forward the value
     * of an earlier execution, as a Python cell that imports a module again does. The
     * binding starts at the execution's own revision, update 0, otherwise.
     */
    VariableBound: {
        readonly executionId: Protocol.ExecutionId;
        readonly name: string;
        readonly type?: string | null | undefined;
        readonly preview?: string | null | undefined;
        readonly revision?: Protocol.Revision | undefined;
    };
    /**
     * The value bound to `name` changed without binding it again.
     *
     * The revision's `update` advances, which outdates results that read the value.
     * `exemptCell` names the cell whose own code made the update, whose result stays
     * current when it held the previous revision. A report for a runtime that is no
     * longer live is dropped.
     */
    VariableUpdated: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly name: string;
        readonly type?: string | null | undefined;
        readonly preview?: string | null | undefined;
        readonly exemptCell?: Protocol.CellId | undefined;
        readonly cause?: Cause | undefined;
    };
    /**
     * The completed execution's own code updated `name` after it completed, so its
     * `depends_on` entry for `name` advances to the variable's revision.
     *
     * It is `exemptCell` for a backend that learns which cell made an update only once
     * the update was reported, as a host republishing that cell's completion tells it.
     * The entry advances only from the revision just before the variable's, so a result
     * that had already missed another update stays outdated. A report for a runtime
     * that is no longer live is dropped.
     */
    Advanced: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly executionId: Protocol.ExecutionId;
        readonly name: string;
    };
    /** The name left the namespace. A report for a runtime that is no longer live is dropped. */
    VariableUnbound: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly name: string;
        readonly cause?: Cause | undefined;
    };
    /**
     * A live value the runtime declared when it became ready left it, as when its cell was
     * deleted or ran with code that declares no live value.
     *
     * The notebook withdraws the binding, so a later commit to it finds none. A report for
     * a runtime that is no longer live is dropped.
     */
    BindingRemoved: {
        readonly runtimeId: Protocol.RuntimeId;
        readonly id: string;
        readonly cause?: Cause | undefined;
    };
    /** A running execution asked for a line of text. */
    InputRequested: {
        readonly executionId: Protocol.ExecutionId;
        readonly prompt: string;
        readonly password?: boolean | undefined;
        readonly id?: Protocol.ItemId | undefined;
    };
    /**
     * The run's cycle ended and will schedule nothing more.
     *
     * Exactly one follows every run the backend accepted, however its work ended, since
     * the notebook hands over no other run before it. `Runner` makes that promise.
     *
     * Unfinished executions complete `cancelled` first. `message` says why the cycle
     * failed when no execution's error does.
     */
    RunDone: {
        readonly runId: Protocol.RunId;
        readonly outcome: "succeeded" | "failed" | "cancelled";
        readonly message?: string | null | undefined;
    };
}>;
/** Constructors and matchers for {@link Event}. */
export declare const Event: Data.TaggedEnum.Constructor<{
    readonly _tag: "Running";
    readonly runtimeId: Protocol.RuntimeId;
    readonly bindings?: readonly Declaration[] | undefined;
    readonly version?: string | null | undefined | undefined;
} | {
    readonly _tag: "Completed";
    readonly executionId: Protocol.ExecutionId;
    readonly outcome: Protocol.ExecutionOutcome;
    readonly dependsOn?: Readonly<Record<string, {
        readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
        readonly update: number;
    } | null>> | undefined;
    readonly at?: (string & import("effect/Brand").Brand<"Timestamp">) | undefined;
} | {
    readonly _tag: "Links";
    readonly links: Protocol.Links;
} | {
    readonly _tag: "Segment";
    readonly segment: Protocol.Segment;
} | {
    readonly _tag: "Starting";
    readonly runtimeId: Protocol.RuntimeId;
    readonly message?: string | null | undefined | undefined;
} | {
    readonly _tag: "Stopped";
    readonly runtimeId: Protocol.RuntimeId;
} | {
    readonly _tag: "Exited";
    readonly runtimeId: Protocol.RuntimeId;
    readonly reason?: string | null | undefined | undefined;
} | {
    readonly _tag: "Reset";
    readonly runtimeId: Protocol.RuntimeId;
    readonly reason: string;
} | {
    readonly _tag: "Analyzed";
    readonly runtimeId: Protocol.RuntimeId;
    readonly documentEtag: Protocol.Etag;
    readonly cells: Readonly<Record<string, Protocol.CellAnalysis>>;
} | {
    readonly _tag: "Scheduled";
    readonly runtimeId: Protocol.RuntimeId;
    readonly runId: Protocol.RunId;
    readonly origin: {
        readonly kind: "runtime";
    } | {
        readonly kind: "code";
        readonly code: string;
    };
} | {
    readonly _tag: "Planned";
    readonly runId: Protocol.RunId;
    readonly executions: ReadonlyArray<PlannedExecution>;
} | {
    readonly _tag: "Caused";
    readonly executionId: Protocol.ExecutionId;
    readonly causedById: Protocol.ExecutionId;
} | {
    readonly _tag: "Started";
    readonly executionId: Protocol.ExecutionId;
    readonly at?: (string & import("effect/Brand").Brand<"Timestamp">) | undefined;
} | {
    readonly _tag: "OutputDisplayed";
    readonly executionId: Protocol.ExecutionId;
    readonly media?: {
        readonly mimetype: string;
        readonly data: string;
    } | null | undefined;
    readonly relation?: {
        readonly revision: string & import("effect/Brand").Brand<"MoriRelationRevision">;
        readonly columns: readonly {
            readonly name: string;
            readonly type: string;
        }[];
        readonly rows: number;
        readonly truncated?: true;
        readonly since_run?: "changed" | "may-have-changed";
        readonly export?: readonly ("parquet" | "sql")[];
    } | undefined;
} | {
    readonly _tag: "ConsoleAppended";
    readonly executionId: Protocol.ExecutionId;
    readonly content: Protocol.ConsoleContent;
    readonly id?: (string & import("effect/Brand").Brand<"ItemId">) | undefined;
} | {
    readonly _tag: "ConsoleCleared";
    readonly executionId: Protocol.ExecutionId;
} | {
    readonly _tag: "VariableBound";
    readonly executionId: Protocol.ExecutionId;
    readonly name: string;
    readonly type?: string | null | undefined | undefined;
    readonly preview?: string | null | undefined | undefined;
    readonly revision?: {
        readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
        readonly update: number;
    } | undefined;
} | {
    readonly _tag: "VariableUpdated";
    readonly runtimeId: Protocol.RuntimeId;
    readonly name: string;
    readonly type?: string | null | undefined | undefined;
    readonly preview?: string | null | undefined | undefined;
    readonly exemptCell?: (string & import("effect/Brand").Brand<"CellId">) | undefined;
    readonly cause?: Cause | undefined;
} | {
    readonly _tag: "Advanced";
    readonly runtimeId: Protocol.RuntimeId;
    readonly executionId: Protocol.ExecutionId;
    readonly name: string;
} | {
    readonly _tag: "VariableUnbound";
    readonly runtimeId: Protocol.RuntimeId;
    readonly name: string;
    readonly cause?: Cause | undefined;
} | {
    readonly _tag: "BindingRemoved";
    readonly runtimeId: Protocol.RuntimeId;
    readonly id: string;
    readonly cause?: Cause | undefined;
} | {
    readonly _tag: "InputRequested";
    readonly executionId: Protocol.ExecutionId;
    readonly prompt: string;
    readonly password?: boolean | undefined | undefined;
    readonly id?: (string & import("effect/Brand").Brand<"ItemId">) | undefined;
} | {
    readonly _tag: "RunDone";
    readonly runId: Protocol.RunId;
    readonly outcome: "succeeded" | "failed" | "cancelled";
    readonly message?: string | null | undefined | undefined;
}>;
/** What a backend's parser finds in one cell's code. */
export interface Described extends Omit<Syntax.Description, "engine"> {
    /** The engine the cell names. Defaults to the one that runs every cell. */
    readonly engine?: string | null;
}
/** A run handed to the backend, one at a time in acceptance order. */
export interface CellRun {
    readonly runId: Protocol.RunId;
    /** The document as it was when the run was accepted. */
    readonly document: Document.State;
    /** The requested cells. Execution settings decide which dependents run too. */
    readonly cellIds: ReadonlyArray<Protocol.CellId>;
}
/** Scratch code handed to the backend, in the same queue as cell runs. */
export interface CodeRun {
    readonly runId: Protocol.RunId;
    readonly code: string;
}
/** Code for one cell that a client typed, tried before the document has it. */
export interface Rehearsal {
    /** The document as it would be with the code. */
    readonly document: Document.State;
    readonly cellId: Protocol.CellId;
    /**
     * Runs once the code is known to fit the document, before it is tried. The notebook then
     * ends work that has to make room.
     */
    readonly admit: Effect.Effect<void>;
}
/** What came of a {@link Rehearsal}. */
export type Rehearsed = Data.TaggedEnum<{
    /**
     * The code cannot run, or it ran and failed. `cellId` names the cell with the error,
     * which is another one when that cell ran until now and could no longer do so.
     */
    Refused: {
        readonly cellId: Protocol.CellId;
        readonly error: Protocol.CellAnalysis["diagnostics"][number];
    };
    /** Someone ended the trial. */
    Stopped: Readonly<Record<never, never>>;
    /**
     * The code fits. A run of the cell in the same document that comes next takes over what
     * the trial did. `drop` takes it back when no such run follows.
     */
    Fits: {
        readonly drop: Effect.Effect<void>;
    };
}>;
/** Constructors and matchers for {@link Rehearsed}. */
export declare const Rehearsed: Data.TaggedEnum.Constructor<{
    readonly _tag: "Stopped";
} | {
    readonly _tag: "Refused";
    readonly cellId: Protocol.CellId;
    readonly error: Protocol.CellAnalysis["diagnostics"][number];
} | {
    readonly _tag: "Fits";
    readonly drop: Effect.Effect<void>;
}>;
/** A result to find the input for. */
export interface Question {
    readonly document: Document.State;
    readonly cellId: Protocol.CellId;
    /** The number that is meant, or null for the first one shown. */
    readonly place: Results.Place | null;
    readonly target: number;
    /** How far from the target will do, or null for what the result shows. */
    readonly within: number | null;
    /** How long the search may take, in milliseconds. */
    readonly patience: number;
    /** The binding to move, or null when just one leads to the result. */
    readonly input: string | null;
}
/** Content a save hands back for the notebook to adopt. */
export type Saved = {
    /** The store wrote the revision in another form, such as formatted code. */
    readonly kind: "rewritten";
    /** Defaults to the cells that were saved. */
    readonly cells?: ReadonlyArray<Protocol.CellInput> | undefined;
    /** Defaults to the app config that was saved. */
    readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
} | {
    /** The store wrote nothing, and holds this content of another program. */
    readonly kind: "reloaded";
    readonly cells: ReadonlyArray<Protocol.CellInput>;
    /** Defaults to the app config of the revision that was to be saved. */
    readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
    /**
     * Runs as the notebook adopts the content, which is when the store may take it as
     * what the next save builds on. The notebook does not adopt it when the document
     * changed during the save, and that save fails with `PreconditionFailedProblem`.
     */
    readonly adopted: Effect.Effect<void>;
};
/**
 * The commands a notebook sends to its engine.
 *
 * A runtime starts in two steps. {@link Backend.prepare} acquires what the runtime
 * needs before anything is public, and may ask the client for decisions. The notebook
 * then publishes the runtime `starting` and hands the preparation to
 * {@link Backend.start}, which adopts it. `Prepared` is what one preparation hands to
 * its start.
 *
 * The notebook sends `start`, `stop`, `interrupt`, `cancel`, `replyInput`, and each run
 * it hands over one at a time, never two at once, and a restart's replacement starts
 * only after every call of the old runtime returned. It makes no call while holding its
 * lock, so a backend that waits on its engine delays only its own notebook, and
 * may call its host about other notebooks. It sends `forget` in release order from a
 * fiber of its own, and `analyze` and `save` may come at any time.
 *
 * A command waits for the one before it. So a backend never waits, inside a command,
 * for a command of its own notebook, whether it asks for it directly or through
 * commands of other notebooks: the notebooks whose commands wait on each other's form
 * no cycle. A composite's coordinator waits on its children's commands, and their
 * backends wait on no notebook's. A report, or another call that only appends records,
 * takes no notebook's control.
 *
 * Every command it decides reaches the backend once, though the client that asked for
 * it goes away, and the backend answers each command once it has taken the work, since
 * the notebook waits for it before the next command.
 */
export interface Backend<Prepared = void> {
    /**
     * Reads an execution's retained table at the supplied revision, or returns null
     * if the table is unavailable. Within an execution, a revision always identifies
     * the same rows and columns.
     *
     * Calls can overlap other backend work and are interrupted when the reader cancels.
     * Release the table with the run in {@link Backend.forget}.
     */
    readonly queryRelation?: ((executionId: Protocol.ExecutionId, revision: string, query: Relations.Query) => Effect.Effect<Relations.Result | null, BackendError>) | undefined;
    /**
     * Writes the selected relation to a caller-owned path, in a format that its
     * descriptor lists: a complete Parquet file, or the SQL that selects the rows from
     * their source again. Return false when the revision is unavailable, and fail with
     * `ConflictProblem` when that query would not select these rows any more. Cancellation
     * must stop writing before returning control so the caller can release the destination.
     */
    readonly exportRelation?: ((executionId: Protocol.ExecutionId, revision: string, format: Relations.ExportFormat, selection: Relations.ExportSelection, destination: string) => Effect.Effect<boolean, BackendError | Protocol.Problems.ConflictProblem>) | undefined;
    /**
     * Services the engine offers to host features, such as a SQL catalog reader.
     *
     * A feature's handlers reach them through `Notebook.Interface.use`, which calls them
     * like any other backend command, and a feature's notebook operations are listed
     * for this notebook only when these services serve them. Defaults to none.
     */
    readonly services?: Services.Context<never> | undefined;
    /**
     * Applies a value to the named live binding for the request `requestId`, or null for
     * one without a key. A successful return acknowledges the
     * mutation. An InvalidRequestProblem leaves the previous value intact, and a
     * NotFoundProblem says that the live value left the runtime, which the backend also
     * reports as {@link Event.BindingRemoved}. Core advances the binding's revision. A
     * backend that changes a bound variable of the same name reports it as
     * {@link Event.VariableUpdated} before it returns, since only it knows whether the
     * name was bound as the value arrived. A backend owns dependent scheduling, and passes
     * the request on to what it reports and schedules for the value.
     */
    readonly commitBinding?: ((id: string, value: Protocol.Json, requestId: string | null) => Effect.Effect<void, Protocol.Problems.InvalidRequestProblem | Protocol.Problems.NotFoundProblem>) | undefined;
    /**
     * Samples a binding while it holds the requested revision, and answers null once it holds
     * another. A value that has no form outside its engine is answered with the reason. Only
     * an engine that could not look at the value fails.
     */
    readonly readValue?: ((name: string, revision: Protocol.Revision, accept?: string) => Effect.Effect<ReadResult | null, BackendError>) | undefined;
    /**
     * Acquires what a runtime needs, in the scope the notebook gives it, before the
     * runtime is published.
     *
     * `decisions` are the choices the client sent with `runtime.start`, keyed by the
     * decision ids of an earlier `DecisionRequiredProblem`, and undefined when it sent
     * none. A restart's replacement prepares with the decisions the runtime it replaces
     * started with. Fail with `DecisionRequiredProblem` to ask the client, which answers
     * `runtime.start` with it and publishes nothing, or with a `BackendError`, which
     * publishes the runtime and ends it `failed` with the message. An interruption that
     * `prepare` raises itself ends the runtime `failed` too. Do not interrupt the fiber that
     * runs `prepare`, which is how the notebook cancels it.
     *
     * The notebook calls it outside its control, so a command may run meanwhile, and
     * begins it once the scope of every earlier preparation has closed. Starts that arrive
     * while one preparation runs share it. A stop, the notebook's removal, and the last of
     * those starts going away interrupt it, so let whatever may take long be interrupted.
     * The scope closes once the runtime the preparation was handed to has ended, or at once
     * when it was handed to none, so a release in the scope undoes a preparation no runtime
     * adopted.
     */
    prepare(decisions: Readonly<Record<string, string>> | undefined): Effect.Effect<Prepared, BackendError | Protocol.Problems.DecisionRequiredProblem, Scope.Scope>;
    /**
     * Launches a runtime from its preparation and reports `Starting`, then `Running` or
     * `Exited`.
     */
    start(runtimeId: Protocol.RuntimeId, prepared: Prepared): Effect.Effect<void>;
    /** Stops the runtime and reports `Stopped` once it has. */
    readonly stop: (runtimeId: Protocol.RuntimeId) => Effect.Effect<void>;
    /**
     * Runs cells and reports their progress, ending with `RunDone`.
     *
     * The notebook hands over the next run only after this one is done.
     */
    readonly runCells: (run: CellRun) => Effect.Effect<void>;
    /**
     * Tries code before the document has it, and leaves no trace of code that does not
     * fit. Only cells whose syntax says that they are `reversible` are rehearsed.
     *
     * It reports nothing. The run that follows reports what the trial did as its own, and
     * a backend that cannot use the trial for it evaluates the cell again. Without a
     * runtime the code is only checked. Interrupting the call ends the trial. The notebook
     * calls it outside its control, one at a time, so runs and commits may come meanwhile.
     */
    readonly rehearse?: ((rehearsal: Rehearsal) => Effect.Effect<Rehearsed, BackendError>) | undefined;
    /**
     * Finds the value of a binding that gives a result, without a trace. The notebook asks
     * one question at a time, once its runs are done.
     */
    readonly solve?: ((question: Question) => Effect.Effect<Results.Solved, BackendError>) | undefined;
    /**
     * Evaluates scratch code against the runtime's values, ending with `RunDone`.
     *
     * Omit it when the engine has no scratch execution. Its notebooks then do not list
     * `runtime.execute`.
     */
    readonly execute?: ((run: CodeRun) => Effect.Effect<void>) | undefined;
    /**
     * Ends the run the backend is working on, whose executions complete `cancelled`.
     *
     * A run that already finished is left alone, so a successor is never interrupted.
     * Once it returns, no execution of the run starts that the backend has not already
     * reported `Started`, because the notebook answers the cancellation with those
     * reports applied.
     */
    readonly cancel: (runId: Protocol.RunId) => Effect.Effect<void>;
    /** Interrupts active work, including work outside a run. An idle runtime ignores it. */
    readonly interrupt: Effect.Effect<void>;
    /**
     * Delivers `value` to the pending prompt `inputId` alone.
     *
     * Omit it when the engine's cells never ask for input. Its notebooks then do not list
     * `input.reply`.
     *
     * The notebook publishes the input `answered` once it returns. Fail with a problem
     * when the engine refuses the answer, as a mirrored prompt the engine already
     * answered or removed is, and the notebook answers the reply with it and leaves the
     * input pending.
     */
    readonly replyInput?: ((inputId: Protocol.ItemId, value: string) => Effect.Effect<void, Protocol.Problems.ConflictProblem | Protocol.Problems.NotFoundProblem>) | undefined;
    /** Releases a run the notebook no longer retains. Later reports about it are dropped. */
    readonly forget: (runId: Protocol.RunId) => Effect.Effect<void>;
    /**
     * How clients read and edit the cells, which the notebook publishes as `mori.syntax`
     * with each document revision.
     *
     * `describe` parses one cell's code. It must depend on that code alone, because the
     * notebook reuses a description while the code stays the same. Without `syntax`,
     * clients read the cells by the marimo convention.
     */
    readonly syntax?: {
        /** The one engine that runs every cell, or null when each cell names its own. */
        readonly engine: string | null;
        /** The language of a cell `describe` has not seen, such as a client's new cell. */
        readonly language: string;
        readonly describe: (code: string) => Described;
    } | undefined;
    /**
     * Analyzes every cell of one revision, including cells that do not parse.
     *
     * Calls are serialized per notebook. The notebook publishes the result only while
     * the analyzed revision is still current, and no {@link Event.Analyzed} came meanwhile.
     */
    readonly analyze?: ((document: Document.State) => Effect.Effect<Readonly<Record<string, Protocol.CellAnalysis>>, BackendError>) | undefined;
    /**
     * Writes a revision to the store.
     *
     * Fail with `DecisionRequiredProblem` when the store changed since it was last read,
     * offering to overwrite or reload. Answers nothing when the store holds the revision as
     * it is. Without `save`, saving records the revision as
     * saved in memory.
     */
    readonly save?: ((document: Document.State, decisions: Readonly<Record<string, string>>) => Effect.Effect<Saved | void, BackendError | Protocol.Problems.DecisionRequiredProblem>) | undefined;
}
/** The run that serves a request made with {@link Context.schedule}. */
export interface Scheduled {
    readonly runId: Protocol.RunId;
    /**
     * Waits until the run completes, whatever its outcome, as when a client cancels it
     * before it reaches its cells. Answers at once for a run that already completed.
     */
    readonly completed: Effect.Effect<void>;
}
/** What a backend receives when its notebook creates it. */
export interface Context {
    /** The document as it is now, for a backend that commits what it read meanwhile. */
    readonly currentDocument?: () => Document.State;
    /**
     * Queues a runtime-origin run while the runtime and accepted document are current.
     *
     * Answers the run the notebook accepted, with a way to wait for its completion, or
     * null when it declined: the runtime is no longer the ready one, the document has
     * another version, no cells were named, or the runtime stopped taking runs. An edit
     * that is taken back leaves the same etag and another version. A request for the
     * same cells of the same document as a scheduled run that the backend has yet to
     * receive answers with that run, which reads what changed until it begins.
     *
     * `requestIds` are the requests the run serves, oldest first, such as the commits whose
     * readers it runs. A run it queues belongs to the first. The notebook publishes the run
     * once more under the key of every other, so each request finds its run.
     */
    readonly schedule?: (runtimeId: Protocol.RuntimeId, version: Document.State["version"], cells: ReadonlyArray<Protocol.CellId>, requestIds?: ReadonlyArray<string>) => Effect.Effect<Scheduled | null>;
    readonly notebookId: Protocol.NotebookId;
    /** The document as the notebook starts with it. */
    readonly document: Document.State;
    /** When supplied by a notebook, waits for its first subscriber or backend operation. */
    readonly awaitUse?: Effect.Effect<void>;
    /**
     * Hands a report to the notebook, which applies reports in order.
     *
     * Reporting records the report at once and never waits for the notebook, so commands
     * may report before returning, and a report made inside a synchronous step is
     * ordered with that step.
     */
    readonly report: (event: Event) => Effect.Effect<void>;
}
/**
 * Builds the backend for one notebook. The scope closes when the notebook goes away.
 *
 * The notebook hands each preparation back to the backend that made it, so the type of
 * a preparation stays the backend's own.
 */
export type Make = (context: Context) => Effect.Effect<Backend<unknown>, BackendError, Scope.Scope>;
/**
 * The operations that need an optional command of the backend, each with that command.
 *
 * This is the one place that ties the two together, for what a host offers and for what
 * its notebooks list.
 */
declare const commands: {
    readonly "runtime.execute": "execute";
    readonly "input.reply": "replyInput";
    readonly "mori.relation.query": "queryRelation";
    readonly "mori.relation.export": "exportRelation";
    readonly "mori.binding.commit": "commitBinding";
    readonly "mori.cell.try": "rehearse";
    readonly "mori.result.solve": "solve";
    readonly "mori.value.read": "readValue";
};
/** An optional command of a backend that an operation needs. */
export type Command = (typeof commands)[keyof typeof commands];
/** The optional commands behind `operations`, such as the ones a host offers. */
export declare const commandsFor: (operations: ReadonlyArray<string>) => ReadonlyArray<Command>;
/** The optional commands that a backend has. */
export declare const commandsOf: (backend: Pick<Backend<never>, Command>) => ReadonlyArray<Command>;
/** `backend` without the optional commands that `has` leaves out. */
export declare const only: <Prepared>(backend: Backend<Prepared>, has: ReadonlyArray<Command>) => Backend<Prepared>;
/** Whether a backend with the commands in `has` serves each operation that needs one. */
export declare const serves: (has: ReadonlyArray<Command>) => Readonly<Record<string, boolean>>;
export {};
