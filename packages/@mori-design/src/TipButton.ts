/**
 * An icon button with a tooltip.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Tooltip } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Schema } from "effect";
import { Icon, isIconName } from "./Icon.ts";

const TipButtonMessage = UiSchema.TaggedEnum({
  RequestedOpenTooltip: {},
  RequestedCloseTooltip: {},
  ClickedButton: {},
});

/** What a {@link TipButton} reports: the user pressed it. */
export const TipButtonEvents = UiSchema.TaggedEnum({ Pressed: {} });

/**
 * An icon button that names itself in a tooltip on hover and keyboard focus.
 *
 * `icon` is an {@link IconName}. The label is also the button's accessible name.
 * `pressed` makes it a toggle that reports its state through `aria-pressed`, and
 * `keys` prints the shortcut that does the same after the label in the tooltip.
 */
export const TipButton = Html.component({
  name: "TipButton",
  props: Schema.Struct({
    label: Schema.String,
    icon: Schema.String,
    disabled: Schema.optional(Schema.Boolean),
    pressed: Schema.optional(Schema.Boolean),
    keys: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: TipButtonMessage,
  events: TipButtonEvents,
  restore: false,
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenTooltip: ($) => $.evolve({ open: true }),
    RequestedCloseTooltip: ($) => $.evolve({ open: false }),
    ClickedButton: ($) => $.evolve({ open: false }).emit(TipButtonEvents.Pressed()),
  },
  view: (h, model) =>
    Tooltip(h, {
      props: {
        open: model.open,
        side: "bottom",
        sideOffset: 6,
        delay: 350,
        // It opens over what lies below the button, which still takes the pointer.
        disableHoverablePopup: true,
      },
      onEmit: {
        RequestedOpen: () => TipButtonMessage.RequestedOpenTooltip(),
        RequestedClose: () => TipButtonMessage.RequestedCloseTooltip(),
      },
      view: (tooltip) =>
        h.span.class("md-tip").children(
          tooltip
            .trigger(h.button)
            .class("md-icon-button")
            .attrs({
              type: "button",
              "aria-label": h.props.label,
              "aria-pressed":
                h.props.pressed === undefined
                  ? undefined
                  : h.props.pressed
                    ? "true"
                    : "false",
            })
            .disabled(h.props.disabled === true)
            .on("click", TipButtonMessage.ClickedButton())
            .children(isIconName(h.props.icon) ? Icon(h, h.props.icon) : null),
          tooltip
            .positioner(h.div.class("md-positioner"))
            .children(
              tooltip
                .popup(h.div.class("md-tooltip"))
                .children(
                  h.props.label,
                  h.props.keys !== undefined &&
                    h.kbd
                      .class("md-kbd")
                      .attr("aria-hidden", "true")
                      .children(h.props.keys),
                ),
            ),
        ),
    }),
});
