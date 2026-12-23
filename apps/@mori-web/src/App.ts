/**
 * The web app's root: it starts a session with the gateway and shows the page the
 * route names.
 *
 * {@link make} takes the registered views, so `main.ts` decides which custom clients
 * the panes offer, as a moku launcher loads its plugins.
 *
 * @module
 */
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html, HtmlHead } from "effect/ui/html";
import { Button, Icon, Wordmark } from "@mori/design";
import { LinkButton } from "@mori/design/Kit";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as Notebook from "@mori/view/Notebook";
import type * as View from "@mori/view/View";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Agent from "./agent/Agent.ts";
import { AppRoute, WorkspaceRoute } from "./routes.ts";
import { Drafts } from "./views/notebook/Drafts.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  SucceededAuthenticate: { canRegisterHosts: Schema.Boolean },
  FailedAuthenticate: { reason: Schema.String, session: Schema.Boolean },
  RequestedAuthentication: {},
});
export type AppMessage = typeof AppMessage.Type;

/** Takes the launch key out of the address bar before exchanging it. */
export function takeLaunchKey() {
  if (typeof window === "undefined") {
    return null;
  }

  const key = new URLSearchParams(window.location.hash.slice(1)).get("key");

  if (key !== null) {
    const address = new URL(window.location.href);
    address.hash = "";
    window.history.replaceState(window.history.state, "", address);
  }

  return key;
}

const launchLinks = Subscription.make(
  "launch-link",
  Stream.suspend(() =>
    typeof window === "undefined"
      ? Stream.empty
      : Stream.fromEventListener(window, "hashchange").pipe(
          Stream.filter(() =>
            new URLSearchParams(window.location.hash.slice(1)).has("key"),
          ),
          Stream.map(() => AppMessage.RequestedAuthentication()),
        ),
  ),
);

/** Trades the launch key for a session, or checks the session the browser has. */
export class Authenticate extends Command.Service<Authenticate>()("web/Authenticate", {
  args: { key: Schema.NullOr(Schema.String) },
  success: AppMessage,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      let pending: string | null = null;

      return ({ key }) =>
        Effect.suspend(() => {
          pending = takeLaunchKey() ?? key ?? pending;

          return Gateway.authenticate(pending).pipe(
            Effect.provideService(Gateway.Service, gateway),
            Effect.match({
              onSuccess: (access) => {
                pending = null;
                return AppMessage.SucceededAuthenticate(access);
              },
              onFailure: (error) => {
                const session = error._tag === "@mori/view/SessionRequired";
                if (session) {
                  pending = null;
                }

                return AppMessage.FailedAuthenticate({
                  reason: error.message,
                  session,
                });
              },
            }),
          );
        });
    }),
  );
}

const LauncherPage = Component.lazy("LauncherPage", () =>
  import("./pages/LauncherPage.ts").then((module) => module.LauncherPage),
);

const Session = Schema.Literals(["checking", "ready", "required", "unreachable"]);

const WorkspaceLinkMessage = UiSchema.TaggedEnum({
  SucceededResolve: { link: Gateway.NotebookLink },
  FailedResolve: { reason: Schema.String },
  ClickedRetry: {},
});
const resolve = (route: WorkspaceRoute) =>
  Gateway.ResolveNotebook.make({ address: route.params }).pipe(
    Command.match({
      onSuccess: (link) => WorkspaceLinkMessage.SucceededResolve({ link }),
      onFailure: (error) =>
        WorkspaceLinkMessage.FailedResolve({ reason: error.message }),
    }),
  );

const root = <R, Services>(
  views: ReadonlyArray<View.View<R>>,
  Workspace: Component.Lazy<
    { readonly route: WorkspaceRoute; readonly target: Notebook.Target },
    never,
    Services
  >,
) => {
  const infos = views.map(({ component: _component, ...info }) => info);
  const WorkspaceLink = Html.component({
    name: "WorkspaceLink",
    props: Schema.Struct({ route: WorkspaceRoute }),
    model: Schema.Struct({
      target: Schema.NullOr(Notebook.Target),
      reason: Schema.NullOr(Schema.String),
    }),
    message: WorkspaceLinkMessage,
  }).make({
    init: ($) => $.set({ target: null, reason: null }).run(resolve($.props.route)),
    update: {
      SucceededResolve: ($, { link }) => {
        const route = $.props.route;

        if (route._tag === "Workspace" && link.source !== null) {
          return $.run(
            Router.replace(
              AppRoute,
              AppRoute.SavedWorkspace({
                params: { source: link.source },
                search: route.search,
              }),
            ).pipe(Command.asNoop),
          );
        }

        return $.evolve({ target: { host: link.host, notebook: link.notebook } });
      },
      FailedResolve: ($, { reason }) => $.evolve({ reason }),
      ClickedRetry: ($) => $.evolve({ reason: null }).run(resolve($.props.route)),
    },
    view: (h, model) =>
      model.target === null
        ? h.main
            .class("gate")
            .children(
              h.div
                .class("gate-card md-card")
                .children(
                  Wordmark(h),
                  model.reason === null
                    ? h.p.class("md-caption").children("Opening document…")
                    : h.div
                        .class("gate-body")
                        .children(
                          h.h1.class("md-heading").children("Document unavailable"),
                          h.p.class("md-body").children(model.reason),
                          Button(h, { variant: "secondary" })
                            .on("click", WorkspaceLinkMessage.ClickedRetry())
                            .children(Icon(h, "restart"), "Try again"),
                          LinkButton(h, { variant: "secondary" })
                            .attr("href", AppRoute.print(AppRoute.Launcher()))
                            .children("All hosts"),
                        ),
                ),
            )
        : Workspace(h, {
            props: { route: h.props.route, target: model.target },
            fallback: (result) =>
              result._tag === "Initial"
                ? h.text("")
                : h.p
                    .class("page-failure")
                    .children("This workspace stopped. Reload to try again."),
          }),
  });

  const App = Html.component({
    name: "App",
    props: Schema.Struct({
      route: AppRoute,
      /** The key from the launch link's fragment, traded for a session once. */
      initialLaunchKey: Schema.NullOr(Schema.String),
    }),
    model: Schema.Struct({
      route: AppRoute,
      session: Session,
      reason: Schema.String,
      canRegisterHosts: Schema.Boolean,
    }),
    message: AppMessage,
  }).make({
    init: ($) =>
      $.set({
        route: $.props.route,
        session: "checking",
        reason: "",
        canRegisterHosts: false,
      }).run(Authenticate.make({ key: $.props.initialLaunchKey })),
    update: {
      ChangedRoute: ($, { route }) => $.evolve({ route }),
      SucceededAuthenticate: ($, { canRegisterHosts }) =>
        $.evolve({ session: "ready", reason: "", canRegisterHosts }),
      FailedAuthenticate: ($, { reason, session }) =>
        $.evolve({ session: session ? "required" : "unreachable", reason }),
      RequestedAuthentication: ($) =>
        $.evolve({ session: "checking" }).run(Authenticate.make({ key: null })),
    },
    subscriptions: ({ model }) => [
      launchLinks,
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
                              ? "Open the link printed by mori web --print-launch-link to start a session in this browser."
                              : model.reason,
                          ),
                        model.session === "required" &&
                          h.pre
                            .class("gate-command")
                            .children(
                              "bun apps/@mori-cli/src/main.ts web --print-launch-link",
                            ),
                        Button(h, { variant: "secondary" })
                          .on("click", AppMessage.RequestedAuthentication())
                          .children(Icon(h, "restart"), "Check again"),
                      ),
              ),
          );
      }

      const showWorkspace = (route: WorkspaceRoute) =>
        WorkspaceLink(h, { key: AppRoute.printPath(route), props: { route } });

      return ToastProvider(h, {
        key: "toasts",
        props: { timeout: 6000, limit: 3 },
        view: (toastProvider) =>
          h.div.class("app").children(
            AppRoute.match(model.route, {
              Launcher: (route) =>
                LauncherPage(h, {
                  key: AppRoute.printPath(route),
                  props: { views: infos, canRegisterHosts: model.canRegisterHosts },
                }),
              Workspace: showWorkspace,
              SavedWorkspace: showWorkspace,
              NotFound: () =>
                h.main
                  .class("gate")
                  .children(
                    h.div
                      .class("gate-card md-card")
                      .children(
                        h.h1.class("md-heading").children("Nothing lives here"),
                        LinkButton(h, { variant: "secondary" })
                          .attr("href", AppRoute.print(AppRoute.Launcher()))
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

  // Unsent code outlives the views it was typed in.
  return App.pipe(Component.provide([Drafts]));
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
        Gateway.ResolveNotebook.layer,
        Gateway.Identity.layer,
        Gateway.AddHost.layer,
        Host.Notebooks.layer,
        Host.ImportFile.layer,
        Host.FileFormats.layer,
        Host.SqlSources.layer,
        Host.JoinSources.layer,
        Host.ManageNotebook.layer,
        Agent.layer,
      ),
    ),
  );
