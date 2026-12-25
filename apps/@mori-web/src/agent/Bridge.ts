/**
 * How a tool call waits for the page: what it asks, how the page answers, and the
 * cells it asks the Canvas pane to frame.
 *
 * A call that needs the page asks it through {@link Bridge}: what the person sees, a
 * change of what they see, or their consent to delete the notebook or to finish a save.
 * The workspace answers each question once the route shows the change, with
 * {@link ReportWorkspace}, or once the person decides, with {@link AnswerAgent}, and
 * the call settles with that answer. A request to frame cells waits in the bridge
 * until the Canvas pane, opened then or before, follows it through {@link framing}
 * and reports with {@link FramedCanvas} that its camera rests on them.
 *
 * Each route tells the bridge with {@link OfferTools} which operations its target
 * advertises, as its own catalog or notebook query reads them, and the route's tools
 * follow that set through {@link offers}.
 *
 * @module
 */
import { WorkspaceRoute } from "../routes.ts";
import * as Failure from "@mori/agent/Failure";
import type * as Notebook from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import {
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  PubSub,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { Command, Router, Subscription } from "effect/ui";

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
  Schema.TaggedStruct("Run", {
    host: Schema.String,
    notebook: Schema.String,
    cells: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("Execute", {
    host: Schema.String,
    notebook: Schema.String,
    code: Schema.String,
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

/**
 * The operations each route's target advertises, by route. A page the browser brings back
 * reads nothing new, so its route keeps what it offered.
 */
export type Offers = ReadonlyMap<string, ReadonlyArray<string>>;

/**
 * How long a workspace tool waits for a route or the Canvas camera to settle.
 */
const renderTimeout = "10 seconds";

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
    /** Shows `framing` to the Canvas pane and waits until its camera rests on it. */
    readonly frame: (framing: Framing) => Effect.Effect<void>;
    /** Reports that the Canvas pane's camera rests on the framing `key` names. */
    readonly framed: (key: string) => Effect.Effect<void>;
    /** The operations the routes advertise, as their own queries read them. */
    readonly offered: SubscriptionRef.SubscriptionRef<Offers>;
  }
>()("web/Agent/Bridge") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const asked = yield* PubSub.unbounded<Asked>();
      const framing = yield* SubscriptionRef.make<Framing | null>(null);
      const offered = yield* SubscriptionRef.make<Offers>(new Map());
      const pending = new Map<number, Deferred.Deferred<Answer>>();
      const resting = new Map<string, Deferred.Deferred<void>>();
      let next = 0;
      return {
        asked,
        framing,
        offered,
        frame: (shown: Framing) =>
          Effect.gen(function* () {
            const rests = yield* Deferred.make<void>();
            resting.set(shown.key, rests);
            yield* SubscriptionRef.set(framing, shown);
            yield* Deferred.await(rests).pipe(Effect.timeoutOption(renderTimeout));
          }).pipe(
            Effect.ensuring(
              Effect.andThen(
                Effect.sync(() => resting.delete(shown.key)),
                SubscriptionRef.update(framing, (current) =>
                  current?.key === shown.key ? null : current,
                ),
              ),
            ),
          ),
        framed: (key: string) =>
          Effect.suspend(() => {
            const rests = resting.get(key);
            return rests === undefined
              ? Effect.void
              : Effect.asVoid(Deferred.succeed(rests, undefined));
          }),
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
  /** The one view of `panes` or beside them that a compact window shows. */
  view: Schema.optionalKey(Schema.String),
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

const decodeShown = Schema.decodeUnknownOption(Table.Shown);

const Selected = Schema.Struct({
  execution_id: Schema.String,
  revision: Schema.String,
});

/** A pane may appear twice, and a canvas frame may repeat a cell's table. */
const tablesShown = (selected: typeof Selected.Type | null) =>
  selected === null
    ? []
    : [...document.querySelectorAll<HTMLElement>(".pane[data-view]")].flatMap(
        (pane, index) =>
          [...pane.querySelectorAll<HTMLElement>("[data-relation-query]")].flatMap(
            (table) => {
              const decoded = decodeShown(table.dataset.relationQuery);
              if (Option.isNone(decoded)) {
                return [];
              }
              const shown = decoded.value;
              if (
                shown.execution_id !== selected.execution_id ||
                shown.revision !== selected.revision
              ) {
                return [];
              }
              const node = table.closest<HTMLElement>("[data-node]")?.dataset.node;
              return [
                { pane: pane.dataset.view ?? "", index, node: node ?? null, ...shown },
              ];
            },
          ),
      );

/** Reports the committed layout and the queries for the selected table revision. */
export class ReportWorkspace extends Command.Service<ReportWorkspace>()(
  "web/Agent/ReportWorkspace",
  {
    args: {
      id: Schema.Number,
      workspace: Workspace,
      route: Schema.NullOr(WorkspaceRoute),
      canvas: Schema.Boolean,
      framed: Schema.Array(Schema.String),
      table: Schema.NullOr(Selected),
    },
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const bridge = yield* Bridge;
      const router = yield* Router.Router;
      return ({ id, workspace, canvas, framed, table, route }) =>
        Effect.gen(function* () {
          if (route !== null) {
            const outcome = yield* router.patchSearch(
              route,
              {
                cell: workspace.cell ?? undefined,
                panes: workspace.panes.join(","),
                view: workspace.view,
                sheet: undefined,
              },
              { history: "push" },
            );
            if (outcome !== "navigated") {
              return yield* bridge.answer(id, { _tag: "Declined" });
            }
          }
          const seq = router.location().seq;
          const settled = yield* router.settled.pipe(
            Stream.filter((event) => event.location.seq >= seq),
            Stream.runHead,
            Effect.timeoutOption(renderTimeout),
            Effect.map(Option.flatten),
          );
          if (Option.isNone(settled) || settled.value.location.seq !== seq) {
            return yield* bridge.answer(id, { _tag: "Declined" });
          }
          if (canvas) {
            yield* bridge.frame({ key: `agent:${id}`, cells: framed });
          }
          if (router.location().seq !== seq) {
            return yield* bridge.answer(id, { _tag: "Declined" });
          }
          yield* bridge.answer(id, {
            _tag: "Confirmed",
            result: {
              ...workspace,
              canvas: canvasShown(),
              tables: tablesShown(table),
            },
          });
        });
    }),
  );
}

/** Reports that the Canvas pane's camera rests on the framing `key` names. */
export class FramedCanvas extends Command.Service<FramedCanvas>()(
  "web/Agent/FramedCanvas",
  { args: { key: Schema.String } },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const bridge = yield* Bridge;
      return ({ key }) => bridge.framed(key);
    }),
  );
}

/** The route the launcher offers its tools under. */
export const launcherRoute = "launcher";

/** The route a workspace offers its tools under. */
export const workspaceRoute = ({ host, notebook }: Notebook.Target) =>
  JSON.stringify([host, notebook]);

/** Tells the tools of `route` which operations its target advertises. */
export class OfferTools extends Command.Service<OfferTools>()("web/Agent/OfferTools", {
  args: { route: Schema.String, operations: Schema.Array(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const bridge = yield* Bridge;
      return ({ route, operations }) =>
        SubscriptionRef.update(bridge.offered, (offered) =>
          new Map(offered).set(route, operations),
        );
    }),
  );
}

/** The operations the target of `route` advertises, each time the set changes. */
export const offers = (bridge: Bridge["Service"], route: string) =>
  SubscriptionRef.changes(bridge.offered).pipe(
    Stream.map((offered) => offered.get(route)),
    Stream.changes,
    Stream.filter((operations) => operations !== undefined),
    Stream.map((operations): ReadonlySet<string> => new Set(operations)),
  );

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
