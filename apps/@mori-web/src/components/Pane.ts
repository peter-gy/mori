/**
 * One pane of a workspace: a view picker over the registered views and the view it
 * shows of the workspace's notebook.
 *
 * @module
 */
import { Router, UiSchema } from "effect/ui";
import { Select } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Popup from "@mori/design/Popup";
import { Icon, TipButton, isIconName } from "@mori/design";
import type * as View from "@mori/view/View";
import { Schema } from "effect";
import { KeepPlace } from "./Place.ts";

const PaneMessage = UiSchema.TaggedEnum({
  RequestedOpenViewSelect: {},
  RequestedCloseViewSelect: {},
  PickedViewSelectChoice: { view: Schema.String },
  SelectedCell: { cell: Schema.NullOr(Schema.String) },
  OpenedCell: { cell: Schema.String, view: Schema.String },
  WentTo: { place: Schema.NullOr(Schema.String) },
  PressedSplit: {},
  PressedClose: {},
});

/** What a pane asks of its workspace. */
export const PaneEvents = UiSchema.TaggedEnum({
  RequestedView: { view: Schema.String },
  RequestedSplit: {},
  RequestedClose: {},
  Selected: { cell: Schema.NullOr(Schema.String) },
  Opened: { cell: Schema.String, view: Schema.String },
  Placed: { place: Schema.NullOr(Schema.String) },
});

const PaneProps = Schema.Struct({
  /** The view this pane shows. An id no view has shows a notice. */
  view: Schema.String,
  host: Schema.String,
  notebook: Schema.String,
  selected: Schema.NullOr(Schema.String),
  /** Where in its view the person is. */
  place: Schema.optional(Schema.String),
  choices: Schema.Array(Schema.String),
  capabilities: Schema.Literals(["loading", "ready", "failed"]),
  canSplit: Schema.Boolean,
  canClose: Schema.Boolean,
  /** Whether the workspace names and switches the view elsewhere, as a phone does. */
  bare: Schema.optional(Schema.Boolean),
});

// Keep the route unsettled until the lazy view has replaced its fallback.
const Loading = Html.component({
  name: "LoadingPane",
  props: Schema.Struct({}),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  subscriptions: () => [Router.unsettled],
  view: (h) => h.text(""),
});

/** Builds the pane component around the views it can show. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) =>
  Html.component({
    name: "Pane",
    props: PaneProps,
    model: Schema.Struct({ picking: Schema.Boolean }),
    message: PaneMessage,
    events: PaneEvents,
    restore: (model) => ({ ...model, picking: false }),
  }).make({
    init: () => ({ picking: false }),
    update: {
      RequestedOpenViewSelect: ($) => $.evolve({ picking: true }),
      RequestedCloseViewSelect: ($) => $.evolve({ picking: false }),
      PickedViewSelectChoice: ($, { view }) =>
        $.evolve({ picking: false }).emit(PaneEvents.RequestedView({ view })),
      SelectedCell: ($, { cell }) => $.emit(PaneEvents.Selected({ cell })),
      OpenedCell: ($, { cell, view }) => $.emit(PaneEvents.Opened({ cell, view })),
      WentTo: ($, { place }) => $.emit(PaneEvents.Placed({ place })),
      PressedSplit: ($) => $.emit(PaneEvents.RequestedSplit()),
      PressedClose: ($) => $.emit(PaneEvents.RequestedClose()),
    },
    view: (h, model) => {
      const keep = Popup.keeper(h);
      const current = views.find((view) => view.id === h.props.view);
      const choices = views.filter((view) => h.props.choices.includes(view.id));
      const items = choices.map((view) => ({ value: view.id, label: view.title }));
      const available = h.props.choices.includes(h.props.view);
      const title = current?.title ?? h.props.view;
      const unavailable =
        current === undefined
          ? `No view is registered as "${h.props.view}".`
          : h.props.capabilities === "loading"
            ? `Checking whether ${title} is available…`
            : h.props.capabilities === "failed"
              ? `Could not check whether ${title} is available.`
              : `${title} is unavailable for this document. Choose another view.`;

      return h.section
        .class("pane")
        .attrs({
          "data-view": h.props.view,
          "data-width": current?.width,
          "aria-label": `${current?.title ?? "Unknown"} view`,
        })
        .children(
          h.props.bare !== true &&
            h.header.class("pane-head").children(
              Select(h, {
                props: {
                  open: model.picking,
                  value: available ? h.props.view : null,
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
                          .attrs({ type: "button", "aria-label": `View: ${title}` }),
                      )
                      .children(
                        current !== undefined && isIconName(current.icon)
                          ? Icon(h, current.icon)
                          : null,
                        available
                          ? select.value(h.span.class("pane-picker-value"))
                          : h.span.class("pane-picker-value").children(title),
                        select
                          .icon(h.span.class("pane-picker-chevron"))
                          .children(Icon(h, "chevron-down", 14)),
                      ),
                    select.positioner(h.div.class("md-positioner")).children(
                      select.popup(h.div.class("md-popup view-menu")).children(
                        ...keep("views", select, () =>
                          choices.map((view) =>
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
                  ),
              }),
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
          h.div
            .key(h.props.view)
            .class("pane-body")
            .onMount(
              KeepPlace({
                of: JSON.stringify([h.props.host, h.props.notebook, h.props.view]),
              }),
            )
            .children(
              current === undefined || !available
                ? h.p
                    .class("pane-missing md-caption")
                    .attr("role", "status")
                    .children(unavailable)
                : current.component(h, {
                    key: current.id,
                    props: {
                      host: h.props.host,
                      notebook: h.props.notebook,
                      selected: h.props.selected,
                      place: h.props.place,
                    },
                    onEmit: {
                      Selected: ({ cell }) => PaneMessage.SelectedCell({ cell }),
                      Opened: ({ cell, view }) =>
                        PaneMessage.OpenedCell({ cell, view }),
                      Placed: ({ place }) => PaneMessage.WentTo({ place }),
                    },
                    fallback: (result) =>
                      result._tag === "Initial"
                        ? Loading(h, {})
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
