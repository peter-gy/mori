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
import type { Duration, Stream } from "effect";
import { Context, Effect, Exit, Layer, Option, Scope, Semaphore } from "effect";
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import type * as Bindings from "@mori/protocol/Bindings";
import type * as Guide from "@mori/protocol/Guide";
import type * as Relations from "@mori/protocol/Relations";
import type * as Backend from "./Backend.ts";
import type * as Feature from "./Feature.ts";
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
  "mori.notebook.configure",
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
  /** The features the host serves beside the core routes. */
  readonly features: ReadonlyArray<Feature.Feature>;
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
  /**
   * Answers the service under `key` of a project whose record lists `operation`.
   *
   * Fails with `NotFoundProblem` for an unknown project, and with `ForbiddenProblem`
   * when the project does not list `operation` or offers no such service.
   */
  readonly project: <I, S>(
    id: string,
    operation: string,
    key: Context.Key<I, S>,
  ) => Effect.Effect<S, Problems.NotFoundProblem | Problems.ForbiddenProblem>;
  /**
   * Runs a feature's mutation under the host's receipts, as the core mutations run.
   *
   * The operation must be offered, and permitted by the notebook when it names one. A
   * retry with the same key and payload answers the first outcome, and a reused key
   * with another payload is refused. A null key runs `work` once without a receipt.
   */
  readonly mutate: <A, E>(
    request: {
      readonly operation: string;
      readonly notebookId: string | null;
      readonly key: string | null;
      readonly payload: unknown;
    },
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | Idempotency.Rejection>;
  /** Answers `501` or `403` for a mutation before its request is decoded. */
  readonly check: (
    operation: string,
    notebookId: string | null,
  ) => Effect.Effect<void, Problem>;

  readonly create: (call: {
    readonly key: string | null;
    readonly body: Protocol.Of<typeof Schemas.CreateNotebookRequest>;
  }) => Effect.Effect<Protocol.NotebookRecord, Problem>;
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
  /** Replaces app config keys if the app config is still the one the client read. */
  readonly configure: (
    call: Call<{
      readonly baseEtag: string;
      readonly set: Readonly<Record<string, Protocol.Json | null>>;
    }>,
  ) => Effect.Effect<Protocol.EditResponse, Problem>;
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
  new Problems.NotFoundProblem({ detail: `No document ${id}` });

/** `handler`, called inside its effect, so one that throws fails that effect instead. */
const suspended = <Args extends ReadonlyArray<unknown>, A, E>(
  handler: ((...args: Args) => Effect.Effect<A, E>) | undefined,
) =>
  handler === undefined
    ? undefined
    : (...args: Args) => Effect.suspend(() => handler(...args));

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
});

/** How much of a project's `AGENTS.md` a guide carries. */
const agentsLimit = 16_000;

/**
 * The text of the `AGENTS.md` at a project's root, and its size and time to tell a later
 * read whether it changed, or null when there is none.
 */
const readAgents = (root: string) => {
  const path = NodePath.join(root, "AGENTS.md");
  try {
    const stat = NodeFs.statSync(path);
    if (!stat.isFile()) {
      return null;
    }
    const text = NodeFs.readFileSync(path, "utf8").slice(0, agentsLimit).trim();
    return text === "" ? null : { text, read: `${stat.size}:${stat.mtimeMs}` };
  } catch {
    return null;
  }
};

/** Builds a host whose notebooks live in the current scope. */
export const make = Effect.fnUntraced(function* (options: Options = {}) {
  const scope = yield* Scope.Scope;
  const lock = yield* Semaphore.make(1);

  const log = yield* StreamLog.make({
    history: options.history,
    backlog: options.backlog,
  });

  const offered: ReadonlyArray<string> = options.operations ?? operations;
  const features = options.features ?? [];
  // Routes that address no notebook, such as `notebook.create`, belong to projects.
  const projectOperations = new Set(
    [Protocol.Api, ...features.map((feature) => feature.api)]
      .flatMap(Protocol.routes)
      .flatMap((route) =>
        route.path.includes("/:notebook_id") ? [] : [route.operation],
      ),
  );
  const hostObject: Protocol.HostObject = { operations: [...offered] };
  const declared = options.guides ?? [];
  /** Each project's `AGENTS.md` guide, and the file's size and time it was read at. */
  const projectGuides = new Map<string, { guide: Guide.Guide; read: string }>();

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

  /**
   * Reads each project's `AGENTS.md` and publishes what changed: a new or edited file as
   * its `project` guide, and a removed one as `mori.guide.removed`. Runs under the lock.
   */
  const refreshGuides = () => {
    for (const { project: listed } of projects.values()) {
      const id = `project:${listed.id}`;
      const found = listed.root === null ? null : readAgents(listed.root);
      const known = projectGuides.get(listed.id);
      if (found === null) {
        if (known !== undefined) {
          projectGuides.delete(listed.id);
          log.append({
            event: "mori.guide.removed",
            data: { id },
            notebookId: null,
            runId: null,
          });
        }
        continue;
      }
      if (known?.read === found.read) {
        continue;
      }
      const guide: Guide.Guide = {
        id,
        layer: "project",
        project_id: listed.id,
        languages: null,
        source: "AGENTS.md",
        title: `Project ${listed.name}`,
        body: found.text,
      };
      projectGuides.set(listed.id, { guide, read: found.read });
      log.append({
        event: "mori.guide",
        data: { "mori.guide": guide },
        notebookId: null,
        runId: null,
      });
    }
  };

  // The file can change at any time, so the host looks at it every second.
  yield* Effect.forkIn(
    Effect.forever(
      Effect.andThen(Effect.sleep("1 second"), locked(Effect.sync(refreshGuides))),
    ),
    scope,
  );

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
          offered.filter((operation) => !projectOperations.has(operation))),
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
                  detail: `Document ${id} is already in the catalog`,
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
              exportRelations:
                offered.includes("mori.relation.export") &&
                record.operations.includes("mori.relation.export"),
            }).pipe(Scope.provide(notebookScope)),
          ).pipe(Effect.onError(() => Scope.close(notebookScope, Exit.void)));

          // An operation the engine cannot serve leaves the record, as does one the
          // host does not offer among those that depend on the engine.
          const served = new Map([
            ["mori.relation.query", handle.acceptsRelationQueries],
            ["mori.relation.export", handle.acceptsRelationExports],
            ["mori.binding.commit", handle.acceptsBindings],
            ...features.flatMap((feature) =>
              Object.entries(feature.operations).map(
                ([operation, serves]) => [operation, serves(handle.services)] as const,
              ),
            ),
          ]);
          record = {
            ...record,
            operations: record.operations.filter(
              (operation) =>
                (served.get(operation) ?? true) &&
                (!served.has(operation) || offered.includes(operation)),
            ),
          };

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

    for (const guide of [
      ...declared,
      ...[...projectGuides.values()].map(({ guide }) => guide),
    ]) {
      entries.push(
        StreamLog.snapshot("mori.guide", { "mori.guide": guide }, { notebookId: null }),
      );
    }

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
    features,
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
          refreshGuides();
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
    project: (id, operation, key) =>
      Effect.flatMap(project(id), ({ project: target, options: projectOptions }) => {
        const service = Context.getOption(
          projectOptions.services ?? Context.empty(),
          key,
        );
        return target.operations.includes(operation) && Option.isSome(service)
          ? Effect.succeed(service.value)
          : Effect.fail(
              new Problems.ForbiddenProblem({
                detail: `Project ${id} does not allow ${operation}`,
              }),
            );
      }),
    mutate: ({ operation, notebookId, key, payload }, work) =>
      mutate(operation, notebookId, key, payload, work),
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
              detail: "This host has no interface to show documents in",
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

    configure: ({ key, notebookId, body }) =>
      mutate(
        "mori.notebook.configure",
        notebookId,
        key,
        { notebookId, body },
        withNotebook(notebookId, (handle) =>
          handle.configure(body.baseEtag, body.set, key),
        ),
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

/**
 * Builds a layer that provides a host, such as an engine's, in the current scope and
 * answers the host. Closing the scope stops it.
 */
export const build = <E>(
  host: Layer.Layer<Service, E>,
): Effect.Effect<Interface, E, Scope.Scope> =>
  Effect.map(Layer.build(host), (context) => Context.get(context, Service));
