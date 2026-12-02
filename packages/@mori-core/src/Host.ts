/**
 * A host's catalog of projects and notebooks, and the protocol operations on them.
 *
 * {@link Service} owns the shared event log, the lock every change takes, and the
 * receipts that make mutations safe to retry. The HTTP transport decodes requests
 * and encodes replies for these operations. Notebooks can be registered and forked
 * at any time, so a custom host can expose ephemeral notebooks beside stored ones.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Host from "@mori/core/Host";
 *
 * const program = Effect.gen(function* () {
 *   const host = yield* Host.Service;
 *   yield* host.addProject(
 *     { id: projectId, name: "Scratch", root: null, status: "indexed", message: null },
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
import * as NodeCrypto from "node:crypto";
import type * as Files from "@mori/protocol/Files";
import { maxUploadBytes } from "@mori/protocol/Files";
import type { Duration, Stream } from "effect";
import { Context, Effect, Exit, Layer, Scope, Semaphore } from "effect";
import type * as Bindings from "@mori/protocol/Bindings";
import type * as Relations from "@mori/protocol/Relations";
import type * as Sql from "@mori/protocol/Sql";
import type * as Backend from "./Backend.ts";
import * as Document from "./Document.ts";
import * as Idempotency from "./Idempotency.ts";
import * as Ids from "./Ids.ts";
import * as Notebook from "./Notebook.ts";
import type { Schemas } from "./Protocol.ts";
import { Problems } from "./Protocol.ts";
import * as Protocol from "./Protocol.ts";
import * as StreamLog from "./StreamLog.ts";

/** Every operation this version of the protocol defines, in the order hosts list them. */
export const operations = [
  "notebook.create",
  "notebook.delete",
  "notebook.update",
  "notebook.open",
  "notebook.edit",
  "notebook.emit",
  "notebook.save",
  "runtime.start",
  "runtime.stop",
  "runtime.restart",
  "runtime.run",
  "runtime.execute",
  "runtime.interrupt",
  "runtime.cancel",
  "input.reply",
  "mori.output.read",
  "mori.relation.query",
  "mori.relation.export",
  "mori.sql.catalog",
  "mori.sql.preview",
  "mori.sql.catalog.query",
  "mori.sql.selection",
] as const;

/** A failure a host operation answers with. */
export type Problem = Notebook.Problem | Idempotency.Rejection;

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
  /** Builds the backend of notebooks created in or forked into the project. */
  readonly backend: Backend.Make;
  readonly fingerprint?: Document.Fingerprint | undefined;
  /** Creates the stored notebook for `notebook.create`. */
  readonly create?:
    | ((request: {
        readonly path?: string | undefined;
        readonly name?: string | undefined;
      }) => Effect.Effect<Seed, Problem>)
    | undefined;
  /**
   * Removes the stored notebook for `notebook.delete` and `removeNotebook` with `store`.
   *
   * A deletion the store refused is tried again after the notebook left the catalog,
   * with the same record. The store then removes only what the notebook held when it
   * was listed, so a notebook created at the same path since keeps its file.
   */
  readonly delete?:
    | ((notebook: Protocol.NotebookRecord) => Effect.Effect<void, Problem>)
    | undefined;
  /** Moves or renames the stored notebook for `notebook.update`. */
  readonly update?:
    | ((
        notebook: Protocol.NotebookRecord,
        request: {
          readonly path?: string | undefined;
          readonly name?: string | undefined;
        },
      ) => Effect.Effect<
        { readonly path: string | null; readonly name: string },
        Problem
      >)
    | undefined;
  /** Shows the notebook in the host's own interface and returns the URL it used. */
  readonly open?:
    | ((notebook: Protocol.NotebookRecord) => Effect.Effect<string, Problem>)
    | undefined;
  /** Lists the project's SQL sources and opens a notebook over two of them. */
  readonly sql?:
    | {
        readonly sources: Effect.Effect<ReadonlyArray<Sql.Source>, Problem>;
        readonly join: (
          selection: Sql.Join,
          key: string,
        ) => Effect.Effect<Protocol.NotebookRecord, Problem>;
      }
    | undefined;
  /** The file types the project imports, and how it imports one. */
  readonly files?:
    | {
        readonly formats: ReadonlyArray<Files.Format>;
        /** Imports a file and publishes its notebook. */
        readonly import: (
          file: FileImport,
        ) => Effect.Effect<Protocol.NotebookRecord, Problem>;
      }
    | undefined;
}

/** A file a project has agreed to import. */
export interface FileImport {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly key: string;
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
  readonly modifiedAt?: Protocol.Timestamp | null | undefined;
  readonly cells?: ReadonlyArray<Protocol.CellInput> | undefined;
  readonly appConfig?: Readonly<Record<string, Protocol.Json>> | undefined;
  /** Whether the store already holds this content. Defaults to false. */
  readonly saved?: boolean | undefined;
  readonly fingerprint?: Document.Fingerprint | undefined;
  readonly backend: Backend.Make;
}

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

/** The catalog and the protocol's operations. */
export interface Interface {
  /** The operations the host offers. */
  readonly operations: ReadonlyArray<string>;
  /** The lock every change to the log takes. */
  readonly lock: Semaphore.Semaphore;
  readonly log: StreamLog.Log;
  /** Adds a project, or replaces its record, and publishes it. */
  readonly addProject: (
    project: Protocol.Project,
    options: ProjectOptions,
  ) => Effect.Effect<void>;
  /** Places a notebook in the catalog and loads it. */
  readonly registerNotebook: (
    registration: Registration,
  ) => Effect.Effect<Notebook.Interface, Problem | Backend.BackendError>;
  /**
   * Places a copy of a notebook's document in the catalog as a new notebook.
   *
   * The fork has its own document and runtime, no path, and the source project's
   * backend unless another is given.
   */
  readonly forkNotebook: (
    sourceId: string,
    options?: {
      readonly name?: string | undefined;
      readonly projectId?: Protocol.ProjectId | undefined;
      readonly backend?: Backend.Make | undefined;
    },
  ) => Effect.Effect<Notebook.Interface, Problem | Backend.BackendError>;
  /**
   * Removes a notebook and its state, whatever its runtime is doing.
   *
   * With `store`, the project's store also deletes what holds the notebook, as
   * `notebook.delete` does, so a notebook whose runtime never stopped leaves nothing
   * behind. A deletion the store refuses is retried in the background until it
   * succeeds or the host closes. Without `store` the store keeps the notebook, as for
   * one that left the store.
   */
  readonly removeNotebook: (
    id: string,
    options?: { readonly requestId?: string | null; readonly store?: boolean },
  ) => Effect.Effect<void>;
  readonly notebook: (
    id: string,
  ) => Effect.Effect<Notebook.Interface, Protocol.Problems.NotFoundProblem>;
  /** Reads a retained table after checking the notebook's relation query permission. */
  readonly queryRelation: (
    notebookId: Protocol.NotebookId,
    executionId: Protocol.ExecutionId,
    revision: string,
    query: Relations.Query,
  ) => Effect.Effect<
    Relations.Result,
    | Effect.Error<ReturnType<Notebook.Interface["queryRelation"]>>
    | Problems.ForbiddenProblem
  >;
  /** Exports a retained table after checking the notebook's export permission. */
  readonly exportRelation: (
    notebookId: Protocol.NotebookId,
    executionId: Protocol.ExecutionId,
    revision: string,
    selection: Relations.ExportSelection,
    destination: string,
  ) => Effect.Effect<
    void,
    | Effect.Error<ReturnType<Notebook.Interface["exportRelation"]>>
    | Problems.ForbiddenProblem
  >;
  readonly record: (id: string) => Protocol.NotebookRecord | undefined;
  /** The catalog stream or a notebook stream, after validating the request. */
  readonly events: (
    request: EventsRequest,
  ) => Effect.Effect<
    Stream.Stream<StreamLog.Entry>,
    Protocol.Problems.InvalidRequestProblem | Protocol.Problems.NotFoundProblem
  >;
  /**
   * Hands `deliver` every later event of a notebook's stream as the log appends it,
   * until the scope closes.
   *
   * It is the in-process form of a notebook stream without its snapshot: code that
   * holds the service sees each change in log order, at once, and none is ever dropped.
   * `deliver` runs under the host lock, so it must only record the event.
   */
  readonly follow: (
    notebookId: string,
    deliver: (entry: StreamLog.Entry) => void,
  ) => Effect.Effect<void, Protocol.Problems.NotFoundProblem, Scope.Scope>;
  /** Answers `501` or `403` for a mutation before its request is decoded. */
  readonly check: (
    operation: string,
    notebookId: string | null,
  ) => Effect.Effect<void, Problem>;

  readonly create: (call: {
    readonly key: string | null;
    readonly body: Protocol.Of<typeof Schemas.CreateNotebookRequest>;
  }) => Effect.Effect<Protocol.NotebookRecord, Problem>;
  /** Lists data notebooks available to the project for SQL joins. */
  readonly sqlSources: (
    projectId: string,
  ) => Effect.Effect<ReadonlyArray<Sql.Source>, Problem>;
  /** Creates a SQL notebook over two sources admitted by the project. */
  readonly sqlJoin: (
    projectId: string,
    selection: Sql.Join,
    key: string,
  ) => Effect.Effect<Protocol.NotebookRecord, Problem>;
  /** The file types a project that permits file import accepts. */
  readonly fileFormats: (projectId: string) => Effect.Effect<Files.Formats, Problem>;
  /** Checks the project's import permission before reading an upload. */
  readonly checkImport: (projectId: string) => Effect.Effect<void, Problem>;
  /** Registers an upload in a project that permits file import. */
  readonly importFile: (
    file: FileImport & { readonly projectId: string },
  ) => Effect.Effect<Protocol.NotebookRecord, Problem>;
  readonly delete: (call: Call) => Effect.Effect<void, Problem>;
  readonly update: (
    call: Call<Protocol.Of<typeof Schemas.UpdateNotebookRequest>>,
  ) => Effect.Effect<Protocol.NotebookRecord, Problem>;
  readonly open: (call: Call) => Effect.Effect<{ readonly url: string }, Problem>;
  readonly edit: (
    call: Call<{ readonly changes: ReadonlyArray<Protocol.Change> }>,
  ) => Effect.Effect<Protocol.EditResponse, Problem>;
  readonly save: (
    call: Call<{
      readonly decisions?: Readonly<Record<string, string>> | undefined;
      readonly ifMatch?: ReadonlyArray<string> | undefined;
    }>,
  ) => Effect.Effect<Protocol.EditResponse, Problem>;
  /** Publishes a custom event to the notebook's subscribers. */
  readonly emit: (
    call: Call<{ readonly type: string; readonly data: Protocol.Json }>,
  ) => Effect.Effect<void, Problem>;
  /** Starts a runtime, handing the backend the client's `decisions`. */
  readonly start: (
    call: Call<{ readonly decisions?: Readonly<Record<string, string>> | undefined }>,
  ) => Effect.Effect<
    { readonly runtime: Protocol.Runtime; readonly started: boolean },
    Problem
  >;
  readonly stop: (call: Call) => Effect.Effect<Protocol.Runtime, Problem>;
  readonly restart: (call: Call) => Effect.Effect<Protocol.Runtime, Problem>;
  readonly run: (
    call: Call<{
      readonly cells: ReadonlyArray<{
        readonly id: Protocol.CellId;
        readonly etag?: string | undefined;
      }>;
    }>,
  ) => Effect.Effect<Protocol.Run, Problem>;
  readonly execute: (
    call: Call<{ readonly code: string }>,
  ) => Effect.Effect<Protocol.Run, Problem>;
  readonly interrupt: (call: Call) => Effect.Effect<Protocol.Runtime, Problem>;
  readonly cancel: (
    call: Call<{ readonly runId: string }>,
  ) => Effect.Effect<Protocol.Run, Problem>;
  /** Commits a value to a named binding if its runtime and revision still match. */
  readonly commitBinding: (
    call: Call<Bindings.Commit & { readonly id: string }>,
  ) => Effect.Effect<Bindings.Binding, Problem | Bindings.StaleBindingProblem>;
  readonly reply: (
    call: Call<{ readonly inputId: string; readonly value: string }>,
  ) => Effect.Effect<Protocol.Input, Problem>;
}

/** The host service. */
export class Service extends Context.Service<Service, Interface>()("@mori/core/Host") {}

/** How a host is configured. */
export interface Options {
  /** Defaults to every operation in {@link operations}. */
  readonly operations?: ReadonlyArray<string> | undefined;
  /** How many events replay retains. Defaults to 1000. */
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

interface Entry {
  record: Protocol.NotebookRecord;
  readonly handle: Notebook.Handle;
  readonly scope: Scope.Closeable;
  readonly backend: Backend.Make;
  readonly fingerprint: Document.Fingerprint | undefined;
}

const kindNames = new Set<string>(Protocol.events.ObjectKind.literals);

const notFound = (id: string) =>
  new Problems.NotFoundProblem({ detail: `No notebook ${id}` });

/** `handler`, called inside its effect, so one that throws fails that effect instead. */
const suspended = <Args extends ReadonlyArray<unknown>, A, E>(
  handler: ((...args: Args) => Effect.Effect<A, E>) | undefined,
) =>
  handler === undefined
    ? undefined
    : (...args: Args) => Effect.suspend(() => handler(...args));

const guardedFiles = (
  files: NonNullable<ProjectOptions["files"]>,
): NonNullable<ProjectOptions["files"]> => ({
  formats: files.formats,
  import: (file) => Effect.suspend(() => files.import(file)),
});

/**
 * A project's store handlers, each called inside its effect. A store that throws
 * while it builds an effect then fails as one whose effect died, so a reservation the
 * host made around the call is released the same way.
 */
const guarded = (options: ProjectOptions): ProjectOptions => ({
  ...options,
  create: suspended(options.create),
  delete: suspended(options.delete),
  update: suspended(options.update),
  open: suspended(options.open),
  files: options.files && guardedFiles(options.files),
});

/** Builds a host whose notebooks live in the current scope. */
export const make = Effect.fnUntraced(function* (options: Options = {}) {
  const scope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);

  const log = yield* StreamLog.make({
    history: options.history,
    backlog: options.backlog,
  });

  const offered: ReadonlyArray<string> = options.operations ?? operations;
  const hostObject: Protocol.HostObject = { operations: [...offered] };

  const projects = new Map<
    string,
    { project: Protocol.Project; options: ProjectOptions }
  >();

  const notebooks = new Map<string, Entry>();
  /** Ids claimed by registrations whose notebooks are still being built. */
  const reserved = new Set<string>();
  /**
   * Runs `effect` under the host lock. Waiting for the lock can be interrupted, but a
   * section that holds it runs to its end, so the catalog never shows half a change.
   */
  const locked = <A, E>(effect: Effect.Effect<A, E>) =>
    lock.withPermits(1)(Effect.uninterruptible(effect));
  /**
   * Runs `effect` under the host lock from inside an uninterruptible region, whose
   * `restore` lets the wait for the lock be interrupted. What follows in the region,
   * such as installing the release of a reservation `effect` made, runs with no
   * interruption point between.
   */
  const holding = <A, E>(
    restore: <AX, EX, RX>(
      effect: Effect.Effect<AX, EX, RX>,
    ) => Effect.Effect<AX, EX, RX>,
    effect: Effect.Effect<A, E>,
  ) => Effect.scoped(Effect.andThen(restore(lock.takeScoped(1)), effect));

  const receipts = yield* Idempotency.make({
    operations: () => offered,
    permits: (id) => notebooks.get(id)?.record.operations,
    window: options.window,
  });

  const publish = (
    kind: "project" | "notebook",
    body: Protocol.Project | Protocol.NotebookRecord,
    requestId: string | null,
    notebookId: string | null,
  ) =>
    log.append({
      event: kind,
      data:
        requestId === null ? { [kind]: body } : { [kind]: body, request_id: requestId },
      notebookId,
      runId: null,
    });

  const entry = Effect.fnUntraced(function* (id: string) {
    const found = notebooks.get(id);

    if (!found) {
      return yield* notFound(id);
    }

    return found;
  });

  const project = Effect.fnUntraced(function* (id: string) {
    const found = projects.get(id);

    if (!found) {
      return yield* new Problems.NotFoundProblem({ detail: `No project ${id}` });
    }

    return found;
  });

  const sqlProject = Effect.fnUntraced(function* (
    id: string,
    operation: "mori.sql.sources" | "mori.sql.join",
  ) {
    const { project: target, options: projectOptions } = yield* project(id);
    if (!target.operations.includes(operation) || !projectOptions.sql) {
      return yield* new Problems.ForbiddenProblem({
        detail: `Project ${id} does not allow ${operation}`,
      });
    }
    return projectOptions.sql;
  });

  const importer = Effect.fnUntraced(function* (id: string) {
    const { project: target, options: projectOptions } = yield* project(id);

    if (!target.operations.includes("mori.file.import") || !projectOptions.files) {
      return yield* new Problems.ForbiddenProblem({
        detail: `Project ${id} does not allow file import`,
      });
    }

    return projectOptions.files;
  });

  const register = Effect.fnUntraced(function* (
    registration: Registration,
    requestId: string | null,
  ) {
    yield* project(registration.projectId);
    const id = registration.id ?? Ids.notebook();
    let record: Protocol.NotebookRecord = {
      id,
      project_id: registration.projectId,
      path: registration.path ?? null,
      name: registration.name,
      operations: [
        ...(registration.operations ??
          offered.filter(
            (operation) =>
              operation !== "notebook.create" &&
              operation !== "mori.file.import" &&
              operation !== "mori.file.formats" &&
              operation !== "mori.sql.sources" &&
              operation !== "mori.sql.join",
          )),
      ],
      modified_at: registration.modifiedAt ?? null,
    };

    // The id is claimed before the backend is built, so a concurrent registration of
    // the same id is refused instead of building a second backend. The claim and the
    // release of it are one step that no interruption splits, and once the notebook is
    // built nothing interrupts it before it enters the catalog, so its backend is
    // either listed or released.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* holding(
          restore,
          Effect.suspend(() => {
            if (notebooks.has(id) || reserved.has(id)) {
              return Effect.fail(
                new Problems.ConflictProblem({
                  detail: `Notebook ${id} is already in the catalog`,
                }),
              );
            }

            reserved.add(id);

            return Effect.void;
          }),
        );

        return yield* Effect.gen(function* () {
          const notebookScope = yield* Scope.fork(scope);

          const handle = yield* restore(
            Notebook.make({
              document: Document.make({
                notebookId: id,
                cells: registration.cells,
                appConfig: registration.appConfig,
                saved: registration.saved,
                fingerprint: registration.fingerprint,
              }),
              backend: registration.backend,
              log,
              lock,
              retention: options.retention,
              previewOutputs:
                offered.includes("mori.output.read") &&
                record.operations.includes("mori.output.read"),
            }).pipe(Scope.provide(notebookScope)),
          ).pipe(Effect.onError(() => Scope.close(notebookScope, Exit.void)));

          if (
            record.operations.includes("mori.relation.query") &&
            (!offered.includes("mori.relation.query") || !handle.acceptsRelationQueries)
          ) {
            record = {
              ...record,
              operations: record.operations.filter(
                (op) => op !== "mori.relation.query",
              ),
            };
          }
          if (
            record.operations.includes("mori.relation.export") &&
            (!offered.includes("mori.relation.export") ||
              !handle.acceptsRelationExports)
          ) {
            record = {
              ...record,
              operations: record.operations.filter(
                (op) => op !== "mori.relation.export",
              ),
            };
          }
          if (
            record.operations.includes("mori.sql.selection") &&
            (!offered.includes("mori.sql.selection") || !handle.acceptsSqlSelections)
          ) {
            record = {
              ...record,
              operations: record.operations.filter((op) => op !== "mori.sql.selection"),
            };
          }
          if (
            record.operations.includes("mori.sql.preview") &&
            (!offered.includes("mori.sql.preview") || !handle.acceptsSqlDrafts)
          ) {
            record = {
              ...record,
              operations: record.operations.filter((op) => op !== "mori.sql.preview"),
            };
          }
          if (
            record.operations.includes("mori.sql.catalog") &&
            (!offered.includes("mori.sql.catalog") || !handle.hasSqlCatalog)
          ) {
            record = {
              ...record,
              operations: record.operations.filter((op) => op !== "mori.sql.catalog"),
            };
          }
          if (
            record.operations.includes("mori.sql.catalog.query") &&
            (!offered.includes("mori.sql.catalog.query") ||
              !handle.acceptsSqlCatalogQueries)
          ) {
            record = {
              ...record,
              operations: record.operations.filter(
                (op) => op !== "mori.sql.catalog.query",
              ),
            };
          }
          if (
            record.operations.includes("mori.binding.commit") &&
            (!offered.includes("mori.binding.commit") || !handle.acceptsBindings)
          ) {
            record = {
              ...record,
              operations: record.operations.filter(
                (op) => op !== "mori.binding.commit",
              ),
            };
          }

          yield* locked(
            Effect.sync(() => {
              notebooks.set(id, {
                record,
                handle,
                scope: notebookScope,
                backend: registration.backend,
                fingerprint: registration.fingerprint,
              });
              publish("notebook", record, requestId, id);
            }),
          );

          return handle;
        }).pipe(Effect.ensuring(Effect.sync(() => reserved.delete(id))));
      }),
    );
  });

  /**
   * Removes `listed`, the entry the caller found under `id` before any store work, and
   * only that entry: a notebook registered under the id meanwhile is another one and
   * stays. With `store`, the store first deletes what the notebook holds, and a deletion
   * it refuses stays owed. Once begun, a removal runs to its end.
   */
  const removeEntry = (
    listed: Entry | undefined,
    id: string,
    requestId: string | null,
    store: boolean,
  ) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const owner =
          listed === undefined
            ? undefined
            : projects.get(listed.record.project_id)?.options;
        // The store deletes what holds the notebook while the catalog still lists it, as for
        // `notebook.delete`, and the notebook leaves the catalog whether or not it could.
        const deleted =
          store && listed !== undefined && owner?.delete !== undefined
            ? yield* Effect.exit(owner.delete(listed.record))
            : Exit.void;

        const removed = yield* locked(
          Effect.gen(function* () {
            const found = notebooks.get(id);

            // A notebook registered under the id while the store worked is another one.
            if (found === undefined || found !== listed) {
              return undefined;
            }
            yield* found.handle.dispose(requestId);
            notebooks.delete(id);
            log.append({
              event: "notebook.removed",
              data: requestId === null ? { id } : { id, request_id: requestId },
              notebookId: id,
              runId: null,
            });

            return found;
          }),
        );

        if (removed) {
          yield* Scope.close(removed.scope, Exit.void);
        }

        // A deletion the store refused stays owed: it goes again, further apart each time,
        // until the store takes it or the host closes.
        if (
          Exit.isFailure(deleted) &&
          listed !== undefined &&
          owner?.delete !== undefined
        ) {
          const remove = owner.delete;
          const record = listed.record;

          yield* Effect.gen(function* () {
            for (let round = 0; ; round++) {
              yield* Effect.sleep(Math.min(5000, 100 * 2 ** round));

              if (Exit.isSuccess(yield* Effect.exit(remove(record)))) {
                return;
              }
            }
          }).pipe(Effect.forkIn(scope));
        }
      }),
    );

  const catalogSnapshot = (): Array<StreamLog.Entry> => {
    const entries = [
      StreamLog.snapshot("host", { host: hostObject }, { notebookId: null }),
    ];

    for (const { project } of projects.values()) {
      entries.push(StreamLog.snapshot("project", { project }, { notebookId: null }));
    }

    for (const { record, handle } of notebooks.values()) {
      entries.push(
        StreamLog.snapshot("notebook", { notebook: record }, { notebookId: record.id }),
      );

      for (const item of handle.snapshot("catalog")) {
        entries.push(item);
      }
    }

    return entries;
  };

  const notebookSnapshot = (id: string): Array<StreamLog.Entry> => {
    const found = notebooks.get(id);

    if (!found) {
      return [];
    }

    return [
      StreamLog.snapshot("notebook", { notebook: found.record }, { notebookId: id }),
      ...found.handle.snapshot(),
    ];
  };

  const events = Effect.fnUntraced(function* (request: EventsRequest) {
    if (request.cursor === "") {
      return yield* new Problems.InvalidRequestProblem({
        detail: "Last-Event-ID is empty",
      });
    }

    if (request.runId === "") {
      return yield* new Problems.InvalidRequestProblem({ detail: "run_id is empty" });
    }

    let kinds: Set<string> | null = null;

    if (request.kinds) {
      kinds = new Set(request.kinds.split(",").filter((kind) => kind !== ""));
      const unknown = [...kinds].filter((kind) => !kindNames.has(kind));

      if (unknown.length > 0) {
        return yield* new Problems.InvalidRequestProblem({
          detail: `kinds has no kind named ${unknown.sort().join(", ")}`,
        });
      }
    }

    const notebookId = request.notebookId;

    if (notebookId === undefined) {
      return StreamLog.open(log, {
        lock,
        cursor: request.cursor,
        filter: StreamLog.catalog(kinds),
        snapshot: catalogSnapshot,
      });
    }

    yield* entry(notebookId);

    return StreamLog.open(log, {
      lock,
      cursor: request.cursor,
      filter: { notebookId, kinds, runId: request.runId ?? null },
      snapshot: () => notebookSnapshot(notebookId),
      acquire: Effect.suspend(() => {
        const found = notebooks.get(notebookId);

        return found ? found.handle.attach(request.attachment ?? {}) : Effect.void;
      }),
    });
  });

  const capabilities = {
    operations: () => offered,
    permits: (id: string) => notebooks.get(id)?.record.operations,
  };

  const mutate = <A, E>(
    operation: string,
    notebookId: string | null,
    key: string | null,
    payload: unknown,
    work: Effect.Effect<A, E>,
    hooks?: Idempotency.Hooks<A>,
  ): Effect.Effect<A, E | Idempotency.Rejection> =>
    key === null
      ? Effect.andThen(Idempotency.check(capabilities, { operation, notebookId }), work)
      : receipts.execute({ operation, notebookId, key, payload }, work, hooks);

  const withNotebook = <A, E>(
    id: string,
    f: (handle: Notebook.Handle) => Effect.Effect<A, E>,
  ) => Effect.flatMap(entry(id), (found) => f(found.handle));

  const lifecycle = (id: string) => ({
    settled: (runtime: Protocol.Runtime) =>
      Effect.flatMap(entry(id), (found) => found.handle.awaitRuntime(runtime.id)).pipe(
        Effect.ignore,
      ),
  });

  /** A stop settles once its runtime has ended or left the notebook. */
  const stopped = (id: string) => ({
    settled: (runtime: Protocol.Runtime) =>
      Effect.flatMap(entry(id), (found) => found.handle.awaitEnded(runtime.id)).pipe(
        Effect.ignore,
      ),
  });

  const runHooks = (id: string): Idempotency.Hooks<Protocol.Run> => {
    let latest: Protocol.Run | undefined;

    return {
      settled: (run) =>
        Effect.flatMap(entry(id), (found) => found.handle.awaitRun(run.id)).pipe(
          Effect.tap((completed) =>
            Effect.sync(() => {
              latest = completed;
            }),
          ),
          Effect.ignore,
        ),
      current: (run) =>
        Effect.map(
          Effect.flatMap(entry(id), (found) => found.handle.run(run.id)),
          (current) => current ?? latest ?? run,
        ).pipe(Effect.orElseSucceed(() => latest ?? run)),
    };
  };

  const host: Interface = {
    operations: offered,
    lock,
    log,
    addProject: (added, projectOptions) =>
      locked(
        Effect.sync(() => {
          const previous = projects.get(added.id)?.project;
          projects.set(added.id, { project: added, options: guarded(projectOptions) });

          if (JSON.stringify(previous) !== JSON.stringify(added)) {
            publish("project", added, null, null);
          }
        }),
      ),
    registerNotebook: (registration) =>
      register(registration, registration.requestId ?? null),
    forkNotebook: (sourceId, forkOptions = {}) =>
      Effect.gen(function* () {
        const source = yield* entry(sourceId);
        const state = yield* source.handle.document;

        return yield* register(
          {
            projectId: forkOptions.projectId ?? source.record.project_id,
            name: forkOptions.name ?? `${source.record.name} (fork)`,
            path: null,
            operations: source.record.operations,
            cells: [...state.cells.values()].map(Document.cellInput),
            appConfig: state.appConfig,
            fingerprint: source.fingerprint,
            backend: forkOptions.backend ?? source.backend,
          },
          null,
        );
      }),
    removeNotebook: (id, options = {}) =>
      removeEntry(
        notebooks.get(id),
        id,
        options.requestId ?? null,
        options.store ?? false,
      ),
    notebook: (id) =>
      entry(id).pipe(
        Effect.tap(({ handle }) => handle.markUsed),
        Effect.map(({ handle }) => handle),
      ),
    record: (id) => notebooks.get(id)?.record,
    events,
    follow: (notebookId, deliver) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const filter: StreamLog.Filter = { notebookId, kinds: null, runId: null };

        // Following under the lock means no change lands between the check and the
        // first event the follower sees.
        yield* locked(
          Effect.gen(function* () {
            const { handle } = yield* entry(notebookId);
            yield* Scope.provide(
              log.follow((appended) => {
                if (StreamLog.matches(appended, filter)) {
                  deliver(appended);
                }
              }),
              scope,
            );
            yield* handle.markUsed;
          }),
        );
      }),
    check: (operation, notebookId) =>
      Idempotency.check(capabilities, { operation, notebookId }),
    queryRelation: (notebookId, executionId, revision, query) =>
      Effect.andThen(
        Idempotency.check(capabilities, {
          operation: "mori.relation.query",
          notebookId,
        }),
        withNotebook(notebookId, (handle) =>
          handle.queryRelation(executionId, revision, query),
        ),
      ),

    exportRelation: (notebookId, executionId, revision, selection, destination) =>
      Effect.andThen(
        Idempotency.check(capabilities, {
          operation: "mori.relation.export",
          notebookId,
        }),
        withNotebook(notebookId, (handle) =>
          handle.exportRelation(executionId, revision, selection, destination),
        ),
      ),

    sqlSources: (projectId) =>
      Effect.flatMap(sqlProject(projectId, "mori.sql.sources"), (sql) => sql.sources),
    sqlJoin: (projectId, selection, key) =>
      mutate(
        "mori.sql.join",
        null,
        key,
        { projectId, selection },
        Effect.flatMap(sqlProject(projectId, "mori.sql.join"), (sql) =>
          sql.join(selection, key),
        ),
      ),

    fileFormats: (projectId) =>
      Effect.map(importer(projectId), (files) => ({
        formats: files.formats,
        max_bytes: maxUploadBytes,
      })),
    checkImport: (projectId) => importer(projectId).pipe(Effect.asVoid),

    importFile: (file) =>
      Effect.suspend(() => {
        if (file.bytes.byteLength === 0 || file.bytes.byteLength > maxUploadBytes) {
          return Effect.fail(
            new Problems.InvalidRequestProblem({
              detail: `The file must contain between 1 and ${maxUploadBytes} bytes`,
            }),
          );
        }
        return mutate(
          "mori.file.import",
          null,
          file.key,
          {
            projectId: file.projectId,
            filename: file.filename,
            digest: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
          },
          Effect.flatMap(importer(file.projectId), (files) => files.import(file)),
        );
      }),

    create: ({ key, body }) =>
      mutate(
        "notebook.create",
        null,
        key,
        body,
        Effect.gen(function* () {
          const { project: target, options: projectOptions } = yield* project(
            body.project_id,
          );

          if (!target.operations.includes("notebook.create")) {
            return yield* new Problems.ForbiddenProblem({
              detail: `Project ${target.id} does not allow notebook.create`,
            });
          }

          let seed: Seed;

          if (projectOptions.create) {
            seed = yield* projectOptions.create({ path: body.path, name: body.name });
          } else if (target.root !== null) {
            return yield* new Problems.ConflictProblem({
              detail: `Project ${target.id} does not create files`,
            });
          } else if (body.path !== undefined) {
            return yield* new Problems.InvalidRequestProblem({
              detail: "A project without a root has no paths",
            });
          } else if (body.name === undefined || body.name === "") {
            return yield* new Problems.InvalidRequestProblem({
              detail: "A project without a root requires a name",
            });
          } else {
            seed = { path: null, name: body.name };
          }

          const created = yield* register(
            {
              projectId: target.id,
              name: seed.name,
              path: seed.path,
              cells: seed.cells,
              appConfig: seed.appConfig,
              saved: seed.saved ?? projectOptions.create !== undefined,
              operations: seed.operations,
              fingerprint: projectOptions.fingerprint,
              backend: projectOptions.backend,
            },
            key,
          ).pipe(
            Effect.catchTag("BackendError", (error) =>
              Effect.fail(new Problems.InternalProblem({ detail: error.message })),
            ),
          );

          const record = notebooks.get(created.id)?.record;

          if (!record) {
            return yield* notFound(created.id);
          }

          return record;
        }),
      ),

    delete: ({ key, notebookId }) =>
      mutate(
        "notebook.delete",
        notebookId,
        key,
        { notebookId },
        Effect.gen(function* () {
          const found = yield* entry(notebookId);
          const owner = projects.get(found.record.project_id)?.options;

          // The reservation refuses starts while the store removes the notebook, and
          // is released when the store fails, so the notebook stays usable. From the
          // reservation on, no interruption splits the deletion: the notebook leaves
          // the catalog unless the store refused, and only the entry found here leaves.
          yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              yield* holding(restore, found.handle.reserveDeletion());

              if (owner?.delete) {
                yield* owner
                  .delete(found.record)
                  .pipe(
                    Effect.onError(() =>
                      locked(Effect.sync(() => found.handle.releaseDeletion())),
                    ),
                  );
              }

              yield* removeEntry(found, notebookId, key, false);
            }),
          );
        }),
      ),

    update: ({ key, notebookId, body }) =>
      mutate(
        "notebook.update",
        notebookId,
        key,
        { notebookId, body },
        Effect.gen(function* () {
          const found = yield* entry(notebookId);
          const owner = projects.get(found.record.project_id);
          let next: Pick<Seed, "path" | "name">;

          if (owner?.options.update) {
            next = yield* owner.options.update(found.record, body);
          } else if (body.path !== undefined) {
            return yield* (owner?.project.root ?? null) === null
              ? new Problems.InvalidRequestProblem({
                  detail: "A project without a root has no paths",
                })
              : new Problems.ConflictProblem({
                  detail: `Project ${found.record.project_id} does not move files`,
                });
          } else {
            next = { path: found.record.path, name: body.name ?? found.record.name };
          }

          return yield* locked(
            Effect.sync(() => {
              const record = { ...found.record, path: next.path, name: next.name };

              if (JSON.stringify(record) !== JSON.stringify(found.record)) {
                found.record = record;
                publish("notebook", record, key, notebookId);
              }

              return found.record;
            }),
          );
        }),
      ),

    open: ({ key, notebookId }) =>
      mutate(
        "notebook.open",
        notebookId,
        key,
        { notebookId },
        Effect.gen(function* () {
          const found = yield* entry(notebookId);
          const owner = projects.get(found.record.project_id)?.options;

          if (!owner?.open) {
            return yield* new Problems.ConflictProblem({
              detail: "This host has no interface to show notebooks in",
            });
          }

          return { url: yield* owner.open(found.record) };
        }),
      ),

    edit: ({ key, notebookId, body }) =>
      mutate(
        "notebook.edit",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) => handle.edit(body.changes, key)),
      ),

    save: ({ key, notebookId, body }) =>
      mutate(
        "notebook.save",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) =>
          handle.save({
            ifMatch: body.ifMatch,
            decisions: body.decisions,
            requestId: key,
          }),
        ),
      ),

    emit: ({ key, notebookId, body }) =>
      mutate(
        "notebook.emit",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) => handle.emit(body, key)),
      ),

    start: ({ key, notebookId, body }) =>
      mutate(
        "runtime.start",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) => handle.start(key, body.decisions)),
        {
          settled: (reply) =>
            reply.started ? lifecycle(notebookId).settled(reply.runtime) : Effect.void,
        },
      ),

    stop: ({ key, notebookId }) =>
      mutate(
        "runtime.stop",
        notebookId,
        key,
        { notebookId },
        withNotebook(notebookId, (handle) => handle.stop(key)),
        stopped(notebookId),
      ),

    restart: ({ key, notebookId }) =>
      mutate(
        "runtime.restart",
        notebookId,
        key,
        { notebookId },
        withNotebook(notebookId, (handle) => handle.restart(key)),
        lifecycle(notebookId),
      ),

    commitBinding: ({ key, notebookId, body }) =>
      mutate(
        "mori.binding.commit",
        notebookId,
        key,
        body,
        withNotebook(notebookId, (handle) => handle.commitBinding(body.id, body, key)),
      ),
    run: ({ key, notebookId, body }) =>
      mutate(
        "runtime.run",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) => handle.runCells(body.cells, key)),
        runHooks(notebookId),
      ),

    execute: ({ key, notebookId, body }) =>
      mutate(
        "runtime.execute",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) => handle.execute(body.code, key)),
        runHooks(notebookId),
      ),

    interrupt: ({ key, notebookId }) =>
      mutate(
        "runtime.interrupt",
        notebookId,
        key,
        { notebookId },
        withNotebook(notebookId, (handle) => handle.interrupt(key)),
      ),

    cancel: ({ key, notebookId, body }) =>
      mutate(
        "runtime.cancel",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) => handle.cancel(body.runId, key)),
      ),

    reply: ({ key, notebookId, body }) =>
      mutate(
        "input.reply",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) =>
          handle.replyInput(body.inputId, body.value, key),
        ),
      ),
  };

  return host;
});

/** Provides a {@link Service} whose notebooks close with the layer. */
export const layer = (options: Options = {}) => Layer.effect(Service, make(options));
