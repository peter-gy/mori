/**
 * The canvas changes of every notebook that their hosts do not show yet.
 *
 * The app hosts {@link CanvasChanges}, so a change outlives the pane it was made in:
 * someone can drag a frame and close the pane or leave the document, and the change still
 * reaches the notebook. The provider follows the notebooks with unsettled changes and
 * sends each its writes, one at a time, as `@mori/view`'s `CanvasWrites` decides.
 *
 * The tab keeps the changes too, so they survive a reload. A write that was out goes again
 * as it was, under the same `Idempotency-Key`, and the host answers it once. A layout file
 * takes no keys, so its write goes again on top of whatever the file holds by then.
 *
 * A canvas nobody keeps, such as one of a document without a file, holds its changes here
 * until the page goes, or until the document gets a place for them.
 *
 * @module
 */
import { Command, Component, UiSchema } from "effect/ui";
import * as Canvas from "@mori/protocol/Canvas";
import { mayHaveRun } from "@mori/clients/Mutations";
import * as CanvasWrites from "@mori/view/CanvasWrites";
import * as Gateway from "@mori/view/Gateway";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import * as TabStorage from "@mori/view/TabStorage";
import { Clock, Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { askBeforeUnload } from "../../components/BeforeUnload.ts";
import { keys } from "../../components/KeptWork.ts";
import { fileOf, storeOf } from "./store.ts";

/** One notebook's canvas changes. */
const Board = Schema.Struct({
  target: Notebook.Target,
  writes: CanvasWrites.State,
  /** Whether something keeps the canvas, so its changes are sent. */
  shared: Schema.Boolean,
  /** Why the last write did not go through. */
  problem: Schema.NullOr(Schema.String),
  /** The write in flight as it was sent, when its notebook answers a repeat once. */
  request: Schema.NullOr(
    Schema.Struct({ key: Schema.String, base: Schema.String, canvas: Canvas.Canvas }),
  ),
});
type Board = typeof Board.Type;

/** The unsettled changes of every notebook's canvas, by notebook. */
export const Boards = Schema.ReadonlyMap(Schema.String, Board);
type Boards = typeof Boards.Type;

const Kept = Schema.Struct({
  /** When a change last moved on, in epoch milliseconds. */
  at: Schema.Number,
  boards: Boards,
});
const kept = TabStorage.slot(keys.canvas, Kept);

/** How long hosts remember a request, less the minute after which the page gives up on it. */
const remembered = 240_000;

/** How long changes wait for a notebook whose host is away, across reloads. */
const patience = 3_600_000;

/**
 * The changes the tab keeps. A write that hosts may have forgotten
 * goes again as one that got no answer.
 */
export const stored = Effect.gen(function* () {
  const found = yield* kept.read;
  const age = (yield* Clock.currentTimeMillis) - (found?.at ?? 0);
  const boards = [...(found?.boards ?? [])].flatMap(
    ([key, board]): ReadonlyArray<[string, Board]> =>
      board.shared && age > patience
        ? []
        : [
            [
              key,
              board.request !== null && age < remembered ? board : unanswered(board),
            ],
          ],
  );

  return new Map(boards);
});

/** A board whose write got no answer and goes again. */
const unanswered = (board: Board): Board => ({
  ...board,
  request: null,
  writes: CanvasWrites.retried(CanvasWrites.failed(board.writes, "unknown")),
});

/** Keeps the changes for the tab, and answers whether the browser took them. */
export class KeepBoards extends Command.Service<KeepBoards>()("web/canvas/KeepBoards", {
  args: { boards: Boards },
  success: Schema.Boolean,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      TabStorage.TabStorage,
      (storage) =>
        ({ boards }: { boards: Boards }) =>
          Effect.flatMap(Clock.currentTimeMillis, (at) =>
            kept.write(boards.size === 0 ? undefined : { at, boards }),
          ).pipe(Effect.provideService(TabStorage.TabStorage, storage)),
    ),
  );
}

export const CanvasChangesMessage = UiSchema.TaggedEnum({
  /** Someone changed a canvas, which is `shared` when something keeps it. */
  ChangedCanvas: {
    target: Notebook.Target,
    patch: Canvas.Patch,
    shared: Schema.Boolean,
  },
  /** A canvas nobody kept has a place now. */
  SharedCanvas: { target: Notebook.Target },
  ChangedStream: {},
  SucceededWrite: { target: Notebook.Target, written: CanvasWrites.Revision },
  FailedWrite: { target: Notebook.Target, error: Notebook.OperationFailed },
  Waited: { target: Notebook.Target },
  /** The browser took the changes to keep, or refused them. */
  KeptBoards: { kept: Schema.Boolean },
});

const keyOf = ({ host, notebook }: Notebook.Target) => JSON.stringify([host, notebook]);

/** Waits before a write that got no answer goes again. */
export const WaitBeforeRetry = Command.make(
  "WaitBeforeRetry",
  { args: { target: Notebook.Target } },
  () => Effect.sleep("5 seconds"),
);

/**
 * How a write failed. A write without an answer may have landed. One that a gateway asked
 * a new session for says nothing about the canvas, and goes again too.
 */
const failureOf = ({ status }: Notebook.OperationFailed): CanvasWrites.Failure =>
  status === 412
    ? "stale"
    : status === 0 || status === 401 || mayHaveRun(status)
      ? "unknown"
      : "refused";

const problemOf = (
  failure: CanvasWrites.Failure,
  { detail, title }: Notebook.OperationFailed,
) => {
  switch (failure) {
    case "stale":
      return null;
    case "unknown":
      return `The canvas is not saved yet, and goes again shortly. ${detail ?? title}`;
    case "refused":
      return `The canvas was not saved: ${detail ?? title}`;
  }
};

/** Reports what became of a write of `target`'s canvas. */
const answered = (target: Notebook.Target) =>
  Command.match({
    onSuccess: (written: CanvasWrites.Revision) =>
      CanvasChangesMessage.SucceededWrite({ target, written }),
    onFailure: (error: Notebook.OperationFailed) =>
      CanvasChangesMessage.FailedWrite({ target, error }),
  });

/** Holds the unsettled canvas changes for the views below the app, and sends them. */
export const CanvasChanges = Component.define({
  name: "CanvasChanges",
  props: Schema.Struct({
    /** Reads the changes the tab keeps, which the provider starts from. */
    stored: Schema.optional(TabStorage.Reader<Boards>()),
  }),
  model: Schema.Struct({
    boards: Boards,
    /** Whether the browser took the latest changes to keep. */
    kept: Schema.Boolean,
  }),
  message: CanvasChangesMessage,
  restore: false,
  shares: {
    value: ({ model }) => model.boards,
    receives: ["ChangedCanvas", "SharedCanvas"],
  },
  queries: {
    notebooks: {
      queryMany: Notebook.Live,
      args: ({ model }) => unsettled(model.boards),
      restore: false,
      onChange: () => CanvasChangesMessage.ChangedStream(),
    },
    layouts: {
      queryMany: Layout.Live,
      args: ({ model, queries }) =>
        unsettled(model.boards).flatMap(
          (target) =>
            fileOf(
              target,
              Option.match(queries.notebooks.get(target), {
                onNone: () => AsyncResult.initial(),
                onSome: ({ result }) => result,
              }),
            ) ?? [],
        ),
      restore: false,
      onChange: () => CanvasChangesMessage.ChangedStream(),
    },
  },
}).make({
  init: ($) => {
    const boards = $.props.stored?.() ?? new Map<string, Board>();
    return $.set({ boards, kept: true }).run(
      ...[...boards.values()].flatMap(({ target, request }) =>
        request === null
          ? []
          : [Notebook.Configure.make({ target, ...request }).pipe(answered(target))],
      ),
    );
  },
  update: ($, message) => {
    const { boards } = $.model;
    const store = (target: Notebook.Target) => {
      const notebook = $.queries.notebooks.get(target);
      const layout = $.queries.layouts.get(target);
      return Option.isSome(notebook) && AsyncResult.isSuccess(notebook.value.result)
        ? storeOf(
            notebook.value.result.value,
            Option.isSome(layout) ? layout.value.result : AsyncResult.initial(),
          )
        : undefined;
    };
    const gone = (target: Notebook.Target) => {
      const notebook = $.queries.notebooks.get(target);
      return (
        Option.isSome(notebook) &&
        AsyncResult.isFailure(notebook.value.result) &&
        Notebook.stopped(notebook.value.result).reason === "removed"
      );
    };

    /** Moves the boards on by what their streams show, and sends what may go now. */
    const advance = (changed: ReadonlyMap<string, Board>) => {
      const next = new Map(changed);
      const commands = [...changed].flatMap(([id, board]) => {
        const { target, shared } = board;
        if (!shared || CanvasWrites.settled(board.writes)) {
          return [];
        }
        if (gone(target)) {
          // The notebook left its host, and its canvas with it.
          next.delete(id);
          return [];
        }
        const place = store(target);
        // A canvas that did not read says nothing about which writes it holds.
        if (place?._tag !== "Shared") {
          return [];
        }
        const writes = CanvasWrites.observed(board.writes, place.revision);
        const sent = CanvasWrites.send(writes, place.revision);
        if (sent === null) {
          next.set(id, { ...board, writes });
          return [];
        }
        const request = {
          base: sent.write.base.etag,
          canvas: Canvas.apply(place.snapshot.canvas, sent.write.patch),
        };
        const key = Gateway.randomId();
        next.set(id, {
          ...board,
          writes: sent.state,
          request: place.keeper === "file" ? null : { ...request, key },
        });
        return [
          place.keeper === "file"
            ? Layout.Write.make({ target, ...request }).pipe(answered(target))
            : Notebook.Configure.make({ target, ...request, key }).pipe(
                answered(target),
              ),
        ];
      });
      for (const [key, { writes, problem }] of next) {
        if (problem === null && CanvasWrites.settled(writes)) {
          next.delete(key);
        }
      }

      const step = $.evolve({ boards: next }).run(...commands);
      return boards.size === 0 && next.size === 0
        ? step
        : step.run(
            KeepBoards.make({ boards: next }).pipe(
              Command.map((taken) => CanvasChangesMessage.KeptBoards({ kept: taken })),
            ),
          );
    };
    const update = (target: Notebook.Target, to: (board: Board) => Partial<Board>) => {
      const board = boards.get(keyOf(target));
      return board === undefined
        ? boards
        : new Map(boards).set(keyOf(target), { ...board, ...to(board) });
    };

    return CanvasChangesMessage.match(message, {
      ChangedCanvas: ({ target, patch, shared }) => {
        const board = boards.get(keyOf(target));
        return advance(
          new Map(boards).set(keyOf(target), {
            target,
            shared,
            writes: CanvasWrites.change(board?.writes ?? CanvasWrites.initial, patch),
            problem: board?.problem ?? null,
            request: board?.request ?? null,
          }),
        );
      },
      SharedCanvas: ({ target }) => advance(update(target, () => ({ shared: true }))),
      ChangedStream: () => advance(boards),
      SucceededWrite: ({ target, written }) =>
        advance(
          update(target, ({ writes }) => {
            const place = store(target);
            return {
              problem: null,
              request: null,
              writes: CanvasWrites.succeeded(writes, {
                written,
                shown: place?._tag === "Shared" ? place.revision : null,
              }),
            };
          }),
        ),
      FailedWrite: ({ target, error }) => {
        const failure = failureOf(error);
        const step = advance(
          update(target, ({ writes }) => ({
            problem: problemOf(failure, error),
            request: null,
            writes: CanvasWrites.failed(writes, failure),
          })),
        );
        return failure === "unknown"
          ? step.run(
              WaitBeforeRetry.make({ target }).pipe(
                Command.map(() => CanvasChangesMessage.Waited({ target })),
              ),
            )
          : step;
      },
      Waited: ({ target }) =>
        advance(
          update(target, ({ writes }) => ({ writes: CanvasWrites.retried(writes) })),
        ),
      KeptBoards: ({ kept: taken }) => $.evolve({ kept: taken }),
    });
  },
  subscriptions: ({ model }) => [
    !model.kept && unsettled(model.boards).length > 0 && askBeforeUnload,
  ],
});

/** The notebooks whose changes still have to reach them. */
function unsettled(boards: ReadonlyMap<string, Board>) {
  return boards
    .values()
    .filter(({ shared, writes }) => shared && !CanvasWrites.settled(writes))
    .map(({ target }) => target)
    .toArray();
}

/** The unsettled changes of `target`'s canvas, and why the last write failed. */
export const of = (
  boards: ReadonlyMap<string, Board>,
  target: Notebook.Target,
): Pick<Board, "writes" | "shared" | "problem"> =>
  boards.get(keyOf(target)) ?? {
    writes: CanvasWrites.initial,
    shared: true,
    problem: null,
  };
