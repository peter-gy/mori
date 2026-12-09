/**
 * Follows one notebook and drives it: edits, runs, and its runtime.
 *
 * {@link Live} is a stream query keyed by {@link Target}. Every view of the same
 * notebook reads the same entry, so one stream feeds them all and they see each event
 * in the same render. While the stream is open the host lists this page as attached.
 *
 * The commands send the notebook's operations through the gateway. {@link Edit}
 * applies a group of document changes atomically, {@link Save} writes the document to
 * storage, {@link Run} runs cells and lets the runtime's settings pick their
 * dependents, {@link Reply} answers an execution's input, {@link Control} starts,
 * stops, restarts or interrupts the runtime, and {@link Cancel} ends one run. Their
 * progress and results arrive on the stream, like any other client's.
 *
 * @example
 * ```ts
 * import { Command } from "effect/ui";
 * import * as Notebook from "@mori/view/Notebook";
 *
 * const nudge = Notebook.Edit.make({
 *   target,
 *   changes: [Notebook.replace(cell, "growth = 0.09")],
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
import type { Problem, Result } from "@mori/clients/Client";
import type { StaleBindingProblem } from "@mori/protocol/Bindings";
import { Commit } from "@mori/protocol/Bindings";
import * as Canvas from "@mori/protocol/Canvas";
import * as Protocol from "@mori/protocol/Schemas";
import * as Sql from "@mori/protocol/Sql";
import { Command, Query } from "effect/ui";
import * as Session from "@mori/clients/Session";
import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Queue,
  RcMap,
  Redacted,
  Schema,
  Stream,
} from "effect";
import type * as Scope from "effect/Scope";
import { AsyncResult } from "effect/reactivity";
import * as Gateway from "./Gateway.ts";
import * as Snapshot from "./Snapshot.ts";
import * as Transient from "./Transient.ts";

/** One notebook of one host, by the host's gateway id and the notebook's id. */
export const Target = Schema.Struct({ host: Schema.String, notebook: Schema.String });
export type Target = typeof Target.Type;

/** The notebook's stream stopped. */
export class Disconnected extends Schema.TaggedError<Disconnected>()("Disconnected", {
  message: Schema.String,
}) {}

/** A choice a host needs before it completes an operation, with the options it offers. */
export const Decision = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  options: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
});
export type Decision = typeof Decision.Type;

/** The host refused an operation or could not be reached, with its problem. */
export class OperationFailed extends Schema.TaggedError<OperationFailed>()(
  "OperationFailed",
  {
    operation: Schema.String,
    /** The HTTP status, or 0 when the host could not be reached. */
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

/** A cell's settings, as an edit sends them. */
export const CellConfigInput = Schema.Struct({
  column: Schema.NullOr(Schema.Number),
  disabled: Schema.Boolean,
  hide_code: Schema.Boolean,
  expand_output: Schema.Boolean,
});

/**
 * A cell's source, name and settings, as an edit sends them.
 *
 * A host gives a cell sent without `config` the default settings, so a change that
 * keeps them sends them.
 */
export const CellInput = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  name: Schema.optional(Schema.String),
  config: Schema.optional(CellConfigInput),
});

/** One change to the document. Etags are the ones the client last read. */
export const Change = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("create_cell"), cell: CellInput }),
  Schema.Struct({
    kind: Schema.Literal("replace_cell"),
    base_etag: Schema.String,
    cell: CellInput,
  }),
  Schema.Struct({
    kind: Schema.Literal("delete_cell"),
    id: Schema.String,
    base_etag: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_order"),
    base_etag: Schema.String,
    order: Schema.Array(Schema.String),
  }),
]);
export type Change = typeof Change.Type;

const cellOf = (cell: typeof CellInput.Type): Protocol.CellInput =>
  Schema.decodeUnknownSync(Protocol.Schemas.CellInput)(cell);

const toProtocol = (change: Change): Protocol.Change => {
  switch (change.kind) {
    case "create_cell":
      return { kind: change.kind, cell: cellOf(change.cell) };
    case "replace_cell":
      return {
        kind: change.kind,
        base_etag: change.base_etag,
        cell: cellOf(change.cell),
      };
    case "delete_cell":
      return { kind: change.kind, id: change.id, base_etag: change.base_etag };
    case "set_order":
      return {
        kind: change.kind,
        base_etag: change.base_etag,
        order: [...change.order],
      };
  }
};

/**
 * Replaces a cell's source and keeps its name and settings.
 *
 * The edit fails if the cell changed since `base` was read, which defaults to the
 * etag `cell` carries. A draft passes the etag it started from, so an edit another
 * client made while it was typed fails with `412` instead of being overwritten.
 */
export const replace = (
  cell: Snapshot.Cell,
  code: string,
  base: string = cell.etag,
): Change => ({
  kind: "replace_cell",
  base_etag: base,
  cell: {
    id: cell.id,
    code,
    name: cell.name,
    config: {
      column: cell.config.column,
      disabled: cell.config.disabled,
      hide_code: cell.config.hideCode,
      expand_output: cell.config.expandOutput,
    },
  },
});

/** A cell's name and the settings a client toggles. Fields left out keep their value. */
export interface Settings {
  readonly name?: string;
  readonly hideCode?: boolean;
  readonly disabled?: boolean;
}

/**
 * Renames a cell or changes its settings, and keeps its source. Fails, as
 * {@link replace} does, if the cell changed since it was read.
 */
export const configure = (cell: Snapshot.Cell, settings: Settings): Change => ({
  kind: "replace_cell",
  base_etag: cell.etag,
  cell: {
    id: cell.id,
    code: cell.code ?? "",
    name: settings.name ?? cell.name,
    config: {
      column: cell.config.column,
      disabled: settings.disabled ?? cell.config.disabled,
      hide_code: settings.hideCode ?? cell.config.hideCode,
      expand_output: cell.config.expandOutput,
    },
  },
});

/**
 * Creates `cell` at `index` of the document order read with `snapshot`, as an undo of
 * a deletion or a cell added between two others does. The order names the etag it was
 * read at, so a concurrent reorder fails the edit.
 */
export function insert(
  snapshot: Snapshot.Snapshot,
  cell: typeof CellInput.Type,
  index: number,
): ReadonlyArray<Change> {
  const created: Change = { kind: "create_cell", cell };
  if (snapshot.document === null) {
    return [created];
  }
  const { order, orderEtag } = snapshot.document;
  const at = Math.max(0, Math.min(index, order.length));

  return [
    created,
    {
      kind: "set_order",
      base_etag: orderEtag,
      order: [...order.slice(0, at), cell.id, ...order.slice(at)],
    },
  ];
}

/** Deletes a cell, failing if it changed since it was read. */
export const remove = (cell: Snapshot.Cell): Change => ({
  kind: "delete_cell",
  id: cell.id,
  base_etag: cell.etag,
});

/** A fresh id for a cell this client creates. */
export const cellId = () =>
  `cell-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), (byte) =>
    byte.toString(36).padStart(2, "0"),
  ).join("")}`;

/** A new cell's id and the changes that create it. */
export interface Created {
  readonly id: string;
  readonly changes: ReadonlyArray<Change>;
}

/**
 * Creates a cell with `code` and places it after `after`, or last.
 *
 * An anchored insertion uses the observed order etag, including at the end. A
 * concurrent reorder therefore fails the edit. Passing null appends to the host’s
 * latest order. The returned id lets the caller select the accepted cell.
 */
export function create(
  snapshot: Snapshot.Snapshot,
  code: string,
  after: string | null,
): Created {
  const id = cellId();

  const order = snapshot.document?.order ?? [];
  const at = after === null ? -1 : order.indexOf(after);
  const placed =
    at === -1
      ? [...order, id]
      : [...order.slice(0, at + 1), id, ...order.slice(at + 1)];
  const created: Change = { kind: "create_cell", cell: { id, code } };

  return {
    id,
    changes:
      at === -1 || snapshot.document === null
        ? [created]
        : [
            created,
            {
              kind: "set_order",
              base_etag: snapshot.document.orderEtag,
              order: placed,
            },
          ],
  };
}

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
                new Session.NotebookSession(gateway.client(host).notebook(notebook)),
            ),
            (session) => Effect.sync(() => session.close()),
          ),
      });
    }),
  );
}

/**
 * Follows a session's states as a stream, newest state first when the consumer lags.
 *
 * The session closes when the stream ends, and the stream fails with {@link Disconnected} when
 * the session stops on its own.
 */
const follow = (open: Effect.Effect<Session.NotebookSession, never, Scope.Scope>) =>
  Stream.callback<Session.NotebookState, Disconnected>(
    Effect.fnUntraced(function* (queue) {
      const session = yield* open;

      Queue.offerUnsafe(queue, session.state);
      let live = false;
      let pending = false;
      let earliest = 0;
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
        Queue.offerUnsafe(queue, session.state);
      };
      const onFrame = (now: number) => {
        if (now >= earliest) {
          flush();
        } else {
          frame = globalThis.requestAnimationFrame(onFrame);
        }
      };
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          session.subscribe((_, event) => {
            if (session.error !== undefined) {
              cancel();
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(
                  new Disconnected({ message: "The document's stream stopped." }),
                ),
              );
            } else if (event?.event === "ready") {
              // A stream that drops right after `ready` leaves the live state for one tick.
              // Consumers that end on a live state, such as ScratchRun, must still see it.
              flush();
            } else if (!pending) {
              pending = true;
              // Give a live execution burst time to settle before drawing its latest state.
              earliest = performance.now() + (live ? 24 : 0);
              frame = globalThis.requestAnimationFrame?.(onFrame);
              // Background tabs pause animation frames. Their subscribers still need the latest state.
              timeout = setTimeout(flush, 40);
            }
          }),
        ),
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
                  gateway.client(target.host).notebook(target.notebook),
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

const attempt = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Result<T, NotebookProblem>>,
) =>
  Effect.tryPromise({
    try: (signal) => request(signal),
    catch: () => unreachable(operation),
  });

const settle =
  (operation: string) =>
  <T>(result: Result<T, NotebookProblem>) =>
    result.ok
      ? Effect.succeed(result.data)
      : Effect.fail(failure(operation, result.problem, result.status));

const send = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Result<T, NotebookProblem>>,
) => attempt(operation, request).pipe(Effect.flatMap(settle(operation)));

/** Sends a read that changes nothing on the host, again after a transient failure. */
const read = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Result<T, NotebookProblem>>,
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
          gateway.client(target.host).notebook(target.notebook).sqlCatalog({ signal }),
        );
    }),
  );
}

/** The etags a host gave an accepted edit, before its events reach the stream. */
export const Accepted = Schema.Struct({
  /** The document's etag at the edit's revision or a later one. */
  document: Schema.String,
  /** Each cell the edit touched, with its new etag, or null for a deleted cell. */
  cells: Schema.Array(
    Schema.Struct({ id: Schema.String, etag: Schema.NullOr(Schema.String) }),
  ),
});
export type Accepted = typeof Accepted.Type;

/** The etag an accepted edit gave `cell`, or undefined when it didn't keep the cell. */
export const acceptedEtag = (accepted: Accepted, cell: string): string | undefined =>
  accepted.cells.find((entry) => entry.id === cell)?.etag ?? undefined;

/**
 * Applies a group of changes to the document as one unit.
 *
 * Succeeds with the etags the host gave the edit, so a view can run exactly the
 * revision it wrote, with {@link Run}, and save exactly that document, with
 * {@link Save}, before the stream reports the edit.
 */
export class Edit extends Command.Service<Edit>()("@mori/view/Notebook/Edit", {
  args: { target: Target, changes: Schema.Array(Change) },
  success: Accepted,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ target, changes }) =>
        send("notebook.edit", (signal) =>
          gateway
            .client(target.host)
            .notebook(target.notebook)
            .edit(changes.map(toProtocol), { signal }),
        ).pipe(
          Effect.map((receipt): Accepted => ({
            document: receipt.document.etag,
            cells: Object.entries(receipt.cells).map(([id, cell]) => ({
              id,
              etag: cell?.etag ?? null,
            })),
          })),
        );
    }),
  );
}

/**
 * Stores the notebook's canvas in its app config, if the app config is still the one
 * `base` names.
 *
 * Succeeds with the new app config etag. A canvas another client changed first fails
 * with a `412` {@link OperationFailed}, after which the view applies its change to the
 * canvas the stream shows and sends it again.
 */
export class Configure extends Command.Service<Configure>()(
  "@mori/view/Notebook/Configure",
  {
    args: { target: Target, base: Schema.String, canvas: Canvas.Canvas },
    success: Schema.String,
    error: OperationFailed,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ target, base, canvas }) =>
        send("mori.notebook.configure", (signal) =>
          gateway
            .client(target.host)
            .notebook(target.notebook)
            .configure(
              {
                base_etag: base,
                set: { [Canvas.key]: Schema.decodeUnknownSync(Schema.Json)(canvas) },
              },
              { signal },
            ),
        ).pipe(Effect.map(({ document }) => document.app_config_etag));
    }),
  );
}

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

      return ({ target, etag, decisions }) =>
        send("notebook.save", (signal) =>
          gateway
            .client(target.host)
            .notebook(target.notebook)
            .save(
              decisions === undefined
                ? { ifMatch: `"${etag}"`, signal }
                : { ifMatch: `"${etag}"`, decisions: { ...decisions }, signal },
            ),
        ).pipe(Effect.map(({ document }) => document.saved_etag ?? document.etag));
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
        const client = gateway.client(target.host);
        const idempotencyKey = client.nextIdempotencyKey();
        return send("input.reply", (signal) =>
          client
            .notebook(target.notebook)
            .input(input, { value: Redacted.value(value) }, { signal, idempotencyKey }),
        ).pipe(
          Effect.retry({ times: 1, while: (error) => error.status === 0 }),
          Effect.asVoid,
        );
      };
    }),
  );
}

function runtimeClient(
  gateway: Gateway.Interface,
  target: Target,
  session: Session.NotebookSession | undefined,
) {
  const runtime = session?.state.runtime;
  // marimo assigns this session id to runtimes started over the host protocol.
  const sessionId =
    runtime?.state.status === "ready" &&
    runtime.marimo_version !== null &&
    session?.state.notebook?.operations.includes("input.reply")
      ? `host-${runtime.id}`
      : undefined;
  return gateway.client(target.host, undefined, sessionId).notebook(target.notebook);
}

const runWithRuntime = Effect.fnUntraced(function* (
  sessions: RcMap.RcMap<Target, Session.NotebookSession>,
  target: Target,
  operation: "runtime.run" | "runtime.execute",
  request: (
    session: Session.NotebookSession | undefined,
  ) => (
    signal: AbortSignal,
  ) => Promise<Result<{ readonly id: string }, NotebookProblem>>,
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
    return result.data.id;
  }
  if (result.problem.type === "urn:marimo:problem:no-runtime") {
    const session = yield* RcMap.get(sessions, target);
    if (yield* start(session)) {
      return (yield* send(operation, request(session))).id;
    }
  }
  return yield* failure(operation, result.problem, result.status);
}, Effect.scoped);

/**
 * Runs cells and returns the run's id. Pass an etag to run a cell only as it was read.
 *
 * A notebook without a runtime gets one first, as a person would start it before
 * running, so a view can offer Run without a separate start step.
 */
export class Run extends Command.Service<Run>()("@mori/view/Notebook/Run", {
  args: {
    target: Target,
    cells: Schema.Array(
      Schema.Struct({ id: Schema.String, etag: Schema.optional(Schema.String) }),
    ),
  },
  success: Schema.String,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const sessions = yield* Sessions;
      return ({ target, cells }) => {
        const requested = cells.map((cell) =>
          cell.etag === undefined ? { id: cell.id } : { id: cell.id, etag: cell.etag },
        );
        return runWithRuntime(sessions, target, "runtime.run", (session) => {
          const client = runtimeClient(gateway, target, session);
          return (signal) => client.run({ cells: requested, signal });
        });
      };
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
          const client = runtimeClient(gateway, target, session);
          return (signal) => client.execute({ code, signal });
        });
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
          gateway
            .client(target.host)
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
        const client = gateway.client(target.host).notebook(target.notebook);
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
          gateway
            .client(target.host)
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
    args: { target: Target, id: Schema.String, commit: Schema.toEncoded(Commit) },
    success: Snapshot.Binding,
    error: OperationFailed,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target, id, commit }) => {
        // The engine may already have applied a commit whose response was lost.
        const client = gateway.client(target.host);
        const idempotencyKey = client.nextIdempotencyKey();
        const notebook = client.notebook(target.notebook);
        return send("mori.binding.commit", (signal) =>
          notebook.commitBinding(id, commit, { signal, idempotencyKey }),
        ).pipe(Effect.retry({ times: 1, while: (error) => error.status === 0 }));
      };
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
        gateway
          .client(target.host)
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
  | Configure
  | Save
  | Run
  | Execute
  | Reply
  | Control
  | Cancel
  | CommitBinding
  | DownloadOutput,
  never,
  Gateway.Service
> = Layer.mergeAll(
  Live.layer,
  SqlCatalog.layer,
  ScratchRun.layer,
  PreviewSqlDraft.layer,
  Edit.layer,
  Configure.layer,
  Save.layer,
  Run.layer,
  Execute.layer,
  Reply.layer,
  Control.layer,
  Cancel.layer,
  CommitBinding.layer,
  DownloadOutput.layer,
);
