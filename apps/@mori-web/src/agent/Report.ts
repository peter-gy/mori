/**
 * Tells an agent what the person sees of the workspace.
 *
 * It answers a question the page's `Bridge` asked once the route shows the change, with
 * the open panes, the cells in the Canvas pane's viewport and the tables on screen.
 *
 * @module
 */
import * as Table from "@mori/view/Table";
import { Effect, Option, Schema, Stream } from "effect";
import { Command, Router } from "effect/ui";
import { WorkspaceRoute } from "../routes.ts";
import { Bridge, renderTimeout } from "./Bridge.ts";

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
