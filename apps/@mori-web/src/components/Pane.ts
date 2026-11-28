/**
 * One pane of a workspace: a view picker over the registered views and the view it
 * shows of the workspace's notebook.
 *
 * @module
 */
import { UiSchema } from "@effect/ui";
import { Select } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import { Icon, TipButton, isIconName } from "@mori/design";
import type * as View from "@mori/view/View";
import { Schema } from "effect";

const PaneMessage = UiSchema.TaggedEnum({
  RequestedOpenViewSelect: {},
  RequestedCloseViewSelect: {},
  PickedViewSelectChoice: { view: Schema.String },
  SelectedCell: { cell: Schema.NullOr(Schema.String) },
  PressedSplit: {},
  PressedClose: {},
});

/** What a pane asks of its workspace. */
export const PaneEvents = UiSchema.TaggedEnum({
  RequestedView: { view: Schema.String },
  RequestedSplit: {},
  RequestedClose: {},
  Selected: { cell: Schema.NullOr(Schema.String) },
});

const PaneProps = Schema.Struct({
  /** The view this pane shows. An id no view has shows a notice. */
  view: Schema.String,
  host: Schema.String,
  notebook: Schema.String,
  selected: Schema.NullOr(Schema.String),
  canSplit: Schema.Boolean,
  canClose: Schema.Boolean,
});

/** Builds the pane component around the views it can show. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) =>
  Html.component({
    name: "Pane",
    props: PaneProps,
    model: Schema.Struct({ picking: Schema.Boolean }),
    message: PaneMessage,
    events: PaneEvents,
  }).make({
    init: () => ({ picking: false }),
    update: {
      RequestedOpenViewSelect: ($) => $.evolve({ picking: true }),
      RequestedCloseViewSelect: ($) => $.evolve({ picking: false }),
      PickedViewSelectChoice: ($, { view }) =>
        $.evolve({ picking: false }).emit(PaneEvents.RequestedView({ view })),
      SelectedCell: ($, { cell }) => $.emit(PaneEvents.Selected({ cell })),
      PressedSplit: ($) => $.emit(PaneEvents.RequestedSplit()),
      PressedClose: ($) => $.emit(PaneEvents.RequestedClose()),
    },
    view: (h, model) => {
      const current = views.find((view) => view.id === h.props.view);
      const items = views.map((view) => ({ value: view.id, label: view.title }));

      return h.section
        .class("pane")
        .attrs({
          "data-view": h.props.view,
          "aria-label": `${current?.title ?? "Unknown"} view`,
        })
        .children(
          h.header.class("pane-head").children(
            Select(h, {
              props: {
                open: model.picking,
                value: h.props.view,
                items,
                alignItemWithTrigger: false,
                side: "bottom",
                align: "start",
                sideOffset: 6,
              },
              onEmit: {
                RequestedOpen: () => PaneMessage.RequestedOpenViewSelect(),
                RequestedClose: () => PaneMessage.RequestedCloseViewSelect(),
                Picked: ({ value }) =>
                  typeof value === "string"
                    ? PaneMessage.PickedViewSelectChoice({ view: value })
                    : undefined,
                Settled: () => undefined,
              },
              view: (select) =>
                h.div.class("pane-picker").children(
                  select
                    .trigger(
                      h.button
                        .class("pane-picker-trigger")
                        .attr("aria-label", `View: ${current?.title ?? h.props.view}`),
                    )
                    .children(
                      current !== undefined && isIconName(current.icon)
                        ? Icon(h, current.icon)
                        : null,
                      select.value(h.span.class("pane-picker-value")),
                      select
                        .icon(h.span.class("pane-picker-chevron"))
                        .children(Icon(h, "chevron-down", 14)),
                    ),
                  select.positioner(h.div.class("md-positioner")).children(
                    select.popup(h.div.class("md-popup pane-picker-popup")).children(
                      model.picking &&
                        views.map((view) =>
                          select
                            .item({
                              element: h.div.class("md-option"),
                              value: view.id,
                            })
                            .children(
                              isIconName(view.icon) ? Icon(h, view.icon) : null,
                              h.span
                                .class("md-option-text")
                                .children(
                                  select.itemText(h.div).children(view.title),
                                  h.span
                                    .class("md-option-hint")
                                    .children(view.description),
                                ),
                              h.span.class("md-option-check").children(
                                select
                                  .itemIndicator({
                                    element: h.span,
                                    value: view.id,
                                  })
                                  ?.children(Icon(h, "check", 14)),
                              ),
                            ),
                        ),
                    ),
                  ),
                ),
            }),
            current !== undefined &&
              h.p.class("pane-description").children(current.description),
            h.div.class("pane-actions").children(
              h.props.canSplit &&
                TipButton(h, {
                  key: "split",
                  props: { label: "Add a pane", icon: "split" },
                  onEmit: { Pressed: () => PaneMessage.PressedSplit() },
                }),
              h.props.canClose &&
                TipButton(h, {
                  key: "close",
                  props: { label: "Close this pane", icon: "close" },
                  onEmit: { Pressed: () => PaneMessage.PressedClose() },
                }),
            ),
          ),
          h.div.class("pane-body").children(
            current === undefined
              ? h.p
                  .class("pane-missing md-caption")
                  .children(`No view is registered as "${h.props.view}".`)
              : current.component(h, {
                  key: current.id,
                  props: {
                    host: h.props.host,
                    notebook: h.props.notebook,
                    selected: h.props.selected,
                  },
                  onEmit: {
                    Selected: ({ cell }) => PaneMessage.SelectedCell({ cell }),
                  },
                  fallback: (result) =>
                    result._tag === "Initial"
                      ? h.text("")
                      : h.p
                          .class("pane-missing md-caption")
                          .children(
                            `The ${current.title} view stopped. Pick it again to restart it.`,
                          ),
                }),
          ),
        );
    },
  });
