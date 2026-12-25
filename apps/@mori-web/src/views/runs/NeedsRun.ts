/**
 * The cells that need a run for one reason, each with why and a button that runs it.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dot, Icon, Tag } from "@mori/design";
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";
import { Rows } from "../../components/Rows.ts";

/** What a row draws of a cell. */
const RowData = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  status: Snapshot.Status,
  state: Schema.String,
  /** Why the cell needs a run, or null when its group says all there is to say. */
  cause: Schema.NullOr(Schema.String),
  /** The cells the change passed through. */
  via: Schema.Array(Schema.String),
  selected: Schema.Boolean,
  runnable: Schema.Boolean,
});
export type RowData = typeof RowData.Type;

const RowMessage = UiSchema.TaggedEnum({ Pressed: {}, PressedRun: {} });

const StaleEvents = UiSchema.TaggedEnum({
  Selected: { cell: Schema.String },
  AskedRun: { cell: Schema.String },
});

const StaleRow = Html.component({
  name: "StaleRow",
  props: RowData,
  model: Schema.Null,
  message: RowMessage,
  events: StaleEvents,
}).make({
  init: () => null,
  update: {
    Pressed: ($) => $.emit(StaleEvents.Selected({ cell: $.props.id })),
    PressedRun: ($) => $.emit(StaleEvents.AskedRun({ cell: $.props.id })),
  },
  view: (h) => {
    const { label, status, state, cause, via, selected, runnable } = h.props;
    return h.div
      .class("stale-row")
      .attr("data-selected", selected ? "" : undefined)
      .children(
        h.button
          .class("stale-row-main")
          .attrs({ type: "button", "aria-pressed": selected ? "true" : "false" })
          .on("click", RowMessage.Pressed())
          .children(
            Dot(h, status),
            h.span.class("stale-row-text").children(
              h.span.class("stale-row-label md-mono").children(label),
              cause !== null &&
                h.span.class("stale-row-detail").children(
                  h.span.class("stale-cause").children(cause),
                  via.length > 0 &&
                    h.span.class("stale-via").children(
                      " via ",
                      via.map((name, index) =>
                        h.code
                          .key(String(index))
                          .children(index === 0 ? name : ` → ${name}`),
                      ),
                    ),
                ),
            ),
            Tag(h, status).children(state),
          ),
        runnable &&
          Button(h, { variant: "quiet", size: "sm" })
            .class("stale-run")
            .attr("aria-label", `Run ${label}`)
            .on("click", RowMessage.PressedRun())
            .children(Icon(h, "play", 12), "Run"),
      );
  },
});

const GroupEvents = UiSchema.TaggedEnum({
  Selected: { cell: Schema.String },
  AskedRun: { cell: Schema.String },
  /** Asks for the rows the group leaves out. */
  AskedAll: {},
});

const GroupMessage = UiSchema.TaggedEnum({
  PressedMore: {},
  Selected: { cell: Schema.String },
  AskedRun: { cell: Schema.String },
});

export const StaleGroup = Html.component({
  name: "StaleGroup",
  props: Schema.Struct({
    reason: Schema.String,
    title: Schema.String,
    /** How many cells the group has, of which `rows` are the first. */
    count: Schema.Number,
    rows: Schema.Array(RowData),
  }),
  model: Schema.Null,
  message: GroupMessage,
  events: GroupEvents,
}).make({
  init: () => null,
  update: {
    PressedMore: ($) => $.emit(GroupEvents.AskedAll()),
    Selected: ($, { cell }) => $.emit(GroupEvents.Selected({ cell })),
    AskedRun: ($, { cell }) => $.emit(GroupEvents.AskedRun({ cell })),
  },
  view: (h) => {
    const { reason, title, count, rows } = h.props;
    return h.section
      .class("stale-group")
      .attr("data-reason", reason)
      .children(
        h.h4
          .class("stale-group-title md-label")
          .children(title, h.span.class("stale-group-count").children(String(count))),
        Rows(h, {
          key: "rows",
          keys: rows.map(({ id }) => id),
          size: 44,
          class: "stale-list",
          row: (index) => {
            const row = rows[index];
            return (
              row !== undefined &&
              StaleRow(h, {
                key: row.id,
                props: row,
                onEmit: {
                  Selected: ({ cell }) => GroupMessage.Selected({ cell }),
                  AskedRun: ({ cell }) => GroupMessage.AskedRun({ cell }),
                },
              })
            );
          },
        }),
        rows.length < count &&
          h.button
            .class("runs-more")
            .attr("type", "button")
            .on("click", GroupMessage.PressedMore())
            .children(`Show all ${count} cells`),
      );
  },
});
