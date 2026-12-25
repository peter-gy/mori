/**
 * The agent toolkit as the page registers it, with the two tools only the page can
 * answer.
 *
 * It holds every tool's schema and handler and the Arrow reader behind them, so
 * `Agent` loads it in a chunk of its own, once a route shows in a browser that has an
 * agent.
 *
 * @module
 */
import * as Browser from "@mori/agent/Browser";
import * as Calls from "@mori/agent/Calls";
import * as Failure from "@mori/agent/Failure";
import * as Handlers from "@mori/agent/Handlers";
import * as Hosts from "@mori/agent/Hosts";
import * as Tools from "@mori/agent/Tools";
import * as WebMcp from "@mori/agent/WebMcp";
import type * as Notebook from "@mori/view/Notebook";
import { Cause, Effect, Layer, Option, Schema, Stream } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { Bridge, Show, launcherRoute, offers, workspaceRoute } from "./Bridge.ts";
import type { Question } from "./Bridge.ts";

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

/**
 * Registers the catalog's tools, those of operations that some host advertises, and
 * emits each notebook an agent opens with `notebook_manage` (`open`).
 */
export const launcher = Stream.unwrap(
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
      Stream.map(({ value }): Notebook.Target => ({
        host: value.host.id,
        notebook: value.record.id,
      })),
    );
  }),
);

/**
 * Registers a notebook's tools with its host and notebook bound, and emits once a call
 * deleted the notebook.
 */
export const workspace = (target: Notebook.Target) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const bridge = yield* Bridge;
      const hosts = yield* Hosts.Service;
      // Calls open the agent's own stream of the notebook, which leaves with the
      // route once the calls have ended.
      yield* Effect.addFinalizer(() => hosts.close(target));
      yield* WebMcp.register(workspaceToolkit, {
        bound: target,
        offered: offers(bridge, workspaceRoute(target)),
        ask: bridge.ask,
      });
      return Calls.calls.pipe(
        Stream.filter(
          (call) =>
            call.tool === Tools.NotebookDelete.name &&
            !call.failed &&
            call.notebook === target.notebook,
        ),
        Stream.map((): "deleted" => "deleted"),
      );
    }),
  );

/** The handlers and what they reach, through the gateway that serves the page. */
export const layer = Layer.mergeAll(Handlers.layer, pageHandlers).pipe(
  Layer.provideMerge(Browser.layer({ name: "Browser agent" })),
);
