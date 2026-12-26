/**
 * The bar that switches views in a compact window.
 *
 * It stands at the bottom edge of an upright phone and at the side of one that lies
 * down. A tab changes what this window shows and leaves the document's panes alone.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Menu } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Popup from "@mori/design/Popup";
import { Icon, isIconName } from "@mori/design";
import { SrOnly } from "@mori/design/Kit";
import * as View from "@mori/view/View";
import { Schema } from "effect";

/** How many places the bar has. A finger needs 64 pixels or more on a narrow phone. */
const places = 5;

/**
 * The views with a tab, and the ones More lists.
 *
 * The views of the document's panes come first, in their order, and the others follow in
 * theirs. The tabs don't depend on the view shown, so each keeps its place.
 */
export const arrange = <V extends Pick<View.Info, "id">>(
  views: ReadonlyArray<V>,
  open: ReadonlyArray<string>,
) => {
  const first = [...new Set(open)].flatMap((id) =>
    views.filter((view) => view.id === id),
  );
  const ordered = [...first, ...views.filter((view) => !first.includes(view))];
  const tabs = ordered.length <= places ? places : places - 1;
  return { tabs: ordered.slice(0, tabs), more: ordered.slice(tabs) };
};

const ViewBarMessage = UiSchema.TaggedEnum({
  ClickedTab: { view: Schema.String },
  RequestedOpenMore: {},
  RequestedCloseMore: {},
  PickedView: { view: Schema.String },
});

/** What the bar asks of its workspace. */
const ViewBarEvents = UiSchema.TaggedEnum({
  Picked: { view: Schema.String },
});

export const ViewBar = Html.component({
  name: "ViewBar",
  props: Schema.Struct({
    /** The views the document offers. */
    views: Schema.Array(View.Info),
    /** The views in the document's panes. */
    open: Schema.Array(Schema.String),
    /** The view that fills the window. */
    current: Schema.String,
    /** The view in the sheet over it, or null. */
    sheet: Schema.NullOr(Schema.String),
    /** The view where something waits for the person's answer, or null. */
    asking: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ listing: Schema.Boolean }),
  message: ViewBarMessage,
  events: ViewBarEvents,
  restore: false,
}).make({
  init: () => ({ listing: false }),
  update: {
    ClickedTab: ($, { view }) => $.emit(ViewBarEvents.Picked({ view })),
    RequestedOpenMore: ($) => $.evolve({ listing: true }),
    RequestedCloseMore: ($) => $.evolve({ listing: false }),
    PickedView: ($, { view }) =>
      $.evolve({ listing: false }).emit(ViewBarEvents.Picked({ view })),
  },
  view: (h, model) => {
    const { asking, current, open, sheet, views } = h.props;
    const keep = Popup.keeper(h);
    const { tabs, more } = arrange(views, open);
    // A view without a tab of its own lends More its name while it shows.
    const hidden = more.find((view) => view.id === current);
    const asksHere = more.some((view) => view.id === asking);
    const face = (icon: string, title: string, asks: boolean) => [
      h.span
        .class("view-tab-icon")
        .attr("data-asks", asks ? "" : undefined)
        .children(isIconName(icon) ? Icon(h, icon, 21) : null),
      h.span.class("view-tab-title").children(title),
      asks && SrOnly(h).children("waits for your answer"),
    ];

    return h.nav
      .class("view-bar")
      .attr("aria-label", "Views")
      .children(
        tabs.map((view) =>
          h.button
            .key(view.id)
            .class("view-tab")
            .attrs({
              type: "button",
              "aria-current": view.id === current ? "page" : undefined,
              "aria-expanded":
                view.width === "compact" && view.id !== current
                  ? view.id === sheet
                    ? "true"
                    : "false"
                  : undefined,
            })
            .on("click", ViewBarMessage.ClickedTab({ view: view.id }))
            .children(...face(view.icon, view.title, view.id === asking)),
        ),
        more.length > 0 &&
          Menu(h, {
            key: "more",
            props: {
              open: model.listing,
              items: more.map((view) => ({ value: view.id, label: view.title })),
              side: "top",
              align: "end",
            },
            onEmit: {
              RequestedOpen: () => ViewBarMessage.RequestedOpenMore(),
              RequestedClose: () => ViewBarMessage.RequestedCloseMore(),
              Picked: ({ value }) => ViewBarMessage.PickedView({ view: value }),
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined,
            },
            view: (menu) =>
              h.div.class("view-more").children(
                menu
                  .trigger({
                    element: h.button.class("view-tab").attrs({
                      type: "button",
                      "aria-label":
                        hidden === undefined
                          ? "More views"
                          : `${hidden.title}, more views`,
                      "aria-current": hidden === undefined ? undefined : "page",
                    }),
                  })
                  .children(
                    ...(hidden === undefined
                      ? face("more", "More", asksHere)
                      : face(hidden.icon, hidden.title, asksHere)),
                  ),
                menu.positioner(h.div.class("md-positioner")).children(
                  menu.popup(h.div.class("md-popup view-menu")).children(
                    ...keep("more", menu, () =>
                      more.map((view) =>
                        menu
                          .item({ element: h.div.class("md-option"), value: view.id })
                          .attr("data-selected", view.id === current ? "" : undefined)
                          .children(
                            isIconName(view.icon) ? Icon(h, view.icon, 18) : null,
                            h.span
                              .class("md-option-text")
                              .children(
                                h.span.children(view.title),
                                h.span
                                  .class("md-option-hint")
                                  .children(view.description),
                              ),
                          ),
                      ),
                    ),
                  ),
                ),
              ),
          }),
      );
  },
});
