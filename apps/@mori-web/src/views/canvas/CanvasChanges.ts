/**
 * The canvas changes of every notebook that their hosts do not show yet.
 *
 * The app hosts {@link CanvasChanges}, so a change outlives the pane it was made in:
 * someone can drag a frame and close the pane or leave the document, and the change still
 * reaches the notebook. The provider follows the notebooks with unsettled changes and
 * sends each its writes, one at a time, as `@mori/view`'s `CanvasWrites` decides.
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
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import { Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { storeOf } from "./store.ts";

/** One notebook's canvas changes. */
const Board = Schema.Struct({
  target: Notebook.Target,
  writes: CanvasWrites.State,
  /** Whether something keeps the canvas, so its changes are sent. */
  shared: Schema.Boolean,
  /** Why the last write did not go through. */
  problem: Schema.NullOr(Schema.String),
});
type Board = typeof Board.Type;

const Boards = Schema.ReadonlyMap(Schema.String, Board);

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
});

const keyOf = ({ host, notebook }: Notebook.Target) => JSON.stringify([host, notebook]);

/** Waits before a write that got no answer goes again. */
export const WaitBeforeRetry = Command.make(
  "WaitBeforeRetry",
  { args: { target: Notebook.Target } },
  () => Effect.sleep("5 seconds"),
);

/** How a write failed. A write without an answer may have landed. */
const failureOf = ({ status }: Notebook.OperationFailed): CanvasWrites.Failure =>
  status === 412 ? "stale" : status === 0 || mayHaveRun(status) ? "unknown" : "refused";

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

/** Holds the unsettled canvas changes for the views below the app, and sends them. */
export const CanvasChanges = Component.define({
  name: "CanvasChanges",
  model: Schema.Struct({ boards: Boards }),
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
      args: ({ model }) => unsettled(model.boards),
      restore: false,
      onChange: () => CanvasChangesMessage.ChangedStream(),
    },
  },
}).make({
  init: () => ({ boards: new Map<string, Board>() }),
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
      return Option.isSome(notebook) && AsyncResult.isFailure(notebook.value.result);
    };

    /** Moves the boards on by what their streams show, and sends what may go now. */
    const advance = (changed: ReadonlyMap<string, Board>) => {
      const next = new Map(changed);
      const commands = [...changed].flatMap(([key, board]) => {
        const { target, shared } = board;
        if (!shared || CanvasWrites.settled(board.writes)) {
          return [];
        }
        if (gone(target)) {
          // The notebook left its host, and its canvas with it.
          next.delete(key);
          return [];
        }
        const kept = store(target);
        // A canvas that did not read says nothing about which writes it holds.
        if (kept?._tag !== "Shared") {
          return [];
        }
        const writes = CanvasWrites.observed(board.writes, kept.revision);
        const sent = CanvasWrites.send(writes, kept.revision);
        next.set(key, { ...board, writes: sent?.state ?? writes });
        if (sent === null) {
          return [];
        }
        const request = {
          target,
          base: sent.write.base.etag,
          canvas: Canvas.apply(kept.snapshot.canvas, sent.write.patch),
        };
        const answered = Command.match({
          onSuccess: (written: CanvasWrites.Revision) =>
            CanvasChangesMessage.SucceededWrite({ target, written }),
          onFailure: (error: Notebook.OperationFailed) =>
            CanvasChangesMessage.FailedWrite({ target, error }),
        });
        return [
          kept.keeper === "file"
            ? Layout.Write.make(request).pipe(answered)
            : Notebook.Configure.make(request).pipe(answered),
        ];
      });
      for (const [key, { writes, problem }] of next) {
        if (problem === null && CanvasWrites.settled(writes)) {
          next.delete(key);
        }
      }

      return $.evolve({ boards: next }).run(...commands);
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
          }),
        );
      },
      SharedCanvas: ({ target }) => advance(update(target, () => ({ shared: true }))),
      ChangedStream: () => advance(boards),
      SucceededWrite: ({ target, written }) =>
        advance(
          update(target, ({ writes }) => {
            const kept = store(target);
            return {
              problem: null,
              writes: CanvasWrites.succeeded(writes, {
                written,
                shown: kept?._tag === "Shared" ? kept.revision : null,
              }),
            };
          }),
        ),
      FailedWrite: ({ target, error }) => {
        const failure = failureOf(error);
        const step = advance(
          update(target, ({ writes }) => ({
            problem: problemOf(failure, error),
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
    });
  },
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
