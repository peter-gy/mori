/**
 * Follows one notebook and drives it: edits, runs, and its runtime.
 *
 * {@link Live} is a stream query keyed by {@link Target}. Every view of the same
 * notebook reads the same entry, so one stream feeds them all and they see each event
 * in the same render. While the stream is open the host lists this page as attached.
 *
 * The commands send the notebook's operations through the gateway. {@link Edit}
 * applies a group of document changes atomically, {@link Submit} writes a cell's code,
 * runs it and saves the document, {@link Save} writes the document to
 * storage, {@link Run} runs cells and lets the runtime's settings pick their
 * dependents, {@link Reply} answers an execution's input, {@link Control} starts,
 * stops, restarts or interrupts the runtime, and {@link Cancel} ends one run. Their
 * progress and results arrive on the stream, like any other client's.
 *
 * @example
 * ```ts
 * import { Command } from "effect/ui";
 * import * as Notebook from "@mori/view/Notebook";
 * import * as Snapshot from "@mori/view/Snapshot";
 *
 * const nudge = Notebook.Edit.make({
 *   target,
 *   read: Snapshot.read(snapshot),
 *   changes: [{ kind: "replace_cell", cell: { id: cell.id, code: "growth = 0.09" } }],
 * }).pipe(
 *   Command.match({
 *     onSuccess: () => Message.SucceededEdit({ cell: cell.id }),
 *     onFailure: (error) => Message.FailedOperation({ reason: error.title }),
 *   }),
 * );
 * ```
 *
 * @module
 */
import { EventUnreadable, NotebookRemoved, StreamRefused } from "@mori/clients/Client";
import type { Problem, Result as Answer } from "@mori/clients/Client";
import type { StaleBindingProblem } from "@mori/protocol/Bindings";
import { Commit } from "@mori/protocol/Bindings";
import * as Canvas from "@mori/protocol/Canvas";
import * as Results from "@mori/protocol/Results";
import * as Protocol from "@mori/protocol/Schemas";
import * as Sql from "@mori/protocol/Sql";
import type * as Trials from "@mori/protocol/Trials";
import { Command, Query } from "effect/ui";
import * as EditPlan from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";
import {
  Cause,
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  RcMap,
  Redacted,
  Result,
  Schema,
  Stream,
} from "effect";
import type * as Scope from "effect/Scope";
import { AsyncResult } from "effect/reactivity";
import * as CanvasWrites from "./CanvasWrites.ts";
import * as Clients from "./Clients.ts";
import * as Gateway from "./Gateway.ts";
import * as Snapshot from "./Snapshot.ts";
import * as TabStorage from "./TabStorage.ts";
import * as Transient from "./Transient.ts";

/** One notebook of one host, by the host's gateway id and the notebook's id. */
export const Target = Schema.Struct({ host: Schema.String, notebook: Schema.String });
export type Target = typeof Target.Type;

/** The notebook's stream stopped, with a sentence for the person who was watching it. */
export class Disconnected extends Schema.TaggedError<Disconnected>()(
  "@mori/view/NotebookDisconnected",
  {
    /** `removed` when the host says it has no such notebook, `failed` for anything else. */
    reason: Schema.Literals(["removed", "failed"]),
    message: Schema.String,
  },
) {}

/** The problem a host answers for a notebook it does not have. */
const notFound = "urn:marimo:problem:not-found";

/** Says why a session's stream stopped. */
const disconnected = (error: unknown) => {
  if (Schema.is(NotebookRemoved)(error)) {
    return new Disconnected({
      reason: "removed",
      message: "This document was deleted from its host.",
    });
  }
  if (Schema.is(StreamRefused)(error) && error.reason === notFound) {
    return new Disconnected({
      reason: "removed",
      message: "This document is no longer on its host.",
    });
  }
  return new Disconnected({
    reason: "failed",
    message: Schema.is(EventUnreadable)(error)
      ? `The host sent a "${error.event}" event that this version of Mori cannot read, so the page stopped following the document. Update Mori, then reload.`
      : "The document's stream stopped.",
  });
};

/** The reason a {@link Live} result failed, for a view to show in place of the notebook. */
export const stopped = (
  result: AsyncResult.Failure<unknown, Disconnected>,
): Disconnected =>
  Option.getOrElse(Cause.findErrorOption(result.cause), () => disconnected(undefined));

/** A choice a host needs before it completes an operation, with the options it offers. */
export const Decision = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  options: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
});
export type Decision = typeof Decision.Type;

/** The host refused an operation, with its problem, or never confirmed it. */
export class OperationFailed extends Schema.TaggedError<OperationFailed>()(
  "@mori/view/OperationFailed",
  {
    operation: Schema.String,
    /** The HTTP status, or 0 when nobody knows whether the host did the work. */
    status: Schema.Number,
    title: Schema.String,
    detail: Schema.NullOr(Schema.String),
    /** Set for a stale edit precondition: the cell whose etag changed. */
    cell: Schema.NullOr(Schema.String),
    /**
     * Set for a stale precondition: the etag the host holds now, the cell's for an
     * edit or a run and the document's for a save. Null when the cell is gone.
     */
    current: Schema.NullOr(Schema.String),
    /** The live binding at the time a commit failed its revision check. */
    binding: Schema.optional(Schema.NullOr(Snapshot.Binding)),
    /**
     * The choices the host needs before it completes the operation, such as whether
     * a save reloads or overwrites a file that changed on disk. Empty for any other
     * problem.
     */
    decisions: Schema.Array(Decision),
  },
) {}

/** Views and runtime commands share one attachment for each open notebook. */
class Sessions extends Context.Service<
  Sessions,
  RcMap.RcMap<Target, Session.NotebookSession>
>()("@mori/view/Notebook/Sessions") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return yield* RcMap.make({
        lookup: ({ host, notebook }: Target) =>
          Effect.acquireRelease(
            Effect.sync(
              () =>
                new Session.NotebookSession(
                  Clients.of(gateway, host).notebook(notebook),
                ),
            ),
            (session) => Effect.sync(() => session.close()),
          ),
      });
    }),
  );
}

/**
 * How long the first snapshot may take to arrive whole, in milliseconds, before a view
 * draws the part that came.
 */
const firstDraw = 300;

/** How long the events of a run may take to settle before a view draws them, in milliseconds. */
const burst = 24;

/**
 * Follows a session's states as a stream, newest state first when the consumer lags.
 *
 * A host sends a notebook's cells before their results. Drawn as they come, the results
 * would push the cells under them down the page, so the first states wait for `ready`,
 * or for {@link firstDraw} from a host that takes longer.
 *
 * The session closes when the stream ends, and the stream fails with {@link Disconnected} when
 * the session stops on its own.
 */
const follow = (open: Effect.Effect<Session.NotebookSession, never, Scope.Scope>) =>
  Stream.callback<Session.NotebookState, Disconnected>(
    Effect.fnUntraced(function* (queue) {
      const session = yield* open;
      let live = false;
      /** Whether the page has shown a whole snapshot. */
      let whole = false;
      let pending = false;
      let earliest = 0;
      let ended = 0;
      let frame: number | undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => {
        if (frame !== undefined) {
          globalThis.cancelAnimationFrame(frame);
        }
        clearTimeout(timeout);
        frame = undefined;
        pending = false;
      };
      const flush = () => {
        cancel();
        live = session.state.phase === "live";
        whole ||= live;
        Queue.offerUnsafe(queue, session.state);
      };
      const onFrame = (now: number) => {
        if (now >= earliest) {
          flush();
        } else {
          frame = globalThis.requestAnimationFrame(onFrame);
        }
      };
      const fail = () => {
        cancel();
        Queue.failCauseUnsafe(queue, Cause.fail(disconnected(session.error)));
      };
      yield* Effect.acquireRelease(
        // The state is taken in the step that subscribes. The page can pause between two
        // steps, and a whole snapshot that arrives in such a pause would go unheard.
        Effect.sync(() => {
          const stop = session.subscribe((event) => {
            if (session.error !== undefined) {
              fail();
            } else if (event?.event === "ready") {
              // A stream that drops right after `ready` leaves the live state for one tick.
              // Consumers that end on a live state, such as ScratchRun, must still see it.
              flush();
            } else if (!pending && !whole) {
              pending = true;
              timeout = setTimeout(flush, firstDraw);
            } else if (!pending) {
              pending = true;
              // Give a live execution burst time to settle before drawing its latest state.
              earliest = performance.now() + (live ? burst : 0);
              frame = globalThis.requestAnimationFrame?.(onFrame);
              // Background tabs pause animation frames. Their subscribers still need the latest state.
              timeout = setTimeout(flush, 40);
            }
            if (event?.event === "run" && event.data.run.state.status === "completed") {
              // Nothing more comes of the burst, and a slider waits for this state to
              // send where it stands now. Runs that end in a row share a frame.
              earliest = 0;
              if (whole && performance.now() - ended >= burst) {
                ended = performance.now();
                flush();
              }
            }
          });
          if (session.error === undefined) {
            flush();
          } else {
            fail();
          }
          return stop;
        }),
        (stop) =>
          Effect.sync(() => {
            stop();
            cancel();
          }),
      );
    }),
    { bufferSize: 1, strategy: "sliding" },
  ).pipe(Stream.map(Snapshot.projector()));

/** The live state of a notebook. */
export class Live extends Query.StreamService<Live>()("@mori/view/Notebook/Live", {
  args: Target,
  success: Snapshot.Snapshot,
  error: Disconnected,
  idleTimeToLive: "3 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const sessions = yield* Sessions;
      return (target) => follow(RcMap.get(sessions, target));
    }),
  ).pipe(Layer.provide(Sessions.layer));
}

/** Observes one accepted run until its retained record leaves the host. */
export class ScratchRun extends Query.StreamService<ScratchRun>()(
  "@mori/view/Notebook/ScratchRun",
  {
    args: { target: Target, run: Schema.String },
    success: Snapshot.Snapshot,
    error: Disconnected,
    idleTimeToLive: 0,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target, run }) =>
        follow(
          Effect.acquireRelease(
            Effect.sync(
              () =>
                new Session.NotebookSession(
                  Clients.of(gateway, target.host).notebook(target.notebook),
                  { runId: run },
                ),
            ),
            (session) => Effect.sync(() => session.close()),
          ),
        ).pipe(
          Stream.takeUntil(
            (snapshot) =>
              snapshot.phase === "live" &&
              snapshot.connection === "connected" &&
              !snapshot.runs.some((item) => item.id === run),
          ),
        );
    }),
  );
}

/**
 * The snapshot of a {@link Live} result a view may act on, or undefined while there is
 * none.
 *
 * A stream sends a notebook's cells before their results, so until its snapshot is
 * `live` every cell looks unexecuted. A query switching to another notebook keeps the
 * previous one's snapshot while `waiting`. Commands chosen from either, such as
 * running every stale cell, would act on cells that are current or not in the target.
 */
export function ready(
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, Disconnected>,
): Snapshot.Snapshot | undefined {
  if (!AsyncResult.isSuccess(result) || result.waiting) {
    return undefined;
  }
  const snapshot: Snapshot.Snapshot = result.value;

  return snapshot.phase === "live" && snapshot.connection === "connected"
    ? snapshot
    : undefined;
}

/**
 * Lets work go on after the component that asked for it is gone.
 *
 * A command ends with its component, so closing a pane would otherwise drop the save of
 * an edit the host had taken. The work belongs to the scope this is made in, a command's
 * layer, and the component only stops waiting for it.
 */
const lasting = Effect.map(
  Effect.scope,
  (scope) =>
    <A, E>(work: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      Effect.flatMap(Effect.forkIn(work, scope), Fiber.join),
);

type NotebookProblem = Problem | StaleBindingProblem;

const failure = (operation: string, problem: NotebookProblem, status: number) => {
  const stale = problem._tag === "PreconditionFailedProblem";

  const data = {
    operation,
    status,
    title: problem.title,
    detail: problem.detail ?? null,
    cell: stale ? (problem.cell?.id ?? null) : null,
    current: stale
      ? operation === "notebook.save"
        ? problem.document.etag
        : (problem.cell?.etag ?? null)
      : null,
    decisions: problem._tag === "DecisionRequiredProblem" ? problem.decisions : [],
  };
  return problem._tag === "StaleBindingProblem"
    ? new OperationFailed({ ...data, binding: problem.binding })
    : new OperationFailed(data);
};

const unreachable = (operation: string) =>
  new OperationFailed({
    operation,
    status: 0,
    title: "The host could not be reached",
    detail: null,
    cell: null,
    current: null,
    decisions: [],
  });

const unconfirmed = (operation: string) =>
  new OperationFailed({
    operation,
    status: 0,
    title: "The host did not confirm this",
    detail: "It may already be done. Check the document before you try again.",
    cell: null,
    current: null,
    decisions: [],
  });

const attempt = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Answer<T, NotebookProblem>>,
) =>
  Effect.tryPromise({
    try: (signal) => request(signal),
    catch: () => unconfirmed(operation),
  });

const settle =
  (operation: string) =>
  <T>(result: Answer<T, NotebookProblem>) =>
    result.ok
      ? Effect.succeed(result.data)
      : Effect.fail(failure(operation, result.problem, result.status));

const send = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Answer<T, NotebookProblem>>,
) => attempt(operation, request).pipe(Effect.flatMap(settle(operation)));

/** Sends a read that changes nothing on the host, again after a transient failure. */
const read = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Answer<T, NotebookProblem>>,
) =>
  Transient.retry(request).pipe(
    Effect.mapError(() => unreachable(operation)),
    Effect.flatMap(settle(operation)),
  );

const start = (session: Session.NotebookSession) =>
  Session.readyRuntime(session, {
    decide: ({ decisions }) =>
      Object.fromEntries(
        decisions.flatMap((decision) =>
          decision.options[0] === undefined
            ? []
            : [[decision.id, decision.options[0].id]],
        ),
      ),
  }).pipe(
    Effect.mapError((error) =>
      error.problem === null
        ? new OperationFailed({
            operation: "runtime.start",
            status: 0,
            title: error.message,
            detail: null,
            cell: null,
            current: null,
            decisions: [],
          })
        : failure("runtime.start", error.problem, error.problem.status),
    ),
  );

/** Shares the catalog read between an explorer and editors on the same notebook. */
export function catalogArgs(
  target: Target,
  snapshot: Snapshot.Snapshot | undefined,
  refresh = 0,
) {
  if (!snapshot?.operations.includes("mori.sql.catalog")) {
    return undefined;
  }
  const last = snapshot.runs
    .filter((run) => run.completedAt !== null)
    .reduce<Snapshot.Run | undefined>(
      (newest, run) =>
        newest === undefined || (run.completedAt ?? 0) > (newest.completedAt ?? 0)
          ? run
          : newest,
      undefined,
    );
  const session = snapshot.runtime?.status === "ready" ? snapshot.runtime.id : "";
  return { target, revision: last?.id ?? "", session, refresh };
}

/**
 * Reads the latest database schema for a SQL notebook.
 *
 * The read is sent again after a transient failure, such as the gateway answering
 * 502 while the host restarts, and fails only once {@link Transient.retry} gives up.
 */
export class SqlCatalog extends Query.Service<SqlCatalog>()(
  "@mori/view/Notebook/SqlCatalog",
  {
    args: {
      target: Target,
      revision: Schema.String,
      session: Schema.String,
      refresh: Schema.Number,
    },
    success: Sql.Catalog,
    error: OperationFailed,
    staleTime: "30 seconds",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target }) =>
        read("mori.sql.catalog", (signal) =>
          Clients.of(gateway, target.host)
            .notebook(target.notebook)
            .sqlCatalog({ signal }),
        );
    }),
  );
}

/** A cell as an accepted edit left it. */
export const Revision = Schema.Struct({
  id: Schema.String,
  etag: Schema.String,
  /** The document version that last changed the cell. */
  version: Schema.Number,
});
export type Revision = typeof Revision.Type;

/** What a host answered an accepted edit with, before its events reach the stream. */
export const Accepted = Schema.Struct({
  /** The document's etag at the edit's revision or a later one. */
  document: Schema.String,
  /**
   * The document's version then. The stream shows the edit once its document has this
   * version or a later one. An etag cannot tell, since it names content and someone may
   * take the edit back before the page draws it.
   */
  version: Schema.Number,
  /** Each cell the edit touched and kept. */
  cells: Schema.Array(Revision),
});
export type Accepted = typeof Accepted.Type;

/** `cell` as an accepted edit left it, or undefined when it didn't keep the cell. */
export const revisionOf = (accepted: Accepted, cell: string): Revision | undefined =>
  accepted.cells.find((entry) => entry.id === cell);

/** The request that makes `changes`, planned against the notebook's session. */
const plan = Effect.fnUntraced(function* (
  session: Session.NotebookSession,
  {
    read,
    changes,
  }: {
    readonly read: EditPlan.Read;
    readonly changes: ReadonlyArray<EditPlan.Change>;
  },
) {
  const state = yield* Effect.tryPromise({
    try: () => session.waitFor(({ phase }) => phase === "live"),
    catch: () => unreachable("notebook.edit"),
  });
  const planned = EditPlan.plan(state, read, changes);
  if (Result.isFailure(planned)) {
    return yield* new OperationFailed({
      operation: "notebook.edit",
      status: 400,
      title: planned.failure.message,
      detail: null,
      cell: planned.failure.subject,
      current: null,
      decisions: [],
    });
  }
  return planned.success.changes;
});

type Changes = EditPlan.Request["changes"];

/** The key of a request, and who hears which key it really went out under. */
interface Named {
  readonly key?: string | undefined;
  readonly onKey?: ((key: string) => void) | undefined;
}

/**
 * The keys that named requests really went out under.
 *
 * A caller names a request so that a page that loads again can send it once more. The
 * client may send it under the key of an identical one that got no answer, and only that
 * key tells the host that it knows the request. The tab therefore keeps the pairs.
 */
class Keys extends Context.Service<Keys, (name: string | undefined) => Named>()(
  "@mori/view/Notebook/Keys",
) {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const storage = yield* TabStorage.TabStorage;
      const kept = TabStorage.slot(
        "mori-web-keys",
        Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
      );
      let pairs = (yield* kept.read) ?? [];

      return (name) => {
        if (name === undefined) {
          return {};
        }
        const key = pairs.find(([known]) => known === name)?.[1] ?? name;
        return {
          key,
          onKey: (sent) => {
            if (sent !== key) {
              pairs = [...pairs.filter(([known]) => known !== name), [name, sent]];
              Effect.runSync(
                kept
                  .write(pairs.slice(-64))
                  .pipe(Effect.provideService(TabStorage.TabStorage, storage)),
              );
            }
          },
        };
      };
    }),
  );
}

/** What the host answered an edit with, as a view goes on from it. */
const acceptedOf = (
  receipt: typeof Protocol.Schemas.EditResponse.Encoded,
): Accepted => ({
  document: receipt.document.etag,
  version: receipt.document.version,
  cells: Object.entries(receipt.cells).flatMap(([id, cell]) =>
    cell === null ? [] : [{ id, etag: cell.etag, version: cell.version }],
  ),
});

/** Sends planned changes as one unit. */
const sendEdit = (
  gateway: Gateway.Interface,
  target: Target,
  changes: Changes,
  named: Named = {},
) =>
  send("notebook.edit", (signal) =>
    Clients.of(gateway, target.host)
      .notebook(target.notebook)
      .edit(changes, { signal, ...named }),
  ).pipe(Effect.map(acceptedOf));

/**
 * Applies a group of changes to the document as one unit.
 *
 * The command plans `changes` with `EditPlan.plan` against the notebook's session, with
 * the preconditions `read` names, which is usually {@link Snapshot.read} of the
 * snapshot on screen. A change another client made after that snapshot therefore fails
 * with a `412` {@link OperationFailed} that names the cell and its current etag, and
 * a change the planner refuses fails with status `400` before it reaches the host.
 *
 * Succeeds with the etags the host gave the edit, so a view can run exactly the
 * revision it wrote, with {@link Run}, and save exactly that document, with
 * {@link Save}, before the stream reports the edit.
 */
export class Edit extends Command.Service<Edit>()("@mori/view/Notebook/Edit", {
  args: {
    target: Target,
    read: EditPlan.Read,
    changes: Schema.Array(EditPlan.Change),
  },
  success: Accepted,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const sessions = yield* Sessions;
      const last = yield* lasting;

      return (args) =>
        last(
          Effect.gen(function* () {
            const session = yield* RcMap.get(sessions, args.target);
            const changes = yield* plan(session, args);
            return yield* sendEdit(gateway, args.target, changes);
          }).pipe(Effect.scoped),
        );
    }),
  ).pipe(Layer.provide(Sessions.layer));
}

/** Why the host refused `work`, or null when it did not. */
const refused = (work: Effect.Effect<unknown, OperationFailed>) =>
  Effect.match(work, { onSuccess: () => null, onFailure: (error) => error });

/** What became of the run and the save that follow an edit. */
export const Settled = Schema.Struct({
  /** Why the run was not admitted, or null when it was. */
  run: Schema.NullOr(OperationFailed),
  /** Why the document was not saved, or null when it was or nobody asked. */
  save: Schema.NullOr(OperationFailed),
});
export type Settled = typeof Settled.Type;

/** The cells to run, each only as the revision its etag names. */
const Cells = Schema.Array(
  Schema.Struct({ id: Schema.String, etag: Schema.optional(Schema.String) }),
);

/**
 * Puts a whole cell in place of the revision `base` names.
 *
 * It needs nothing the stream shows, so a page can write a cell again right after its
 * last write, and a page that loads again sends the very same request.
 */
export class Write extends Command.Service<Write>()("@mori/view/Notebook/Write", {
  args: {
    target: Target,
    cell: Schema.Struct({ ...EditPlan.NewCell.fields, id: Schema.String }),
    /** The etag of the cell this replaces. */
    base: Schema.String,
    /** Names the request, for a page that may have to send it again. */
    key: Schema.String,
  },
  success: Accepted,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const keys = yield* Keys;

      return ({ target, cell, base, key }) =>
        sendEdit(
          gateway,
          target,
          [
            {
              kind: "replace_cell",
              base_etag: base,
              cell: {
                id: cell.id,
                code: cell.code,
                name: cell.name ?? "_",
                config: cell.config ?? {},
              },
            },
          ],
          keys(key),
        );
    }),
  ).pipe(Layer.provide(Keys.layer));
}

/**
 * Runs cells and then saves the document, which is what follows an edit.
 *
 * Runtime startup can reload a saved document, so the host captures the source at run
 * admission, before a save can rewrite it. A run that is refused because someone changed
 * the cell first leaves the save to them.
 */
export class Settle extends Command.Service<Settle>()("@mori/view/Notebook/Settle", {
  args: {
    target: Target,
    /** The cells to run, or none to only save. */
    cells: Cells,
    /** The etag of the document to save, or null to only run. */
    document: Schema.NullOr(Schema.String),
    /** Names both requests, for a page that may have to send them again. */
    key: Schema.String,
  },
  success: Settled,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const sessions = yield* Sessions;
      const keys = yield* Keys;

      return Effect.fnUntraced(function* ({ target, cells, document, key }) {
        const refusal =
          cells.length === 0
            ? null
            : yield* refused(run(gateway, sessions, target, cells, keys(`${key}-run`)));
        const stored =
          document === null || refusal?.status === 412
            ? null
            : yield* refused(
                save(gateway, { target, etag: document, ...keys(`${key}-save`) }),
              );

        return { run: refusal, save: stored };
      });
    }),
  ).pipe(Layer.provide([Sessions.layer, Keys.layer]));
}

/**
 * Stores the notebook's canvas in its app config, if the app config is still the one
 * `base` names.
 *
 * Succeeds with the new app config etag and the document version that has it. A canvas
 * another client changed first fails
 * with a `412` {@link OperationFailed}, after which the view applies its change to the
 * canvas the stream shows and sends it again.
 */
export class Configure extends Command.Service<Configure>()(
  "@mori/view/Notebook/Configure",
  {
    args: {
      target: Target,
      base: Schema.String,
      canvas: Canvas.Canvas,
      /** The request's `Idempotency-Key`, for a page that may have to send it again. */
      key: Schema.optional(Schema.String),
    },
    success: CanvasWrites.Revision,
    error: OperationFailed,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const keys = yield* Keys;

      return ({ target, base, canvas, key }) =>
        send("mori.notebook.configure", (signal) =>
          Clients.of(gateway, target.host)
            .notebook(target.notebook)
            .configure(
              {
                base_etag: base,
                set: { [Canvas.key]: Schema.decodeUnknownSync(Schema.Json)(canvas) },
              },
              { signal, ...keys(key) },
            ),
        ).pipe(
          Effect.map(({ document }) => ({
            etag: document.app_config_etag,
            version: document.version,
          })),
        );
    }),
  ).pipe(Layer.provide(Keys.layer));
}

const save = (
  gateway: Gateway.Interface,
  {
    target,
    etag,
    decisions,
    ...named
  }: {
    readonly target: Target;
    readonly etag: string;
    readonly decisions?: Readonly<Record<string, string>> | undefined;
  } & Named,
) =>
  send("notebook.save", (signal) =>
    Clients.of(gateway, target.host)
      .notebook(target.notebook)
      .save(
        decisions === undefined
          ? { ifMatch: `"${etag}"`, signal, ...named }
          : { ifMatch: `"${etag}"`, decisions: { ...decisions }, signal, ...named },
      ),
  ).pipe(Effect.map(({ document }) => document.saved_etag ?? document.etag));

/**
 * Writes the document to the notebook's storage if it is still the document `etag`
 * names, and returns the etag that reached storage.
 *
 * Another change that arrived first fails the save with a `412` {@link OperationFailed}
 * whose `current` is the document's etag now, so a save never writes changes the
 * view has not seen. A host that needs a choice first, such as whether to reload or
 * overwrite a file that changed on disk, fails it with `409` and the
 * {@link OperationFailed.decisions} it needs, and a save sent again with `decisions`,
 * each decision's id mapped to the option chosen, completes it. A host that saves on
 * its own reports it in `Snapshot.Document.saved`.
 */
export class Save extends Command.Service<Save>()("@mori/view/Notebook/Save", {
  args: {
    target: Target,
    etag: Schema.String,
    decisions: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  },
  success: Schema.String,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      const last = yield* lasting;

      return (args) => last(save(gateway, args));
    }),
  );
}

/**
 * Answers an execution's pending input with `value`, exactly as typed.
 *
 * The value is redacted in messages and logs, since a prompt may ask for a password.
 * A reply to an input that was answered or cancelled first fails with `409`.
 */
export class Reply extends Command.Service<Reply>()("@mori/view/Notebook/Reply", {
  args: { target: Target, input: Schema.String, value: Schema.Redacted(Schema.String) },
  success: Schema.Void,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ target, input, value }) => {
        return send("input.reply", (signal) =>
          Clients.of(gateway, target.host)
            .notebook(target.notebook)
            .input(input, { value: Redacted.value(value) }, { signal }),
        ).pipe(Effect.asVoid);
      };
    }),
  );
}

/** What came of trying code while someone types it. */
export const Tried = Schema.TaggedUnion({
  /** The document has the code, which `changed` it unless the cell had the code already. */
  Accepted: { accepted: Accepted, changed: Schema.Boolean },
  /** The code does not fit, for a reason in `cell`, which can be another one. */
  Refused: {
    cell: Schema.String,
    message: Schema.String,
    range: Schema.NullOr(Protocol.Schemas.Range),
  },
  /** Something else went first. The code can go out again. */
  Stopped: {},
  /** Someone stopped the code or the runtime. It waits until someone changes or runs it. */
  Halted: { message: Schema.String },
});
export type Tried = typeof Tried.Type;

const triedOf = (tried: typeof Trials.Tried.Encoded): Tried => {
  switch (tried.kind) {
    case "accepted":
      return {
        _tag: "Accepted",
        accepted: acceptedOf(tried.edit),
        changed: tried.run_id !== null,
      };
    case "refused":
      return {
        _tag: "Refused",
        cell: tried.cell_id,
        message: tried.error.message,
        range: tried.error.range,
      };
    case "stopped":
      return tried.again
        ? { _tag: "Stopped" }
        : {
            _tag: "Halted",
            message: "This was stopped before its end",
          };
  }
};

/**
 * Tries code in a cell, which becomes an edit and a run once it fits.
 *
 * A notebook that never had a runtime gets one first, as for {@link Run}. One whose
 * runtime ended keeps it that way, since typing asks for nothing. A cell that someone
 * changed since `base` fails with a `412` {@link OperationFailed}.
 */
export class Try extends Command.Service<Try>()("@mori/view/Notebook/Try", {
  args: {
    target: Target,
    cell: Schema.String,
    code: Schema.String,
    /** The etag of the cell the code was typed over. */
    base: Schema.String,
    key: Schema.String,
  },
  success: Tried,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const sessions = yield* Sessions;

      return Effect.fnUntraced(function* ({ target, cell, code, base, key }) {
        const open = yield* RcMap.getOption(sessions, target);
        const { runtime } = Option.getOrUndefined(open)?.state ?? {};

        if (runtime?.state.status === "ended") {
          return {
            _tag: "Halted",
            message: "The runtime is stopped. Run the cell to start it",
          } satisfies Tried;
        }

        return triedOf(
          yield* runWithRuntime(
            sessions,
            target,
            "mori.cell.try",
            () => (signal) =>
              Clients.of(gateway, target.host)
                .notebook(target.notebook)
                .try(cell, { base_etag: base, code }, { signal, key }),
          ),
        );
      }, Effect.scoped);
    }),
  ).pipe(Layer.provide(Sessions.layer));
}

/** The marimo session a run may prompt through, when the notebook takes replies. */
function runtimeSession(session: Session.NotebookSession | undefined) {
  const runtime = session?.state.runtime;
  // marimo assigns this session id to runtimes started over the host protocol.
  return runtime?.state.status === "ready" &&
    runtime.marimo_version !== null &&
    session?.state.notebook?.operations.includes("input.reply")
    ? `host-${runtime.id}`
    : undefined;
}

/** Sends a request that needs a runtime, and starts one first when there is none. */
const runWithRuntime = Effect.fnUntraced(function* <T>(
  sessions: RcMap.RcMap<Target, Session.NotebookSession>,
  target: Target,
  operation: "runtime.run" | "runtime.execute" | "mori.cell.try",
  request: (
    session: Session.NotebookSession | undefined,
  ) => (signal: AbortSignal) => Promise<Answer<T, NotebookProblem>>,
) {
  const open = yield* RcMap.getOption(sessions, target);
  const session = Option.getOrUndefined(open);
  const state = session?.state;
  if (
    session &&
    state?.phase === "live" &&
    state.status === "connected" &&
    state.notebook?.operations.includes(operation) &&
    state.runtime?.state.status !== "ready"
  ) {
    yield* start(session);
  }

  const result = yield* attempt(operation, request(session));
  if (result.ok) {
    return result.data;
  }
  if (result.problem.type === "urn:marimo:problem:no-runtime") {
    const session = yield* RcMap.get(sessions, target);
    if (yield* start(session)) {
      return yield* send(operation, request(session));
    }
  }
  return yield* failure(operation, result.problem, result.status);
}, Effect.scoped);

const run = (
  gateway: Gateway.Interface,
  sessions: RcMap.RcMap<Target, Session.NotebookSession>,
  target: Target,
  cells: typeof Cells.Type,
  named: Named = {},
) => {
  const requested = cells.map((cell) =>
    cell.etag === undefined ? { id: cell.id } : { id: cell.id, etag: cell.etag },
  );
  return runWithRuntime(sessions, target, "runtime.run", (session) => {
    const client = Clients.of(gateway, target.host).notebook(target.notebook);
    return (signal) =>
      client.run({
        cells: requested,
        signal,
        ...named,
        runtimeSession: runtimeSession(session),
      });
  }).pipe(Effect.map(({ id }) => id));
};

/**
 * Runs cells and returns the run's id. Pass an etag to run a cell only as it was read.
 *
 * A notebook without a runtime gets one first, as a person would start it before
 * running, so a view can offer Run without a separate start step.
 */
export class Run extends Command.Service<Run>()("@mori/view/Notebook/Run", {
  args: { target: Target, cells: Cells },
  success: Schema.String,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const sessions = yield* Sessions;
      const last = yield* lasting;

      return ({ target, cells }) => last(run(gateway, sessions, target, cells));
    }),
  ).pipe(Layer.provide(Sessions.layer));
}

/** Executes scratch code and returns its run id. */
export class Execute extends Command.Service<Execute>()("@mori/view/Notebook/Execute", {
  args: { target: Target, code: Schema.String },
  success: Schema.String,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const sessions = yield* Sessions;
      return ({ target, code }) =>
        runWithRuntime(sessions, target, "runtime.execute", (session) => {
          const client = Clients.of(gateway, target.host).notebook(target.notebook);
          return (signal) =>
            client.execute({ code, signal, runtimeSession: runtimeSession(session) });
        }).pipe(Effect.map(({ id }) => id));
    }),
  ).pipe(Layer.provide(Sessions.layer));
}

/** Previews the current SQL draft after it has held still for 350 milliseconds. */
export class PreviewSqlDraft extends Command.Service<PreviewSqlDraft>()(
  "@mori/view/Notebook/PreviewSqlDraft",
  {
    args: { target: Target, code: Schema.String },
    success: Snapshot.Media,
    error: OperationFailed,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target, code }) =>
        send("mori.sql.preview", (signal) =>
          Clients.of(gateway, target.host)
            .notebook(target.notebook)
            .previewSqlDraft(code, { signal }),
        ).pipe(Effect.delay("350 millis"));
    }),
  );
}

/** What {@link Control} does to the runtime. */
export const Action = Schema.Literals(["start", "stop", "restart", "interrupt"]);
export type Action = typeof Action.Type;

/**
 * Starts, stops, restarts, or interrupts the notebook's runtime.
 *
 * A host that needs a decision to start, such as which environment to use, is
 * answered with the first option it offers for each decision.
 */
export class Control extends Command.Service<Control>()("@mori/view/Notebook/Control", {
  args: { target: Target, action: Action },
  success: Schema.Void,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      const sessions = yield* Sessions;

      return ({ target, action }) => {
        const client = Clients.of(gateway, target.host).notebook(target.notebook);
        const operation = `runtime.${action}`;

        switch (action) {
          case "start":
            return Effect.scoped(
              RcMap.get(sessions, target).pipe(Effect.flatMap(start)),
            ).pipe(
              Effect.flatMap((runtime) =>
                runtime === null
                  ? Effect.fail(
                      new OperationFailed({
                        operation,
                        status: 405,
                        title: "The document cannot start a runtime",
                        detail: null,
                        cell: null,
                        current: null,
                        decisions: [],
                      }),
                    )
                  : Effect.void,
              ),
            );
          case "stop":
            return send(operation, (signal) => client.stop({ signal })).pipe(
              Effect.asVoid,
            );
          case "restart":
            return send(operation, (signal) => client.restart({ signal })).pipe(
              Effect.asVoid,
            );
          case "interrupt":
            return send(operation, (signal) => client.interrupt({ signal })).pipe(
              Effect.asVoid,
            );
        }
      };
    }),
  ).pipe(Layer.provide(Sessions.layer));
}

/** Cancels one run without affecting the others. */
export class Cancel extends Command.Service<Cancel>()("@mori/view/Notebook/Cancel", {
  args: { target: Target, run: Schema.String },
  success: Schema.Void,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ target, run }) =>
        send("runtime.cancel", (signal) =>
          Clients.of(gateway, target.host)
            .notebook(target.notebook)
            .cancel({ runId: run, signal }),
        ).pipe(Effect.asVoid);
    }),
  );
}

/** Commits to the runtime and binding revision captured when the edit started. */
export class CommitBinding extends Command.Service<CommitBinding>()(
  "@mori/view/Notebook/CommitBinding",
  {
    args: {
      target: Target,
      id: Schema.String,
      commit: Schema.toEncoded(Commit),
      /** Names the request, for a page that may have to send it again. */
      key: Schema.optional(Schema.String),
    },
    success: Snapshot.Binding,
    error: OperationFailed,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const keys = yield* Keys;
      return ({ target, id, commit, key }) => {
        return send("mori.binding.commit", (signal) =>
          Clients.of(gateway, target.host)
            .notebook(target.notebook)
            .commitBinding(id, commit, { signal, ...keys(key) }),
        );
      };
    }),
  ).pipe(Layer.provide(Keys.layer));
}

/** Asks which value of an input gives a result. Nothing in the notebook changes. */
export class Solve extends Command.Service<Solve>()("@mori/view/Notebook/Solve", {
  args: { target: Target, question: Schema.toEncoded(Results.Solve) },
  success: Results.Solved,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ target, question }) =>
        Clients.of(gateway, target.host)
          .notebook(target.notebook)
          .solve(question)
          .pipe(
            Effect.mapError((error) =>
              Schema.is(Protocol.Schemas.Problem)(error)
                ? failure("mori.result.solve", error, error.status)
                : new OperationFailed({
                    operation: "mori.result.solve",
                    status: 0,
                    title: "The host did not answer",
                    cell: null,
                    detail: null,
                    current: null,
                    decisions: [],
                  }),
            ),
          );
    }),
  );
}

/** Downloads the full text of one retained output preview. */
export class DownloadOutput extends Command.Service<DownloadOutput>()(
  "@mori/view/Notebook/DownloadOutput",
  {
    args: { target: Target, id: Schema.String, revision: Schema.String },
    success: Schema.Void,
    error: OperationFailed,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ target, id, revision }) =>
        Clients.of(gateway, target.host)
          .notebook(target.notebook)
          .readOutput(id, revision)
          .pipe(
            Effect.mapError((error) =>
              Schema.is(Protocol.Schemas.Problem)(error)
                ? failure("mori.output.read", error, error.status)
                : new OperationFailed({
                    operation: "mori.output.read",
                    status: 0,
                    title: "Could not download the output",
                    cell: null,
                    detail: null,
                    current: null,
                    decisions: [],
                  }),
            ),
            Effect.tap((text) =>
              Effect.sync(() => {
                const url = URL.createObjectURL(
                  new Blob([text], { type: "text/plain;charset=utf-8" }),
                );
                try {
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = "cell-output.txt";
                  link.click();
                } finally {
                  setTimeout(() => URL.revokeObjectURL(url), 0);
                }
              }),
            ),
            Effect.asVoid,
          );
    }),
  );
}

/** The notebook's live state and every command, over the gateway. */
export const layer: Layer.Layer<
  | Live
  | SqlCatalog
  | ScratchRun
  | PreviewSqlDraft
  | Edit
  | Write
  | Try
  | Settle
  | Configure
  | Save
  | Run
  | Execute
  | Reply
  | Control
  | Cancel
  | CommitBinding
  | Solve
  | DownloadOutput,
  never,
  Gateway.Service
> = Layer.mergeAll(
  Live.layer,
  SqlCatalog.layer,
  ScratchRun.layer,
  PreviewSqlDraft.layer,
  Edit.layer,
  Write.layer,
  Try.layer,
  Settle.layer,
  Configure.layer,
  Save.layer,
  Run.layer,
  Execute.layer,
  Reply.layer,
  Control.layer,
  Cancel.layer,
  CommitBinding.layer,
  Solve.layer,
  DownloadOutput.layer,
);
