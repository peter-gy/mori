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
 * import { Command } from "@effect/ui";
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
import type { NotebookClient, Problem, Result } from "@mori/clients/Client";
import * as Protocol from "@mori/protocol/Schemas";
import { Command, Query } from "@effect/ui";
import * as Session from "@mori/clients/Session";
import { Cause, Effect, Layer, Queue, Redacted, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Gateway from "./Gateway.ts";
import * as Snapshot from "./Snapshot.ts";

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

/** Deletes a cell, failing if it changed since it was read. */
export const remove = (cell: Snapshot.Cell): Change => ({
  kind: "delete_cell",
  id: cell.id,
  base_etag: cell.etag,
});

/** A new cell's id and the changes that create it. */
export interface Created {
  readonly id: string;
  readonly changes: ReadonlyArray<Change>;
}

/**
 * Creates a cell with `code` and places it after `after`, or last.
 *
 * Returns the changes and the new cell's id, chosen here so the caller can select it.
 */
export function create(
  snapshot: Snapshot.Snapshot,
  code: string,
  after: string | null,
): Created {
  const id = `cell-${Array.from(
    globalThis.crypto.getRandomValues(new Uint8Array(6)),
    (byte) => byte.toString(36).padStart(2, "0"),
  ).join("")}`;

  const order = snapshot.cells.map((cell) => cell.id);
  const at = after === null ? -1 : order.indexOf(after);
  const placed =
    at === -1
      ? [...order, id]
      : [...order.slice(0, at + 1), id, ...order.slice(at + 1)];
  const created: Change = { kind: "create_cell", cell: { id, code } };

  return {
    id,
    changes:
      at === -1 || at === order.length - 1 || snapshot.document === null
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

/**
 * Follows a session's states as a stream, newest state first when the consumer lags.
 *
 * The session closes when the stream ends, and the stream fails with {@link Disconnected} when
 * the session stops on its own.
 */
const follow = (open: () => Session.NotebookSession) =>
  Stream.callback<Session.NotebookState, Disconnected>(
    Effect.fnUntraced(function* (queue) {
      const session = yield* Effect.acquireRelease(Effect.sync(open), (session) =>
        Effect.sync(() => session.close()),
      );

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
          session.subscribe(() => {
            if (session.error !== undefined) {
              cancel();
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(
                  new Disconnected({ message: "The notebook's stream stopped." }),
                ),
              );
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
      const gateway = yield* Gateway.Service;

      return ({ host, notebook }) =>
        follow(
          () => new Session.NotebookSession(gateway.client(host).notebook(notebook)),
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

const failure = (operation: string, problem: Problem, status: number) => {
  const stale = problem.type === "urn:marimo:problem:precondition-failed";

  return new OperationFailed({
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
    decisions:
      problem.type === "urn:marimo:problem:decision-required" ? problem.decisions : [],
  });
};

const attempt = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Result<T, Problem>>,
) =>
  Effect.tryPromise({
    try: (signal) => request(signal),
    catch: () =>
      new OperationFailed({
        operation,
        status: 0,
        title: "The host could not be reached",
        detail: null,
        cell: null,
        current: null,
        decisions: [],
      }),
  });

const send = <T>(
  operation: string,
  request: (signal: AbortSignal) => Promise<Result<T, Problem>>,
) =>
  attempt(operation, request).pipe(
    Effect.flatMap((result) =>
      result.ok
        ? Effect.succeed(result.data)
        : Effect.fail(failure(operation, result.problem, result.status)),
    ),
  );

const start = (client: NotebookClient) =>
  Effect.acquireUseRelease(
    Effect.sync(() => new Session.NotebookSession(client)),
    (session) =>
      Session.readyRuntime(session, {
        decide: ({ decisions }) =>
          Object.fromEntries(
            decisions.flatMap((decision) =>
              decision.options[0] === undefined
                ? []
                : [[decision.id, decision.options[0].id]],
            ),
          ),
      }),
    (session) => Effect.sync(() => session.close()),
  ).pipe(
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

      return ({ target, input, value }) =>
        send("input.reply", (signal) =>
          gateway
            .client(target.host)
            .notebook(target.notebook)
            .input(input, { value: Redacted.value(value) }, { signal }),
        ).pipe(Effect.asVoid);
    }),
  );
}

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

      return ({ target, cells }) => {
        const client = gateway.client(target.host).notebook(target.notebook);
        const request = (signal: AbortSignal) =>
          client.run({
            cells: cells.map((cell) =>
              cell.etag === undefined
                ? { id: cell.id }
                : { id: cell.id, etag: cell.etag },
            ),
            signal,
          });

        return attempt("runtime.run", request).pipe(
          Effect.flatMap((result) => {
            if (result.ok) {
              return Effect.succeed(result.data.id);
            }

            return result.problem.type === "urn:marimo:problem:no-runtime"
              ? start(client).pipe(
                  Effect.flatMap((runtime) =>
                    runtime === null
                      ? Effect.fail(
                          failure("runtime.run", result.problem, result.status),
                        )
                      : send("runtime.run", request),
                  ),
                  Effect.map((run) => run.id),
                )
              : Effect.fail(failure("runtime.run", result.problem, result.status));
          }),
        );
      };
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

      return ({ target, action }) => {
        const client = gateway.client(target.host).notebook(target.notebook);
        const operation = `runtime.${action}`;

        switch (action) {
          case "start":
            return start(client).pipe(
              Effect.flatMap((runtime) =>
                runtime === null
                  ? Effect.fail(
                      new OperationFailed({
                        operation,
                        status: 405,
                        title: "The notebook cannot start a runtime",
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
  );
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
  Live | Edit | Save | Run | Reply | Control | Cancel | DownloadOutput,
  never,
  Gateway.Service
> = Layer.mergeAll(
  Live.layer,
  Edit.layer,
  Save.layer,
  Run.layer,
  Reply.layer,
  Control.layer,
  Cancel.layer,
  DownloadOutput.layer,
);
