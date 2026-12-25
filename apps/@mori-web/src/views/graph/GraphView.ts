/**
 * The notebook as its computation graph, in dependency layers.
 *
 * Every node carries its cell's state, so a parameter edit shows as a wave: the
 * dependents turn outdated, then queued and running as executions arrive, then
 * current again. Selecting a node lights the cells it depends on and the cells that
 * depend on it, and the Variables view shows what it defines and read. On a
 * composite host, an edge between engines marks a transfer, and once a run's segment
 * reports the bytes that crossed it, the edge names their size.
 *
 * @module
 */
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dot, Icon, Logo } from "@mori/design";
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
import * as Approach from "@mori/render/Approach";
import { duration, statusText, transferText } from "@mori/render/Result";
import { graphLayout } from "./layout.ts";
import type { Box, Route } from "./layout.ts";
import "./graph.css";

const GraphViewMessage = UiSchema.TaggedEnum({
  ClickedNode: { cell: Schema.String },
  PressedNodeKey: { cell: Schema.String, key: Schema.String },
  ClickedCanvas: {},
  ChangedNotebook,
  TouchedCells,
  ResizedCanvas: { width: Schema.Number },
  ToggledLegend: {},
});

/** Where each notebook's graph was left: how far its pane had scrolled, and the selection. */
const places = new Map<string, { top: number; selected: string | null }>();

/** Whether an event's target is an element rather than the document. */
const isElement = (target: EventTarget | null): target is Element =>
  target !== null && "scrollTop" in target;

/** The space a shown node keeps from the pane's edges. */
const margin = 12;

/** Scrolls `pane` as little as it takes to show `node` between the pane's paddings. */
const show = (node: Element, pane: Element) => {
  const style = getComputedStyle(pane);
  const box = node.getBoundingClientRect();
  const view = pane.getBoundingClientRect();
  const above =
    box.top - view.top - (Number.parseFloat(style.paddingTop) || 0) - margin;
  const below =
    box.bottom - view.bottom + (Number.parseFloat(style.paddingBottom) || 0) + margin;
  if (above < 0) {
    pane.scrollTop += above;
  } else if (below > 0) {
    pane.scrollTop += Math.min(above, below);
  }
};
/**
 * Brings the graph back to where its pane had scrolled when it was last open, and
 * scrolls to a node when its cell becomes the selected one, here or elsewhere.
 */
export const KeepPlace = Mount.make(
  "KeepGraphPlace",
  {
    args: {
      key: Schema.String,
      /** Whether the drawing has its final size. */
      drawn: Schema.Boolean,
      selected: Schema.NullOr(Schema.String),
    },
  },
  (root: HTMLElement, { key }, changes) =>
    Effect.gen(function* () {
      let selected: string | null | undefined;
      const left = places.get(key);
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const listening = new AbortController();
          document.addEventListener(
            "scroll",
            ({ target }) => {
              if (
                selected !== undefined &&
                isElement(target) &&
                target.contains(root)
              ) {
                places.set(key, { top: target.scrollTop, selected });
              }
            },
            { capture: true, passive: true, signal: listening.signal },
          );
          return listening;
        }),
        (listening) => Effect.sync(() => listening.abort()),
      );
      yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          const pane = Approach.scroller(root);
          if (!next.drawn || selected === next.selected) {
            return;
          }
          const first = selected === undefined;
          selected = next.selected;
          if (first && left !== undefined && pane !== null) {
            pane.scrollTop = left.top;
          }
          if (
            selected !== null &&
            pane !== null &&
            !(first && left?.selected === selected)
          ) {
            const node = root.querySelector(
              `[data-graph-cell="${CSS.escape(selected)}"]`,
            );
            if (node !== null) {
              show(node, pane);
            }
          }
          places.set(key, { top: pane?.scrollTop ?? 0, selected });
        }),
      );
      return Component.noop;
    }),
);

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
  model: Schema.Struct({
    ...AfterglowFields,
    /** The room for the drawing, or null until it is measured. */
    width: Schema.NullOr(Schema.Number),
    /** Whether a narrow pane shows the legend, which folds away there. */
    legend: Schema.Boolean,
  }),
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

/**
 * How a node or an edge relates to the selected cell. The graph dims those that don't, so
 * a selection draws only the ones that do again.
 */
type Relation = "selected" | "upstream" | "downstream" | undefined;

const Link = GraphViewDef.fragment(
  (
    h,
    link: Route,
    relation: Relation,
    state: "flowing" | "outdated" | undefined,
    /** The names of the engines' transfer, or null for an edge within one engine. */
    crossing: string | null,
    transferred: boolean,
  ) =>
    h.g
      .key(JSON.stringify([link.from, link.to]))
      .class("graph-link")
      .attrs({
        "data-crosses": crossing === null ? undefined : "",
        "data-transfer": transferred ? "" : undefined,
        role: crossing === null ? undefined : "img",
        "aria-label": crossing ?? undefined,
        "data-relation": relation,
        "data-state": state,
      })
      .children(
        h.path.attr("d", link.d),
        crossing !== null && h.path.class("graph-link-tip").attr("d", link.tip),
      ),
);

const Node = GraphViewDef.fragment(
  (h, cell: Snapshot.Cell, box: Box, relation: Relation, glow: string | undefined) => {
    const logo = cell.engine === null ? undefined : cellLogo(cell.engine);
    const engine = cell.engine === null ? null : cellEngineLabel(cell.engine);
    const { width, height } = box;

    return h.g
      .key(cell.id)
      .class("graph-node")
      .attrs({
        "data-graph-cell": cell.id,
        "data-status": cell.status,
        "data-relation": relation,
        role: "button",
        tabindex: "0",
        "aria-pressed": relation === "selected" ? "true" : "false",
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
            width: String(width + 6),
            height: String(height + 6),
            rx: "10",
          }),
        h.rect.class("graph-node-hit").attrs({
          x: "-6",
          y: "-6",
          width: String(width + 12),
          height: String(height + 12),
        }),
        h.rect.class("graph-node-box").attrs({
          x: "0.5",
          y: "0.5",
          width: String(width - 1),
          height: String(height - 1),
          rx: "8",
        }),
        h.rect.class("graph-node-mark").attrs({
          x: "10",
          y: "11",
          width: "2",
          height: String(height - 22),
          rx: "1",
        }),
        h.svgText
          .class("graph-node-label")
          .attrs({ x: "20", y: "19" })
          .children(
            clip(cell.label, Math.floor((width - (logo === undefined ? 32 : 56)) / 7)),
          ),
        logo !== undefined &&
          h.foreignObject
            .class("graph-node-logo")
            .attrs({
              x: String(width - 28),
              y: "14",
              width: "16",
              height: "16",
              "aria-hidden": "true",
            })
            .children(Logo(h, logo, 16)),
        h.svgText
          .class("graph-node-meta")
          .attrs({ x: "20", y: "33" })
          .children(clip(metaOf(cell), Math.floor((width - 32) / 5.6))),
        glow !== undefined &&
          h.rect
            .key(`glow-${glow}`)
            .class("graph-node-glow")
            .attrs({
              x: "0.5",
              y: "0.5",
              width: String(width - 1),
              height: String(height - 1),
              rx: "8",
            })
            .style({ animationDelay: delayOf(cell.layer) }),
      );
  },
);

const Canvas = GraphViewDef.fragment(
  (
    h,
    snapshot: Snapshot.Snapshot,
    glowing: ReadonlyMap<string, string>,
    width: number | null,
  ) => {
    const selected = h.props.selected;
    const placed = graphLayout(snapshot.cells, snapshot.edges, width ?? 0);
    const byId = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
    const received = Composite.received(snapshot);
    const up =
      selected === null ? new Set<string>() : Snapshot.upstream(snapshot, selected);
    const down =
      selected === null ? new Set<string>() : Snapshot.downstream(snapshot, selected);

    const relationOf = (id: string): Relation =>
      selected === null
        ? undefined
        : id === selected
          ? "selected"
          : up.has(id)
            ? "upstream"
            : down.has(id)
              ? "downstream"
              : undefined;

    const linkRelation = ({ from, to }: Route): Relation =>
      selected === null
        ? undefined
        : (to === selected || up.has(to)) && up.has(from)
          ? "upstream"
          : (from === selected || down.has(from)) && down.has(to)
            ? "downstream"
            : undefined;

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
        "data-measured": width === null ? undefined : "",
        "data-selecting": selected === null ? undefined : "",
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
            const crosses = Composite.crosses(from?.engine ?? null, to?.engine ?? null);
            const moved = (received.get(link.to) ?? []).filter((input) =>
              link.names.includes(input.name),
            );
            const crossing = crosses
              ? [
                  `Transfer between engines, ${from?.label ?? link.from} to ${to?.label ?? link.to}`,
                  ...(moved.length > 0
                    ? moved.map((input) => `${input.name} ${transferText(input)}`)
                    : link.names),
                ].join(", ")
              : null;

            return h.lazy(
              Link,
              link,
              linkRelation(link),
              linkState(link.to),
              crossing,
              moved.length > 0,
            );
          }),
        ),
        h.g.class("graph-nodes").children(
          snapshot.cells.map((cell) => {
            const box = placed.boxes.get(cell.id);
            return box === undefined
              ? null
              : h.lazy(Node, cell, box, relationOf(cell.id), glowOf(glowing, cell));
          }),
        ),
      );
  },
);

export const GraphView = GraphViewDef.make({
  init: () => ({ ...initial, width: null, legend: false }),
  update: {
    ChangedNotebook: ($, { results }) => $.evolve(observe($.model, results)),
    TouchedCells: ($, { cells, key }) => {
      const live = Notebook.ready($.queries.notebook);
      return live === undefined ? $.model : $.evolve(touch($.model, live, cells, key));
    },
    ResizedCanvas: ($, { width }) => $.evolve({ width }),
    ToggledLegend: ($) => $.evolve({ legend: !$.model.legend }),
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
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const crossing =
          snapshot.composite && Composite.plannedTransfers(snapshot).size > 0;

        return h.div
          .class("graph")
          .attr("data-composite", snapshot.composite ? "" : undefined)
          .onMount(
            KeepPlace({
              key: JSON.stringify([h.props.host, h.props.notebook]),
              drawn: model.width !== null && snapshot.cells.length > 0,
              selected: h.props.selected,
            }),
          )
          .children(
            h.button
              .class("graph-legend-toggle")
              .attrs({
                type: "button",
                "aria-expanded": model.legend ? "true" : "false",
              })
              .on("click", GraphViewMessage.ToggledLegend())
              .children("Legend", Icon(h, "chevron-down", 14)),
            h.ul
              .class("graph-legend")
              .attrs({
                "aria-label": "Legend",
                "data-open": model.legend ? "" : undefined,
              })
              .children(
                legend.map(([status, label]) =>
                  h.li.key(status).children(Dot(h, status), label),
                ),
                crossing &&
                  h.li.children(
                    h.span.class("graph-crosses-key").attr("aria-hidden", "true"),
                    "Transfer between engines",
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
          );
      },
    }),
});
