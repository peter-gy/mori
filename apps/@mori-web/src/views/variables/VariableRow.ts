/**
 * One bound name: its value in a line, and its details once the row is opened.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dot, Icon, Logo, isLogo } from "@mori/design";
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";

/** Where a variable's value came from: its engine, or the notebook a link read. */
const Origin = Schema.Struct({
  /** A logo mori draws, or null when the source has none. */
  logo: Schema.NullOr(Schema.String),
  label: Schema.String,
  linked: Schema.Boolean,
});
export type Origin = typeof Origin.Type;

/** What a row draws of a variable. */
const RowData = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  preview: Schema.NullOr(Schema.String),
  type: Schema.NullOr(Schema.String),
  revision: Schema.String,
  /** The revision in a few characters. */
  short: Schema.String,
  /** The cell that bound the name, or null when the notebook has it no more. */
  cell: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      status: Snapshot.Status,
      selected: Schema.Boolean,
    }),
  ),
  /** Null when the engine is unknown, and absent on a host with one engine. */
  origin: Schema.optional(Schema.NullOr(Origin)),
});
export type RowData = typeof RowData.Type;

const Message = UiSchema.TaggedEnum({ Toggled: {}, PressedCell: {} });
const Events = UiSchema.TaggedEnum({ Selected: { cell: Schema.String } });

const Def = Html.component({
  name: "VariableRow",
  props: RowData,
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  events: Events,
});

/** The button that selects the cell that bound the name. */
const Cell = Def.fragment((h, cell: RowData["cell"]) =>
  cell === null
    ? "–"
    : h.button
        .class("vars-cell-label")
        .attrs({ type: "button", "aria-pressed": cell.selected ? "true" : "false" })
        .on("click", Message.PressedCell())
        .children(Dot(h, cell.status), cell.label),
);

/** A value this long may not fit its line. */
const line = 28;

export const VariableRow = Def.make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($) => $.evolve({ open: (open) => !open }),
    PressedCell: ($) =>
      $.props.cell === null
        ? $.model
        : $.emit(Events.Selected({ cell: $.props.cell.id })),
  },
  view: (h, { open }) => {
    const { name, preview, type, revision, short, cell, origin } = h.props;
    const value = preview ?? "–";
    return h.div
      .class("vars-row")
      .attrs({
        role: "none",
        "data-open": open ? "" : undefined,
        "data-selected": cell?.selected === true ? "" : undefined,
        "data-status": cell?.status,
      })
      .children(
        h.div
          .class("vars-name")
          .attr("role", "cell")
          .children(
            origin !== undefined &&
              h.span
                .class("vars-origin")
                .attr("title", origin?.label)
                .children(
                  origin !== null &&
                    (origin.logo !== null && isLogo(origin.logo)
                      ? Logo(h, origin.logo, 14, origin.label)
                      : origin.linked &&
                        h.span
                          .attrs({ role: "img", "aria-label": origin.label })
                          .children(Icon(h, "plug", 13))),
                ),
            h.code.children(name),
          ),
        h.div
          .class("vars-value")
          .attr("role", "cell")
          .children(h.code.key(revision).class("vars-flash").children(value)),
        h.div
          .class("vars-type")
          .attr("role", "cell")
          .children(type ?? ""),
        h.div.class("vars-cell").attr("role", "cell").children(Cell(h, cell)),
        h.div
          .class("vars-toggle")
          .attr("role", "cell")
          .children(
            h.button
              .attrs({
                type: "button",
                "aria-label": `Details of ${name}`,
                "aria-expanded": open ? "true" : "false",
              })
              .on("click", Message.Toggled())
              .children(Icon(h, "chevron-down", 14)),
          ),
        open &&
          h.div
            .class("vars-detail")
            .attr("role", "cell")
            .children(
              value.length > line && h.pre.class("vars-full md-mono").children(value),
              h.dl
                .class("vars-facts")
                .children(
                  h.div.children(
                    h.dt.children("Type"),
                    h.dd.class("md-data").children(type ?? "–"),
                  ),
                  h.div.children(
                    h.dt.children("Bound by"),
                    h.dd.children(Cell(h, cell)),
                  ),
                  h.div.children(
                    h.dt.children("Revision"),
                    h.dd.class("md-data").attr("title", revision).children(short),
                  ),
                ),
            ),
      );
  },
});
