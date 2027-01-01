/**
 * A host's catalog of projects and notebooks, and the protocol operations on them.
 *
 * {@link Service} owns the records of the catalog stream and the receipts that make
 * mutations safe to retry. Each notebook owns its records and its lock, so work in one
 * delays no other, and the catalog takes a copy of what its stream carries of them.
 * A catalog record is written in one step, so the catalog needs no lock. The HTTP transport decodes requests
 * and encodes replies for these operations. Notebooks can be registered and forked
 * at any time, so a custom host can expose ephemeral notebooks beside stored ones.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Host from "mori/core/Host";
 *
 * const program = Effect.gen(function* () {
 *   const host = yield* Host.Service;
 *   yield* host.addProject(
 *     {
 *       id: projectId,
 *       name: "Scratch",
 *       root: null,
 *       status: "indexed",
 *       message: null,
 *       operations: ["notebook.create"],
 *     },
 *     { backend },
 *   );
 *   const notebook = yield* host.registerNotebook({
 *     projectId,
 *     name: "Revenue",
 *     cells: [{ id: cellId, code: "select 1" }],
 *     backend,
 *   });
 * }).pipe(Effect.provide(Host.layer()));
 * ```
 *
 * @module
 */
import type { Duration } from "effect";
import { Context, Effect, Fiber, Layer, Scope, Stream } from "effect";
import type * as Bindings from "../protocol/extensions/bindings.js";
import type * as Config from "../protocol/extensions/config.js";
import type * as Guide from "../protocol/extensions/guide.js";
import type * as Relations from "../protocol/extensions/relations.js";
import type * as Results from "../protocol/extensions/results.js";
import type * as Trials from "../protocol/extensions/cells.js";
import * as Backend from "./Backend.js";
import type * as Feature from "./Feature.js";
import * as Document from "./Document.js";
import * as Idempotency from "./Idempotency.js";
import * as Notebook from "./Notebook.js";
import type { Schemas } from "./Protocol.js";
import { Problems } from "./Protocol.js";
import * as Protocol from "./Protocol.js";
import * as Records from "./Records.js";
/**
 * Every operation the core serves, in the order hosts list them.
 *
 * A notebook lists those its engine can serve, so a host leaves one out only when none
 * of its notebooks should offer it.
 */
export declare const operations: readonly ["notebook.create", "notebook.delete", "notebook.update", "notebook.open", "notebook.edit", "notebook.emit", "notebook.save", "runtime.start", "runtime.stop", "runtime.restart", "runtime.run", "runtime.execute", "runtime.interrupt", "runtime.cancel", "input.reply", "mori.output.read", "mori.relation.query", "mori.relation.export", "mori.notebook.configure", "mori.binding.commit", "mori.cell.try", "mori.result.solve", "mori.value.read"];
/**
 * The operations of a host whose backends have the commands in `has`. Its notebooks then
 * list the same ones.
 *
 * It leaves out `notebook.open`, which shows a notebook in the host's own interface, for
 * a host without one.
 */
export declare const operationsOf: (has: ReadonlyArray<Backend.Command>) => ReadonlyArray<string>;
/** Why a project's store did not create, remove, or move a notebook. */
export type StoreProblem = Problems.InvalidRequestProblem | Problems.ConflictProblem | Problems.InternalProblem;
/** What a mutation adds to its own failures: a refused request, or an unknown notebook. */
type Unaccepted = Idempotency.Rejection | Problems.NotFoundProblem;
/** The failures of the mutation that calls one of a notebook's methods. */
type Failure<Method extends keyof Notebook.Interface> = Unaccepted | (Notebook.Interface[Method] extends (...args: never) => Effect.Effect<unknown, infer E> ? E : never);
/** Fresh content for a notebook a project creates. */
export interface Seed {
    readonly path: string | null;
    readonly name: string;
    readonly cells?: ReadonlyArray<Protocol.CellInput> | undefined;
    readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
    /** Whether creation persisted the initial document. Defaults to true for a store hook. */
    readonly saved?: boolean | undefined;
    /** Overrides the operations the host grants to the new notebook. */
    readonly operations?: ReadonlyArray<string> | undefined;
}
/**
 * How a project creates, stores, and shows its notebooks.
 *
 * A project without a `root` holds notebooks in memory: `notebook.create` requires a
 * `name`, paths stay null, and renaming changes only the name. A project with a root
 * delegates files to these handlers, and answers `conflict` for what it lacks.
 */
export interface ProjectOptions {
    /** Builds the backend of notebooks created in the project. */
    readonly backend: Backend.Make;
    readonly fingerprint?: Document.Fingerprint | undefined;
    /**
     * Creates the stored notebook for `notebook.create`, which the catalog lists under `id`.
     *
     * When the notebook cannot be registered afterwards, as when its engine fails to load,
     * the host hands `delete` its record, so a failed creation leaves nothing stored.
     */
    readonly create?: ((request: {
        readonly id: Protocol.NotebookId;
        readonly path?: string | undefined;
        readonly name?: string | undefined;
    }) => Effect.Effect<Seed, StoreProblem>) | undefined;
    /**
     * Removes the stored notebook for `notebook.delete` and `removeNotebook` with `store`.
     *
     * A deletion the store refused is tried again after the notebook left the catalog,
     * with the same record, for about a quarter of an hour. The store then removes only
     * what the notebook held when it was listed, so a notebook created at the same path
     * since keeps its file.
     *
     * A `ConflictProblem` is no such refusal: the store holds something the notebook never
     * showed, and keeps it. `notebook.delete` then answers the problem, and a notebook that
     * left the catalog anyway is not deleted again.
     */
    readonly delete?: ((notebook: Protocol.NotebookRecord) => Effect.Effect<void, StoreProblem>) | undefined;
    /** Moves or renames the stored notebook for `notebook.update`. */
    readonly update?: ((notebook: Protocol.NotebookRecord, request: {
        readonly path?: string | undefined;
        readonly name?: string | undefined;
    }) => Effect.Effect<{
        readonly path: string | null;
        readonly name: string;
    }, StoreProblem>) | undefined;
    /** Shows the notebook in the host's own interface and returns the URL it used. */
    readonly open?: ((notebook: Protocol.NotebookRecord) => Effect.Effect<string, StoreProblem>) | undefined;
    /**
     * Services the project offers to host features, such as the sources a SQL join
     * reads. A feature's handlers reach them through {@link Interface.project}.
     * Defaults to none.
     */
    readonly services?: Context.Context<never> | undefined;
}
/** A notebook to place in the catalog. */
export interface Registration {
    readonly projectId: Protocol.ProjectId;
    /** The mutation key to include on the catalog event. */
    readonly requestId?: string | undefined;
    /** Defaults to a minted id. */
    readonly id?: Protocol.NotebookId | undefined;
    readonly name: string;
    /** Defaults to null, for a notebook the store does not hold as a file. */
    readonly path?: string | null | undefined;
    /** Defaults to every notebook operation the host offers. */
    readonly operations?: ReadonlyArray<string> | undefined;
    /**
     * What `notebook.edit` may change. In a `fixed` document clients replace the code of
     * its cells, and an edit that changes anything else is refused as a whole. Defaults to
     * `open`, where they also add, delete, move, rename, and configure cells.
     */
    readonly structure?: "open" | "fixed" | undefined;
    readonly modifiedAt?: Protocol.Timestamp | null | undefined;
    readonly cells?: ReadonlyArray<Protocol.CellInput> | undefined;
    readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
    /** Whether the store already holds this content. Defaults to false. */
    readonly saved?: boolean | undefined;
    readonly fingerprint?: Document.Fingerprint | undefined;
    readonly backend: Backend.Make;
}
/** The project is unknown, the id is taken, or the backend could not be built. */
export type RegistrationError = Problems.NotFoundProblem | Problems.ConflictProblem | Backend.BackendError;
/** What a stream request asks for. */
export interface EventsRequest {
    /** The notebook stream's notebook, or undefined for the catalog stream. */
    readonly notebookId?: string | undefined;
    readonly cursor?: string | undefined;
    /** A comma-separated list of kinds. */
    readonly kinds?: string | undefined;
    readonly runId?: string | undefined;
    /** Who is attaching, for a notebook stream. */
    readonly attachment?: Notebook.AttachmentInput | undefined;
}
/**
 * A mutation's key, the notebook it names, and its body.
 *
 * A null key runs the mutation once without a receipt, for code that holds the
 * service and never retries.
 */
interface Call<Body = NonNullable<unknown>> {
    readonly key: string | null;
    readonly notebookId: string;
    readonly body: Body;
}
/**
 * The catalog and the protocol's operations.
 *
 * A host stops with the scope that built it. It first ends its streams and refuses
 * mutations, which are interrupted, and then releases its notebooks. So a client either
 * has its answer or learns that the host went, and nobody waits for a host that is gone.
 */
export interface Interface {
    /** Whether the host began to stop, after which nothing it holds is current. */
    readonly stopping: () => boolean;
    /** The operations the host offers. */
    readonly operations: ReadonlyArray<string>;
    /** The features the host serves beside the core routes. */
    readonly features: ReadonlyArray<Feature.Feature>;
    /** Adds a project, or replaces its record, and publishes it. */
    readonly addProject: (project: Protocol.Project, options: ProjectOptions) => Effect.Effect<void>;
    /** Places a notebook in the catalog and loads it. */
    readonly registerNotebook: (registration: Registration) => Effect.Effect<Notebook.Interface, RegistrationError>;
    /**
     * Removes a notebook and its state, whatever its runtime is doing.
     *
     * With `store`, the project's store also deletes what holds the notebook, as
     * `notebook.delete` does, so a notebook whose runtime never stopped leaves nothing
     * behind. A deletion the store refuses is retried in the background, at growing
     * intervals up to a minute, for about a quarter of an hour. Each refusal is logged,
     * and so is the end of the retries, after which the store keeps what it could not
     * delete. Without `store` the store keeps the notebook, as for one that left the
     * store.
     */
    readonly removeNotebook: (id: string, options?: {
        readonly requestId?: string | null;
        readonly store?: boolean;
    }) => Effect.Effect<void>;
    readonly notebook: (id: string) => Effect.Effect<Notebook.Interface, Protocol.Problems.NotFoundProblem>;
    /** Reads a retained table after checking the notebook's relation query permission. */
    readonly queryRelation: (notebookId: Protocol.NotebookId, executionId: Protocol.ExecutionId, revision: string, query: Relations.Query) => Effect.Effect<Relations.Result, Effect.Error<ReturnType<Notebook.Interface["queryRelation"]>> | Problems.ForbiddenProblem>;
    /** Exports a retained table after checking the notebook's export permission. */
    readonly exportRelation: (notebookId: Protocol.NotebookId, executionId: Protocol.ExecutionId, revision: string, format: Relations.ExportFormat, selection: Relations.ExportSelection, destination: string) => Effect.Effect<void, Effect.Error<ReturnType<Notebook.Interface["exportRelation"]>> | Problems.ForbiddenProblem>;
    readonly record: (id: string) => Protocol.NotebookRecord | undefined;
    /**
     * Publishes that the store no longer holds the revision a notebook's document names as
     * saved. A store calls it when it finds that another program changed what it holds.
     */
    readonly doubtSaved: (notebookId: string) => Effect.Effect<void>;
    /** The catalog stream or a notebook stream, after validating the request. */
    readonly events: (request: EventsRequest) => Effect.Effect<Stream.Stream<Records.Entry>, Protocol.Problems.InvalidRequestProblem | Protocol.Problems.NotFoundProblem>;
    /**
     * Hands `deliver` every later event of a notebook's stream as it is written, until the
     * scope closes.
     *
     * It is the in-process form of a notebook stream without its snapshot: code that
     * holds the service sees each change in order, at once, and none is ever dropped.
     * `deliver` runs under the notebook's lock, so it must only record the event.
     */
    readonly follow: (notebookId: string, deliver: (written: Records.Written) => void) => Effect.Effect<void, Protocol.Problems.NotFoundProblem, Scope.Scope>;
    /**
     * Hands `store` every later event of a notebook's stream, one after the other, for a
     * record that outlives the host.
     *
     * It follows the notebook once the effect returns. When the scope closes, it stores the
     * events that were written by then, and the scope waits for it. Stop the runtime first
     * when the end of its last run belongs in the record, which a finalizer added after
     * this call does.
     *
     * The fiber it answers fails when `store` does, and nothing is stored from then on.
     */
    readonly journal: <E, R>(notebookId: string, store: (written: Records.Written) => Effect.Effect<void, E, R>) => Effect.Effect<Fiber.Fiber<void, E>, Protocol.Problems.NotFoundProblem, Scope.Scope | R>;
    /**
     * Answers the service under `key` of a project whose record lists `operation`.
     *
     * Fails with `NotFoundProblem` for an unknown project, and with `ForbiddenProblem`
     * when the project does not list `operation` or offers no such service.
     */
    readonly project: <I, S>(id: string, operation: string, key: Context.Key<I, S>) => Effect.Effect<S, Problems.NotFoundProblem | Problems.ForbiddenProblem>;
    /**
     * Runs a feature's mutation under the host's receipts, as the core mutations run.
     *
     * The operation must be offered, and permitted by the notebook when it names one. A
     * retry with the same key and payload answers the first outcome, and a reused key
     * with another payload is refused. A null key runs `work` once without a receipt.
     *
     * `stands` says whether what the work made is still there, which a retry of a client
     * that asks for it anew depends on. Without it, the work stands while its notebook does.
     */
    readonly mutate: <A, E>(request: {
        readonly operation: string;
        readonly notebookId: string | null;
        readonly key: string | null;
        readonly payload: unknown;
    }, work: Effect.Effect<A, E>, hooks?: Pick<Idempotency.Hooks<A>, "stands">) => Effect.Effect<A, E | Idempotency.Rejection>;
    /** Answers `501` or `403` for a mutation before its request is decoded. */
    readonly check: (operation: string, notebookId: string | null) => Effect.Effect<void, Idempotency.Refusal>;
    readonly create: (call: {
        readonly key: string | null;
        readonly body: Protocol.Of<typeof Schemas.CreateNotebookRequest>;
    }) => Effect.Effect<Protocol.NotebookRecord, Unaccepted | StoreProblem>;
    readonly delete: (call: Call) => Effect.Effect<void, Unaccepted | StoreProblem>;
    readonly update: (call: Call<Protocol.Of<typeof Schemas.UpdateNotebookRequest>>) => Effect.Effect<Protocol.NotebookRecord, Unaccepted | StoreProblem>;
    readonly open: (call: Call) => Effect.Effect<{
        readonly url: string;
    }, Unaccepted | StoreProblem>;
    readonly edit: (call: Call<{
        readonly changes: ReadonlyArray<Protocol.Change>;
    }>) => Effect.Effect<Protocol.EditResponse, Failure<"edit">>;
    readonly save: (call: Call<{
        readonly decisions?: Readonly<Record<string, string>> | undefined;
        readonly ifMatch?: ReadonlyArray<string> | undefined;
    }>) => Effect.Effect<Protocol.EditResponse, Failure<"save">>;
    /** Publishes a custom event to the notebook's subscribers. */
    readonly emit: (call: Call<{
        readonly type: string;
        readonly data: Protocol.Json;
    }>) => Effect.Effect<void, Failure<"emit">>;
    /** Starts a runtime, handing the backend the client's `decisions`. */
    readonly start: (call: Call<{
        readonly decisions?: Readonly<Record<string, string>> | undefined;
    }>) => Effect.Effect<{
        readonly runtime: Protocol.Runtime;
        readonly started: boolean;
    }, Failure<"start">>;
    readonly stop: (call: Call) => Effect.Effect<Protocol.Runtime, Failure<"stop">>;
    readonly restart: (call: Call) => Effect.Effect<Protocol.Runtime, Failure<"restart">>;
    readonly run: (call: Call<{
        readonly cells: ReadonlyArray<{
            readonly id: Protocol.CellId;
            readonly etag?: string | undefined;
        }>;
    }>) => Effect.Effect<Protocol.Run, Failure<"runCells">>;
    readonly execute: (call: Call<{
        readonly code: string;
    }>) => Effect.Effect<Protocol.Run, Failure<"execute">>;
    readonly interrupt: (call: Call) => Effect.Effect<Protocol.Runtime, Failure<"interrupt">>;
    readonly cancel: (call: Call<{
        readonly runId: string;
    }>) => Effect.Effect<Protocol.Run, Failure<"cancel">>;
    /** Sets and removes app config keys if the app config is still the one the client read. */
    readonly configure: (call: Call<{
        readonly baseEtag: string;
        readonly change: Config.Change;
    }>) => Effect.Effect<Protocol.EditResponse, Failure<"configure">>;
    /** Commits a value to a named binding if its runtime and revision still match. */
    readonly commitBinding: (call: Call<Bindings.Commit & {
        readonly id: string;
    }>) => Effect.Effect<Bindings.Binding, Failure<"commitBinding">>;
    /** Tries code for a cell, which becomes an edit and a run if it fits. */
    readonly tryCell: (call: Call<Trials.Try & {
        readonly id: Protocol.CellId;
    }>) => Effect.Effect<Trials.Tried, Failure<"tryCell">>;
    /** Finds the input that gives a result, and changes nothing. */
    readonly solve: (notebookId: Protocol.NotebookId, question: Results.Solve) => Effect.Effect<Results.Solved, Protocol.Problems.NotFoundProblem | Protocol.Problems.InternalProblem | Protocol.Problems.ForbiddenProblem | Effect.Error<ReturnType<Notebook.Interface["solve"]>>>;
    readonly reply: (call: Call<{
        readonly inputId: string;
        readonly value: string;
    }>) => Effect.Effect<Protocol.Input, Failure<"replyInput">>;
}
declare const Service_base: Context.ServiceClass<Service, "@mori/core/Host", Interface>;
/** The host service. */
export declare class Service extends Service_base {
}
/** How a host is configured. */
export interface Options {
    /** Defaults to every operation in {@link operations}. */
    readonly operations?: ReadonlyArray<string> | undefined;
    /** The features the host serves beside the core routes. Defaults to none. */
    readonly features?: ReadonlyArray<Feature.Feature> | undefined;
    /**
     * Guidance for agents that work with the host's notebooks, published on the catalog
     * stream as `mori.guide`. Defaults to none.
     *
     * A project whose root holds an `AGENTS.md` adds a `project` guide with its text,
     * which follows the file as it changes.
     */
    readonly guides?: ReadonlyArray<Guide.Guide> | undefined;
    /**
     * How many removals and custom events each stream can replay. Defaults to 1000.
     *
     * A client that resumes from before the oldest is sent `reset` and a snapshot. The
     * current records are always kept, so they never expire a cursor.
     */
    readonly history?: number | undefined;
    /**
     * How many undelivered events a stream may hold before it closes. Defaults to 1000.
     *
     * A client whose stream closed this way resumes from its last cursor.
     */
    readonly backlog?: number | undefined;
    /** How long a settled mutation answers retries. Defaults to 300 seconds. */
    readonly window?: Duration.Input | undefined;
    /** How long completed scratch results stay visible. Defaults to 60 seconds. */
    readonly retention?: Duration.Input | undefined;
}
/** Builds a host whose notebooks live in the current scope. */
export declare const make: (options?: Options | undefined) => Effect.Effect<Interface, never, Scope.Scope>;
/** Provides a {@link Service} whose notebooks close with the layer. */
export declare const layer: (options?: Options) => Layer.Layer<Service, never, never>;
/**
 * Builds a layer that provides a host, such as an engine's, in the current scope and
 * answers the host. Closing the scope stops it.
 */
export declare const build: <E>(host: Layer.Layer<Service, E>) => Effect.Effect<Interface, E, Scope.Scope>;
export {};
