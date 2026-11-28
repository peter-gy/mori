/**
 * The web app's root: it starts a session with the gateway and shows the page the
 * route names.
 *
 * {@link make} takes the registered views, so `main.ts` decides which custom clients
 * the panes offer, as a moku launcher loads its plugins.
 *
 * @module
 */
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { ToastProvider } from "@effect/ui-kit";
import { Html, HtmlHead } from "@effect/ui/html";
import { Button, Icon, Wordmark } from "@mori/design";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import type * as View from "@mori/view/View";
import { Effect, Layer, Schema } from "effect";
import { AppRoute } from "./routes.ts";
import type { ViewInfo } from "./components/ViewInfo.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  SucceededAuthenticate: {},
  FailedAuthenticate: { reason: Schema.String, session: Schema.Boolean },
  ClickedRetry: {},
});
export type AppMessage = typeof AppMessage.Type;

/** Trades the launch key for a session, or checks the session the browser has. */
export class Authenticate extends Command.Service<Authenticate>()("web/Authenticate", {
  args: { key: Schema.NullOr(Schema.String) },
  success: AppMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ key }) =>
        Gateway.authenticate(key).pipe(
          Effect.provideService(Gateway.Service, gateway),
          Effect.match({
            onSuccess: () => AppMessage.SucceededAuthenticate(),
            onFailure: (error) =>
              AppMessage.FailedAuthenticate({
                reason: error.message,
                session: error._tag === "SessionRequired",
              }),
          }),
        );
    }),
  );
}

const LauncherPage = Component.lazy("LauncherPage", () =>
  import("./pages/LauncherPage.ts").then((module) => module.LauncherPage),
);

const Session = Schema.Literals(["checking", "ready", "required", "unreachable"]);

const root = <R, Services>(
  views: ReadonlyArray<View.View<R>>,
  Workspace: Component.Lazy<
    { readonly route: Extract<AppRoute, { _tag: "Workspace" }> },
    never,
    Services
  >,
) => {
  const infos: ReadonlyArray<ViewInfo> = views.map(
    ({ id, title, description, icon }) => ({
      id,
      title,
      description,
      icon,
    }),
  );

  return Html.component({
    name: "App",
    props: Schema.Struct({
      route: AppRoute,
      /** The key from the launch link's fragment, traded for a session once. */
      initialLaunchKey: Schema.NullOr(Schema.String),
    }),
    model: Schema.Struct({ route: AppRoute, session: Session, reason: Schema.String }),
    message: AppMessage,
  }).make({
    init: ($) =>
      $.set({ route: $.props.route, session: "checking", reason: "" }).run(
        Authenticate.make({ key: $.props.initialLaunchKey }),
      ),
    update: {
      ChangedRoute: ($, { route }) => $.evolve({ route }),
      SucceededAuthenticate: ($) => $.evolve({ session: "ready", reason: "" }),
      FailedAuthenticate: ($, { reason, session }) =>
        $.evolve({ session: session ? "required" : "unreachable", reason }),
      ClickedRetry: ($) =>
        $.evolve({ session: "checking" }).run(Authenticate.make({ key: null })),
    },
    subscriptions: ({ model }) => [
      Router.subscription(AppRoute, model.route, (route) =>
        AppMessage.ChangedRoute({ route }),
      ),
    ],
    head: () => [Head.titleTemplate((title) => `${title} · mori`), HtmlHead.lang("en")],
    view: (h, model) => {
      if (model.session !== "ready") {
        return h.main
          .class("gate")
          .children(
            h.div
              .class("gate-card md-card")
              .children(
                Wordmark(h),
                model.session === "checking"
                  ? h.p.class("md-caption").children("Connecting to the gateway…")
                  : h.div
                      .class("gate-body")
                      .children(
                        h.h1
                          .class("md-heading")
                          .children(
                            model.session === "required"
                              ? "Open mori from its launch link"
                              : "The gateway is not answering",
                          ),
                        h.p
                          .class("md-body")
                          .children(
                            model.session === "required"
                              ? "mori web prints a link that carries its launch key. Open that link in this browser to start a session."
                              : model.reason,
                          ),
                        model.session === "required" &&
                          h.pre
                            .class("gate-command")
                            .children("bun apps/@mori-cli/src/main.ts web"),
                        Button(h, { variant: "secondary" })
                          .on("click", AppMessage.ClickedRetry())
                          .children(Icon(h, "restart"), "Check again"),
                      ),
              ),
          );
      }

      return ToastProvider(h, {
        key: "toasts",
        props: { timeout: 6000, limit: 3 },
        view: (toastProvider) =>
          h.div.class("app").children(
            AppRoute.match(model.route, {
              Launcher: (route) =>
                LauncherPage(h, {
                  key: AppRoute.printPath(route),
                  props: { views: infos },
                }),
              Workspace: (route) =>
                Workspace(h, {
                  key: AppRoute.printPath(route),
                  props: { route },
                  fallback: (result) =>
                    result._tag === "Initial"
                      ? h.text("")
                      : h.p
                          .class("page-failure")
                          .children("This workspace stopped. Reload to try again."),
                }),
              NotFound: () =>
                h.main.class("gate").children(
                  h.div.class("gate-card md-card").children(
                    h.h1.class("md-heading").children("Nothing lives here"),
                    h.a
                      .class("md-button")
                      .attrs({
                        href: AppRoute.print(AppRoute.Launcher()),
                        "data-variant": "secondary",
                      })
                      .children("All hosts"),
                  ),
                ),
            }),
            toastProvider.viewport(h.div.class("md-toasts")).children(
              toastProvider.toasts.map((toast) =>
                toastProvider
                  .root({ element: h.div.class("md-toast"), toast })
                  .children(
                    h.span
                      .class("toast-mark")
                      .attr("data-type", toast.type)
                      .children(Icon(h, toast.type === "error" ? "alert" : "check")),
                    toastProvider.content({ element: h.div, toast }).children(
                      toastProvider
                        .title({ element: h.p.class("md-toast-title"), toast })
                        .children(toast.title ?? ""),
                      toast.description !== undefined &&
                        toastProvider
                          .description({
                            element: h.p.class("md-toast-description"),
                            toast,
                          })
                          .children(toast.description),
                    ),
                    toastProvider
                      .close({
                        element: h.button
                          .class("md-icon-button")
                          .attr("aria-label", "Dismiss"),
                        toast,
                      })
                      .children(Icon(h, "close", 14)),
                  ),
              ),
            ),
          ),
      });
    },
  });
};

/** Builds the app with page services supplied by its caller. */
export const makeNoDeps = <R>(views: ReadonlyArray<View.View<R>>) =>
  root(
    views,
    Component.lazy("WorkspacePage", () =>
      import("./pages/h/n/WorkspacePage.ts").then((page) => page.make(views)),
    ),
  );

/** The root component around the views the panes can show, reaching hosts through the gateway. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) =>
  root(
    views,
    Component.lazy("WorkspacePage", () =>
      import("./pages/h/n/WorkspacePage.ts").then((page) => page.makeLive(views)),
    ),
  ).pipe(
    Component.provide(
      Layer.mergeAll(
        Authenticate.layer,
        Gateway.Hosts.layer,
        Gateway.Identity.layer,
        Gateway.AddHost.layer,
        Host.Notebooks.layer,
      ),
    ),
  );
