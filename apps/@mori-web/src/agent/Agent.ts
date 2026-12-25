/**
 * The page's side of WebMCP: which agent tools each route registers, the two tools
 * only the page can answer, and how a tool call waits for the person.
 *
 * {@link layer} runs the agent toolkit in the page with `@mori/agent/Browser`, so a
 * call reaches hosts through the gateway with the tab's session. The launcher
 * registers the catalog's tools with {@link launcher}, and a workspace registers its
 * notebook's tools with {@link workspace}, with the host and notebook bound. Each
 * subscription's scope is the registration's, so leaving a route unregisters its
 * tools and closes the agent's stream of its notebook. Which operation tools a route
 * registers follows the operations its own catalog or notebook query reads, which the
 * page passes on with `Bridge.OfferTools`. A call that needs the page waits on the
 * page's `Bridge`.
 *
 * @module
 */
import * as Browser from "@mori/agent/Browser";
import * as Failure from "@mori/agent/Failure";
import * as Handlers from "@mori/agent/Handlers";
import * as Hosts from "@mori/agent/Hosts";
import * as Tools from "@mori/agent/Tools";
import * as Calls from "@mori/agent/Calls";
import * as WebMcp from "@mori/agent/WebMcp";
import type * as Notebook from "@mori/view/Notebook";
import { Cause, Effect, Layer, Option, PubSub, Schema, Stream } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { Subscription } from "effect/ui";
import {
  AnswerAgent,
  Bridge,
  FramedCanvas,
  OfferTools,
  ReportWorkspace,
  Show,
  offers,
} from "./Bridge.ts";
import type { Asked, Question } from "./Bridge.ts";

/** Reads what the person sees of the workspace. */
const WorkspaceRead = Tool.make("workspace_read", {
  description:
    "Returns the host, notebook, selected cell, open panes and Canvas viewport. On a phone, `view` names the one view that shows. Each entry in `tables` describes a copy of the selected cell's table. `index` is the zero-based pane position and `node` identifies the Canvas cell or frame. Pass `execution_id`, `revision` and `query` to data_query (`table`) for its rows. Read again after a rerun.",
  parameters: Schema.Struct({}),
  success: Schema.Json,
  failure: Failure.Failure,
  failureMode: "return",
})
  .annotate(Tool.Title, "Read workspace layout and visible tables")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

/** Changes what the person sees, as their own clicks would. */
const WorkspaceShow = Tool.make("workspace_show", {
  description:
    "Shows the person part of the notebook: selects `cell` in every pane, opens `panes` by view id from left to right, such as notebook and canvas, and frames the Canvas pane on `cells`. Returns what the person sees.",
  parameters: Schema.Struct(Show),
  success: Schema.Json,
  failure: Failure.Failure,
  failureMode: "return",
})
  .annotate(Tool.Title, "Focus cells and arrange workspace panes")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

/** The agent toolkit with the workspace's own tools. */
const workspaceToolkit = Toolkit.merge(
  Tools.toolkit,
  Toolkit.make(WorkspaceRead, WorkspaceShow),
);

const closed = Failure.local(
  "The workspace is closed",
  "The page no longer shows this notebook.",
  "Call workspace_read once the person opens it again.",
);

const asked = (bridge: Bridge["Service"], question: Question) =>
  Effect.flatMap(bridge.ask(question), (answer) =>
    answer._tag === "Confirmed" ? Effect.succeed(answer.result) : Effect.fail(closed),
  );

const pageHandlers = Toolkit.make(WorkspaceRead, WorkspaceShow).toLayer(
  Effect.gen(function* () {
    const bridge = yield* Bridge;
    return {
      workspace_read: () => asked(bridge, { _tag: "Read" }),
      workspace_show: (show) => asked(bridge, { _tag: "Show", ...show }),
    };
  }),
);

/** The tools the launcher registers, which need no open notebook. */
const catalogTools = [
  Tools.Catalog.name,
  Tools.NotebookCreate.name,
  Tools.NotebookManage.name,
];

/** The route the launcher offers its tools under. */
export const launcherRoute = "launcher";

/** The route a workspace offers its tools under. */
export const workspaceRoute = (target: Notebook.Target) =>
  JSON.stringify([target.host, target.notebook]);

/**
 * Registers the catalog's tools while the launcher shows, those of operations that
 * some host advertises. A notebook an agent opens with `notebook_manage`
 * (`open`) becomes `opened`, so the tab shows it.
 */
export const launcher = <Msg>(opened: (target: Notebook.Target) => Msg) =>
  Subscription.make(
    "webmcp",
    Stream.unwrap(
      Effect.gen(function* () {
        const bridge = yield* Bridge;
        const hosts = yield* Hosts.Service;
        yield* WebMcp.register(Tools.toolkit, {
          only: catalogTools,
          offered: offers(bridge, launcherRoute),
        });
        return Calls.calls.pipe(
          // The tab shows the notebook whatever the host answered, since a host
          // without an interface of its own refuses notebook.open.
          Stream.filter(
            (call) => call.tool === Tools.NotebookManage.name && call.action === "open",
          ),
          Stream.mapEffect((call) =>
            hosts.open({ host: call.host ?? "", notebook: call.notebook ?? "" }).pipe(
              Effect.tapError((failure) =>
                Effect.logWarning("mori.web.agent_open_failed", Cause.fail(failure)),
              ),
              Effect.option,
              Effect.scoped,
            ),
          ),
          Stream.filter(Option.isSome),
          Stream.map(({ value }) =>
            opened({ host: value.host.id, notebook: value.record.id }),
          ),
        );
      }),
    ),
  );

/**
 * Registers a notebook's tools while its workspace shows, with its host and notebook
 * bound. Each question a call asks becomes `asked`, and a delete of this notebook that
 * went through becomes `deleted`.
 */
export const workspace = <Msg>(
  target: Notebook.Target,
  on: { readonly asked: (asked: Asked) => Msg; readonly deleted: () => Msg },
) =>
  Subscription.make("webmcp", [target.host, target.notebook], ([host, notebook]) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const bridge = yield* Bridge;
        const hosts = yield* Hosts.Service;
        // Calls open the agent's own stream of the notebook, which leaves with the
        // route once the calls have ended.
        yield* Effect.addFinalizer(() => hosts.close({ host, notebook }));
        // Questions are read from before the first tool registers, so none is missed.
        const questions = yield* PubSub.subscribe(bridge.asked);
        yield* WebMcp.register(workspaceToolkit, {
          bound: { host, notebook },
          offered: offers(bridge, workspaceRoute({ host, notebook })),
          ask: bridge.ask,
        });
        return Stream.merge(
          Stream.fromSubscription(questions).pipe(Stream.map(on.asked)),
          Calls.calls.pipe(
            Stream.filter(
              (call) =>
                call.tool === Tools.NotebookDelete.name &&
                !call.failed &&
                call.notebook === notebook,
            ),
            Stream.map(on.deleted),
          ),
        );
      }),
    ),
  );

/** The agent toolkit in this page, with the services the routes register it with. */
export const layer = Layer.mergeAll(
  Handlers.layer,
  pageHandlers,
  AnswerAgent.layer,
  FramedCanvas.layer,
  OfferTools.layer,
  ReportWorkspace.layer,
).pipe(
  Layer.provideMerge(Layer.mergeAll(Bridge.layer, Calls.Calls.layer)),
  Layer.provideMerge(Browser.layer({ name: "Browser agent" })),
);
