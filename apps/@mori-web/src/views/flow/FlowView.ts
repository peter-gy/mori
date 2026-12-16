/**
 * A compact strip of the notebook in document order, its dependencies drawn as arcs.
 *
 * Each row is a cell, its dot colored by state. An arc joins a cell to every cell
 * that reads it, bending further the more rows it spans, so the shape of the
 * computation reads at a glance even for long notebooks.
 *
 * @module
 */
import { Logo } from "@mori/design";
import { cellLogo } from "../../engines.ts";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import {
  AfterglowFields,
  ChangedNotebook,
  TouchedCells,
  delayOf,
  agentCalls,
  glowOf,
  initial,
  observe,
  resultsOf,
  touch,
} from "../../components/Afterglow.ts";
import { Reveal } from "../../components/Reveal.ts";
import { statusText } from "@mori/render/Result";
import "./flow.css";

const FlowViewMessage = UiSchema.TaggedEnum({
  ClickedRow: { cell: Schema.String },
  ChangedNotebook,
  TouchedCells,
});

const rowHeight = 30;
const gutter = 64;
const spine = gutter - 14;

const FlowViewDef = Html.component({
  name: "FlowView",
  props: View.Props,
  model: Schema.Struct(AfterglowFields),
  message: FlowViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
      onChange: (result) =>
        FlowViewMessage.ChangedNotebook({ results: resultsOf(result) }),
    },
  },
});

const Strip = FlowViewDef.fragment(
  (h, snapshot: Snapshot.Snapshot, glowing: ReadonlyMap<string, string>) => {
    const selected = h.props.selected;
    const index = new Map(snapshot.cells.map((cell) => [cell.id, cell.index]));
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
    const height = snapshot.cells.length * rowHeight;
    const y = (at: number) => at * rowHeight + rowHeight / 2;

    return h.div
      .class("flow-rows")
      .style({ height: `${height}px` })
      .children(
        h.svg
          .class("flow-arcs")
          .attrs({
            width: String(gutter),
            height: String(height),
            "aria-hidden": "true",
          })
          .children(
            snapshot.edges.flatMap((edge) => {
              const from = index.get(edge.from);
              const to = index.get(edge.to);

              if (from === undefined || to === undefined || from === to) {
                return [];
              }
              const span = Math.abs(to - from);
              const bend = Math.min(spine - 6, 6 + Math.sqrt(span) * 7);
              const relation =
                selected === null
                  ? undefined
                  : (edge.to === selected || up.has(edge.to)) && up.has(edge.from)
                    ? "upstream"
                    : (edge.from === selected || down.has(edge.from)) &&
                        down.has(edge.to)
                      ? "downstream"
                      : "dim";

              return [
                h.path
                  .key(`${edge.from}>${edge.to}`)
                  .class("flow-arc")
                  .attrs({
                    d: `M${spine} ${y(from)} C${spine - bend} ${y(from)} ${spine - bend} ${y(to)} ${spine} ${y(to)}`,
                    "data-relation": relation,
                  }),
              ];
            }),
            snapshot.cells.flatMap((cell) => {
              const glow = glowOf(glowing, cell);
              return glow !== undefined
                ? [
                    h.circle
                      .key(`glow-${glow}`)
                      .class("flow-glow")
                      .attrs({ cx: String(spine), cy: String(y(cell.index)), r: "9" })
                      .style({ animationDelay: delayOf(cell.layer) }),
                  ]
                : [];
            }),
            snapshot.cells.map((cell) =>
              h.circle
                .key(cell.id)
                .class("flow-node")
                .attrs({
                  cx: String(spine),
                  cy: String(y(cell.index)),
                  r: cell.id === selected ? "5" : "4",
                  "data-status": cell.status,
                  "data-relation": relationOf(cell.id),
                }),
            ),
          ),
        h.ol.class("flow-list").children(
          snapshot.cells.map((cell) => {
            const logo = cell.engine === null ? undefined : cellLogo(cell.engine);
            const row = h.li
              .key(cell.id)
              .class("flow-row")
              .attrs({
                "data-status": cell.status,
                "data-relation": relationOf(cell.id),
              });

            return (
              cell.id === selected ? row.onMount(Reveal({ id: cell.id })) : row
            ).children(
              h.button
                .class("flow-row-button")
                .attrs({
                  type: "button",
                  "aria-pressed": cell.id === selected ? "true" : "false",
                  title: cell.detail ?? cell.label,
                })
                .on("click", FlowViewMessage.ClickedRow({ cell: cell.id }))
                .children(
                  h.span
                    .class("flow-row-label md-mono")
                    .children(logo && Logo(h, logo, 14), cell.label),
                  h.span.class("flow-row-state").children(statusText(cell)),
                ),
            );
          }),
        ),
      );
  },
);

export const FlowView = FlowViewDef.make({
  init: () => initial,
  update: {
    ChangedNotebook: ($, { results }) => $.evolve(observe($.model, results)),
    TouchedCells: ($, { cells, key }) => {
      const live = Notebook.ready($.queries.notebook);
      return live === undefined ? $.model : $.evolve(touch($.model, live, cells, key));
    },
    ClickedRow: ($, { cell }) =>
      $.emit(View.Events.Selected({ cell: $.props.selected === cell ? null : cell })),
  },
  subscriptions: ({ props }) => [
    agentCalls(props, (touched) => FlowViewMessage.TouchedCells(touched)),
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: () =>
        h.p.class("view-empty").children("The document's stream stopped."),
      onSuccess: ({ value: snapshot }) =>
        snapshot.cells.length === 0
          ? h.p.class("view-empty").children("This document has no cells yet.")
          : h.div.class("flow").children(Strip(h, snapshot, model.glowing)),
    }),
});
