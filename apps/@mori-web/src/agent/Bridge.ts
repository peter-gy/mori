/**
 * How a tool call waits for the page: what it asks, how the page answers, and the
 * cells it asks the Canvas pane to frame.
 *
 * A call that needs the page asks it through {@link Bridge}: what the person sees, a
 * change of what they see, or their consent to delete the notebook or to finish a save.
 * The workspace answers each question once the route shows the change, with
 * {@link ReportWorkspace}, or once the person decides, with {@link AnswerAgent}, and
 * the call settles with that answer. A request to frame cells waits in the bridge
 * until the Canvas pane, opened then or before, has framed them, which it follows
 * through {@link framing}.
 *
 * @module
 */
import * as Failure from "@mori/agent/Failure";
import type * as Snapshot from "@mori/view/Snapshot";
import {
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  PubSub,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { Command, Subscription } from "effect/ui";

/** What `workspace_show` changes: the selected cell, the panes, and the framed cells. */
export const Show = {
  cell: Schema.optionalKey(
    Schema.String.annotate({
      description: "A cell's id or name, or a variable it defines.",
    }),
  ),
  panes: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "View ids, at most three. workspace_read lists the open ones.",
    }),
  ),
  cells: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Cells the Canvas pane's camera frames.",
    }),
  ),
};

/** What a tool call asks the page. */
export const Question = Schema.Union([
  Schema.TaggedStruct("Delete", { host: Schema.String, notebook: Schema.String }),
  Schema.TaggedStruct("Save", {
    host: Schema.String,
    notebook: Schema.String,
    failure: Failure.Failure,
  }),
  Schema.TaggedStruct("Read", {}),
  Schema.TaggedStruct("Show", Show),
  /** The call stopped waiting, as when the agent cancelled it. */
  Schema.TaggedStruct("Withdrawn", {}),
]);
export type Question = typeof Question.Type;

/** What the page answers: go ahead, with a result, or decline. */
export const Answer = Schema.Union([
  Schema.TaggedStruct("Confirmed", { result: Schema.Json }),
  Schema.TaggedStruct("Declined", {}),
]);
export type Answer = typeof Answer.Type;

/** A question and the number its answer names. */
export const Asked = Schema.Struct({ id: Schema.Number, question: Question });
export type Asked = typeof Asked.Type;

/** Cells an agent asked the Canvas pane to frame, by the question that asked. */
export interface Framing {
  readonly key: string;
  readonly cells: ReadonlyArray<string>;
}

/** The questions tool calls wait on, their answers, and the framing they ask for. */
export class Bridge extends Context.Service<
  Bridge,
  {
    readonly asked: PubSub.PubSub<Asked>;
    /** Asks the page and waits for its answer. */
    readonly ask: (question: Question) => Effect.Effect<Answer>;
    /** Answers question `id`. An answer to a question no one waits on is dropped. */
    readonly answer: (id: number, answer: Answer) => Effect.Effect<void>;
    /** The framing the Canvas pane shows until the question that asked is answered. */
    readonly framing: SubscriptionRef.SubscriptionRef<Framing | null>;
  }
>()("web/Agent/Bridge") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const asked = yield* PubSub.unbounded<Asked>();
      const framing = yield* SubscriptionRef.make<Framing | null>(null);
      const pending = new Map<number, Deferred.Deferred<Answer>>();
      let next = 0;
      return {
        asked,
        framing,
        ask: (question: Question) =>
          Effect.gen(function* () {
            const id = next++;
            const answered = yield* Deferred.make<Answer>();
            pending.set(id, answered);
            yield* PubSub.publish(asked, { id, question });
            return yield* Deferred.await(answered).pipe(
              Effect.onInterrupt(() =>
                PubSub.publish(asked, { id, question: { _tag: "Withdrawn" } }),
              ),
              Effect.ensuring(Effect.sync(() => pending.delete(id))),
            );
          }),
        answer: (id: number, answer: Answer) =>
          Effect.suspend(() => {
            const waiting = pending.get(id);
            return waiting === undefined
              ? Effect.void
              : Effect.asVoid(Deferred.succeed(waiting, answer));
          }),
      };
    }),
  );
}

/** Answers a question a tool call waits on. */
export class AnswerAgent extends Command.Service<AnswerAgent>()("web/Agent/Answer", {
  args: { id: Schema.Number, answer: Answer },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const bridge = yield* Bridge;
      return ({ id, answer }) => bridge.answer(id, answer);
    }),
  );
}

/** What the workspace shows once the route says it. */
const Workspace = Schema.Struct({
  host: Schema.String,
  notebook: Schema.String,
  cell: Schema.NullOr(Schema.String),
  panes: Schema.Array(Schema.String),
});

/** The Canvas pane's arrangement and the cells in its viewport, or null without one. */
const canvasShown = () => {
  const canvas = document.querySelector<HTMLElement>(".canvas[data-ready]");
  const viewport = canvas?.querySelector("[data-canvas-viewport]");
  if (canvas === null || viewport === null || viewport === undefined) {
    return null;
  }
  const view = viewport.getBoundingClientRect();
  const cells = [...canvas.querySelectorAll<HTMLElement>("[data-node]")].flatMap(
    (node) => {
      const box = node.getBoundingClientRect();
      const inside =
        box.width > 0 &&
        box.right > view.left &&
        box.left < view.right &&
        box.bottom > view.top &&
        box.top < view.bottom;
      return inside ? Option.toArray(Option.fromNullishOr(node.dataset.node)) : [];
    },
  );
  return { arrangement: canvas.dataset.arrangement ?? null, cells };
};

/**
 * Answers question `id` with what the workspace shows, after the Canvas pane, when it
 * is one of `panes`, has drawn and framed `framed`.
 */
export class ReportWorkspace extends Command.Service<ReportWorkspace>()(
  "web/Agent/ReportWorkspace",
  {
    args: {
      id: Schema.Number,
      workspace: Workspace,
      canvas: Schema.Boolean,
      framed: Schema.Array(Schema.String),
    },
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const bridge = yield* Bridge;
      return ({ id, workspace, canvas, framed }) =>
        Effect.gen(function* () {
          const key = `agent:${id}`;
          if (framed.length > 0) {
            yield* SubscriptionRef.set(bridge.framing, { key, cells: framed });
          }
          if (canvas) {
            // The pane may open with this change, so it gets time to draw.
            yield* Effect.sync(canvasShown).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("50 millis"),
                until: (shown) => shown !== null,
                times: 60,
              }),
            );
            // The camera glides to the framed cells before the viewport is read.
            yield* framed.length > 0 ? Effect.sleep("700 millis") : Effect.void;
          }
          yield* bridge.answer(id, {
            _tag: "Confirmed",
            result: { ...workspace, canvas: canvasShown() },
          });
          yield* SubscriptionRef.update(bridge.framing, (current) =>
            current?.key === key ? null : current,
          );
        });
    }),
  );
}

/** The cell a reference names: its id, its name, or a variable it defines. */
export const cellOf = (snapshot: Snapshot.Snapshot, reference: string) =>
  snapshot.cells.find((cell) => cell.id === reference) ??
  snapshot.cells.find((cell) => cell.name === reference) ??
  snapshot.cells.find((cell) => cell.defs.includes(reference));

/** The framing the Canvas pane shows, as `framed` of the cells' ids. */
export const framing = <Msg>(framed: (framing: Framing) => Msg) =>
  Subscription.make(
    "agent-framing",
    Stream.unwrap(
      Effect.gen(function* () {
        const bridge = yield* Bridge;
        return SubscriptionRef.changes(bridge.framing).pipe(
          Stream.filter((current) => current !== null),
          Stream.map(framed),
        );
      }),
    ),
  );
