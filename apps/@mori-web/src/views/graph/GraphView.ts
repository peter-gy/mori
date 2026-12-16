/**
 * The notebook as its computation graph, in dependency layers.
 *
 * Every node carries its cell's state, so a parameter edit shows as a wave: the
 * dependents turn outdated, then queued and running as executions arrive, then
 * current again. Selecting a node lights the cells it depends on and the cells that
 * depend on it. On a composite host, an edge between engines is a handoff, and once a
 * run's segment reports the bytes that crossed it, the edge names their size.
 *
 * @module
 */
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dot, Logo, Tag } from "@mori/design";
import { cellEngineLabel, cellLogo } from "../../engines.ts";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Effect, Queue, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  AfterglowFields,
  ChangedNotebook,
  TouchedCells,
  agentCalls,
  delayOf,
  glowOf,
  initial,
  observe,
  resultsOf,
  touch,
} from "../../components/Afterglow.ts";
import {
  duration,
  explain,
  reasonText,
  statusText,
  transferText,
} from "@mori/render/Result";
import { fit, graphLayout, nodeHeight, nodeWidth } from "./layout.ts";
import "./graph.css";

const GraphViewMessage = UiSchema.TaggedEnum({
  ClickedNode: { cell: Schema.String },
  PressedNodeKey: { cell: Schema.String, key: Schema.String },
  ClickedCanvas: {},
  ChangedNotebook,
  TouchedCells,
  ResizedCanvas: { width: Schema.Number },
});

/** Reports the canvas's width whenever it changes, so rows wrap to fit the pane. */
export const TrackWidth = Mount.makeStream("TrackWidth", {}, (node: HTMLElement) =>
  Stream.callback<number>(
    Effect.fnUntraced(function* (queue) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const observer = new ResizeObserver(([entry]) => {
            if (entry !== undefined) {
              Queue.offerUnsafe(queue, Math.round(entry.contentRect.width));
            }
          });
          observer.observe(node);

          return observer;
        }),
        (observer) => Effect.sync(() => observer.disconnect()),
      );
    }),
    { bufferSize: 1, strategy: "sliding" },
  ).pipe(Stream.changes),
);

const clip = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;

const graphStatus = (cell: Snapshot.Cell) =>
  cell.status === "outdated" ? "outdated" : statusText(cell);

const metaOf = (cell: Snapshot.Cell) => {
  const took =
    cell.startedAt !== null && cell.completedAt !== null
      ? ` · ${duration(cell.completedAt - cell.startedAt)}`
      : "";

  return cell.status === "current" && !cell.needsRun
    ? `current${took}`
    : graphStatus(cell);
};

const legend: ReadonlyArray<readonly [Snapshot.Status, string]> = [
  ["current", "current"],
  ["outdated", "outdated"],
  ["queued", "queued"],
  ["running", "running"],
  ["failed", "failed"],
  ["skipped", "skipped"],
  ["unexecuted", "not run"],
];

const GraphViewDef = Html.component({
  name: "GraphView",
  props: View.Props,
  model: Schema.Struct({ ...AfterglowFields, width: Schema.Number }),
  message: GraphViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
      onChange: (result) =>
        GraphViewMessage.ChangedNotebook({ results: resultsOf(result) }),
    },
  },
});

const Detail = GraphViewDef.fragment(
  (h, snapshot: Snapshot.Snapshot, cell: Snapshot.Cell) => {
    const up = Snapshot.upstream(snapshot, cell.id).size;
    const down = Snapshot.downstream(snapshot, cell.id).size;
    const received = Composite.received(snapshot).get(cell.id) ?? [];

    return h.aside
      .class("graph-detail")
      .attr("aria-label", "Selected cell")
      .children(
        h.div
          .class("graph-detail-head")
          .children(
            Dot(h, cell.status),
            h.span.class("graph-detail-label md-mono").children(cell.label),
            cell.engine !== null &&
              h.span.class("md-caption").children(cellEngineLabel(cell.engine)),
            Tag(h, cell.status).children(graphStatus(cell)),
          ),
        cell.status === "outdated" &&
          h.p
            .class("graph-detail-reason")
            .children(
              cell.detail === null
                ? cell.reason === null
                  ? ""
                  : reasonText[cell.reason]
                : (({ cause, via }) =>
                    via.length === 0 ? cause : `${cause}, via ${via.join(" → ")}`)(
                    explain(cell.detail),
                  ),
            ),
        h.dl
          .class("graph-detail-facts")
          .children(
            h.div.children(
              h.dt.children("defines"),
              h.dd.class("md-data").children(cell.defs.join(", ") || "–"),
            ),
            h.div.children(
              h.dt.children("reads"),
              h.dd
                .class("md-data")
                .children(cell.refs.filter((ref) => ref !== "mo").join(", ") || "–"),
            ),
            h.div.children(
              h.dt.children("upstream"),
              h.dd.class("md-data").children(String(up)),
            ),
            h.div.children(
              h.dt.children("downstream"),
              h.dd.class("md-data").children(String(down)),
            ),
            received.length > 0 &&
              h.div.children(
                h.dt.children("received"),
                h.dd
                  .class("md-data")
                  .children(
                    received
                      .map((input) => `${input.name} ${transferText(input)}`)
                      .join(" · "),
                  ),
              ),
          ),
      );
  },
);

const Canvas = GraphViewDef.fragment(
  (
    h,
    snapshot: Snapshot.Snapshot,
    glowing: ReadonlyMap<string, string>,
    width: number,
  ) => {
    const selected = h.props.selected;
    // The canvas may shrink to 80% before it scrolls, so it fits a quarter more.
    // Edges that pass between nodes take room too, so rows narrow until the drawing
    // fits.
    const room = width / 0.8;
    const widest = width === 0 ? 4 : fit(room);
    const drawings = Array.from({ length: widest }, (_, at) =>
      graphLayout(snapshot.cells, snapshot.edges, widest - at),
    );
    const placed =
      drawings.find((drawn) => width === 0 || drawn.width <= room) ??
      drawings.reduce((narrowest, drawn) =>
        drawn.width < narrowest.width ? drawn : narrowest,
      );
    const byId = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
    const received = Composite.received(snapshot);
    const up =
      selected === null ? new Set<string>() : Snapshot.upstream(snapshot, selected);
    const down =
      selected === null ? new Set<string>() : Snapshot.downstream(snapshot, selected);

    const relationOf = (id: string) =>
      selected === null
        ? undefined
        : id === selected
          ? "selected"
          : up.has(id)
            ? "upstream"
            : down.has(id)
              ? "downstream"
              : "dim";

    const linkRelation = (from: string, to: string) => {
      if (selected === null) {
        return undefined;
      }

      if ((to === selected || up.has(to)) && up.has(from)) {
        return "upstream";
      }

      if ((from === selected || down.has(from)) && down.has(to)) {
        return "downstream";
      }

      return "dim";
    };

    const linkState = (to: string) => {
      const status = byId.get(to)?.status;

      return status === "running" || status === "queued"
        ? "flowing"
        : status === "outdated"
          ? "outdated"
          : undefined;
    };

    return h.svg
      .class("graph-svg")
      .attrs({
        viewBox: `0 0 ${placed.width} ${placed.height}`,
        role: "group",
        "aria-label": "Computation graph",
      })
      .style({ "--graph-width": `${placed.width}px` })
      .children(
        h.rect
          .class("graph-backdrop")
          .attrs({
            x: "0",
            y: "0",
            width: String(placed.width),
            height: String(placed.height),
          })
          .on("click", GraphViewMessage.ClickedCanvas()),
        h.g.class("graph-links").children(
          placed.routes.map((link) => {
            const from = byId.get(link.from);
            const to = byId.get(link.to);
            const handoff = Composite.crosses(from?.engine ?? null, to?.engine ?? null);
            const moved = (received.get(link.to) ?? []).filter((input) =>
              link.names.includes(input.name),
            );

            return h.g
              .key(JSON.stringify([link.from, link.to]))
              .class("graph-link")
              .attrs({
                "data-handoff": handoff ? "" : undefined,
                "data-transfer": moved.length > 0 ? "" : undefined,
                role: handoff ? "img" : undefined,
                "aria-label":
                  handoff && from && to
                    ? [
                        `Engine handoff, ${from.label} to ${to.label}`,
                        ...(moved.length > 0
                          ? moved.map((input) => `${input.name} ${transferText(input)}`)
                          : link.names),
                      ].join(", ")
                    : undefined,
                "data-relation": linkRelation(link.from, link.to),
                "data-state": linkState(link.to),
              })
              .children(
                h.path.attr("d", link.d),
                handoff && h.path.class("graph-link-tip").attr("d", link.tip),
              );
          }),
        ),
        h.g.class("graph-nodes").children(
          snapshot.cells.map((cell) => {
            const box = placed.boxes.get(cell.id);
            const logo = cell.engine === null ? undefined : cellLogo(cell.engine);
            const engine = cell.engine === null ? null : cellEngineLabel(cell.engine);

            if (box === undefined) {
              return null;
            }

            return h.g
              .key(cell.id)
              .class("graph-node")
              .attrs({
                "data-status": cell.status,
                "data-relation": relationOf(cell.id),
                role: "button",
                tabindex: "0",
                "aria-pressed": cell.id === selected ? "true" : "false",
                "aria-label": [cell.label, engine, graphStatus(cell)]
                  .filter(Boolean)
                  .join(", "),
              })
              .style({ transform: `translate(${box.x}px, ${box.y}px)` })
              .on("click", GraphViewMessage.ClickedNode({ cell: cell.id }))
              .on(
                "keydown",
                ({ key }) =>
                  key === "Enter" || key === " " || key === "Escape"
                    ? GraphViewMessage.PressedNodeKey({ cell: cell.id, key })
                    : undefined,
                { preventDefault: true },
              )
              .children(
                cell.status === "running" &&
                  h.rect.class("graph-node-halo").attrs({
                    x: "-3",
                    y: "-3",
                    width: String(nodeWidth + 6),
                    height: String(nodeHeight + 6),
                    rx: "10",
                  }),
                h.rect.class("graph-node-box").attrs({
                  x: "0.5",
                  y: "0.5",
                  width: String(nodeWidth - 1),
                  height: String(nodeHeight - 1),
                  rx: "8",
                }),
                h.rect.class("graph-node-mark").attrs({
                  x: "10",
                  y: "11",
                  width: "2",
                  height: String(nodeHeight - 22),
                  rx: "1",
                }),
                h.svgText
                  .class("graph-node-label")
                  .attrs({ x: "20", y: "19" })
                  .children(clip(cell.label, logo === undefined ? 24 : 20)),
                logo !== undefined &&
                  h.foreignObject
                    .class("graph-node-logo")
                    .attrs({
                      x: String(nodeWidth - 28),
                      y: "14",
                      width: "16",
                      height: "16",
                      "aria-hidden": "true",
                    })
                    .children(Logo(h, logo, 16)),
                h.svgText
                  .class("graph-node-meta")
                  .attrs({ x: "20", y: "33" })
                  .children(clip(metaOf(cell), 30)),
                glowOf(glowing, cell) !== undefined &&
                  h.rect
                    .key(`glow-${glowOf(glowing, cell)}`)
                    .class("graph-node-glow")
                    .attrs({
                      x: "0.5",
                      y: "0.5",
                      width: String(nodeWidth - 1),
                      height: String(nodeHeight - 1),
                      rx: "8",
                    })
                    .style({ animationDelay: delayOf(cell.layer) }),
              );
          }),
        ),
      );
  },
);

export const GraphView = GraphViewDef.make({
  init: () => ({ ...initial, width: 0 }),
  update: {
    ChangedNotebook: ($, { results }) => $.evolve(observe($.model, results)),
    TouchedCells: ($, { cells, key }) => {
      const live = Notebook.ready($.queries.notebook);
      return live === undefined ? $.model : $.evolve(touch($.model, live, cells, key));
    },
    ResizedCanvas: ($, { width }) => $.evolve({ width }),
    ClickedNode: ($, { cell }) =>
      $.emit(View.Events.Selected({ cell: $.props.selected === cell ? null : cell })),
    PressedNodeKey: ($, { cell, key }) =>
      $.emit(
        View.Events.Selected({
          cell: key === "Escape" || $.props.selected === cell ? null : cell,
        }),
      ),
    ClickedCanvas: ($) =>
      $.props.selected === null
        ? $.model
        : $.emit(View.Events.Selected({ cell: null })),
  },
  subscriptions: ({ props }) => [
    agentCalls(props, (touched) => GraphViewMessage.TouchedCells(touched)),
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: () =>
        h.p.class("view-empty").children("The document's stream stopped."),
      onSuccess: ({ value: snapshot }) => {
        const selected = Snapshot.cell(snapshot, h.props.selected);
        const hasHandoffs = snapshot.composite && Composite.handoffs(snapshot).size > 0;

        return h.div
          .class("graph")
          .attr("data-composite", snapshot.composite ? "" : undefined)
          .children(
            h.ul
              .class("graph-legend")
              .attr("aria-label", "Legend")
              .children(
                legend.map(([status, label]) =>
                  h.li.key(status).children(Dot(h, status), label),
                ),
                hasHandoffs &&
                  h.li.children(
                    h.span.class("graph-handoff-key").attr("aria-hidden", "true"),
                    "Engine handoff",
                  ),
              ),
            snapshot.cells.length === 0
              ? h.p
                  .class("view-empty")
                  .children(
                    snapshot.phase === "live"
                      ? "This document has no cells yet."
                      : "Reading the document…",
                  )
              : h.div
                  .class("graph-scroll")
                  .onMount(
                    TrackWidth().pipe(
                      Mount.map((width) => GraphViewMessage.ResizedCanvas({ width })),
                    ),
                  )
                  .children(Canvas(h, snapshot, model.glowing, model.width)),
            selected !== undefined && Detail(h, snapshot, selected),
          );
      },
    }),
});
