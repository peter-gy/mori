/**
 * The web app's root: it starts a session with the gateway and shows the page the
 * route names.
 *
 * {@link make} takes the registered views, so `main.ts` decides which custom clients
 * the panes offer, as a moku launcher loads its plugins.
 *
 * @module
 */
import {
  Command,
  Component,
  Head,
  Mount,
  Router,
  Subscription,
  UiSchema,
} from "effect/ui";
import { ToastProvider, VirtualKeyboard } from "effect/ui/kit";
import { Html, HtmlHead } from "effect/ui/html";
import * as Brand from "@mori/brand";
import { Button, Icon } from "@mori/design";
import { LinkButton } from "@mori/design/Kit";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import type * as View from "@mori/view/View";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Agent from "./agent/Agent.ts";
import type { DocumentsEvents } from "./Documents.ts";
import type { WorkspaceRoute } from "./routes.ts";
import { AppRoute } from "./routes.ts";
import { Frame, Room } from "./components/Frame.ts";
import { StandOver } from "./components/Gate.ts";
import { pause } from "./components/idle.ts";
import * as SignIn from "./components/SignIn.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  SucceededAuthenticate: { canRegisterHosts: Schema.Boolean },
  FailedAuthenticate: {
    reason: Schema.String,
    session: Schema.Boolean,
    /** Where this browser gets a session, or null when it needs a launch link. */
    signIn: Schema.NullOr(Schema.String),
  },
  ClickedSignIn: {},
  /** The tab did not leave to sign in, or came back without a session. */
  StayedOut: {},
  RequestedAuthentication: {},
  /** Time passed since the gateway did not answer. */
  Waited: {},
  /** The gateway refused a document's request, as one that started again does. */
  EndedSession: {},
  /** A person gave the launch link in an app that no link opens, such as one on a home screen. */
  SubmittedLink: { link: Schema.String },
});
export type AppMessage = typeof AppMessage.Type;

/** The key in a launch link, or in what was copied of one. */
export const keyOf = (link: string): string | null =>
  /(?:^|[#&])key=([^&\s]+)/.exec(link)?.[1] ?? null;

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
                SignIn.forget();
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
                  signIn:
                    error._tag === "@mori/view/SessionRequired"
                      ? (error.signIn ?? null)
                      : null,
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

/** Writes the on-screen keyboard's height as `--keyboard-inset` for the styles. */
const trackKeyboard = VirtualKeyboard.TrackKeyboard().pipe(
  Mount.map(() => Component.noop),
);

const leave = (path: string, asked: boolean) =>
  SignIn.Leave.make({ path, asked }).pipe(Command.map(() => AppMessage.StayedOut()));

const Session = Schema.Literals(["checking", "ready", "required", "unreachable"]);

/** Whether an address names a document. */
const isWorkspace = (route: AppRoute): route is WorkspaceRoute =>
  route._tag === "Workspace" || route._tag === "SavedWorkspace";

const root = <R, Services>(
  views: ReadonlyArray<View.View<R>>,
  Documents: Component.Lazy<
    { readonly route: WorkspaceRoute | null },
    typeof DocumentsEvents.Type,
    Services
  >,
) => {
  const infos = views.map(({ component: _component, ...info }) => info);
  const App = Html.component({
    name: "App",
    props: Schema.Struct({
      route: AppRoute,
      /** The key from the launch link's fragment, traded for a session once. */
      initialLaunchKey: Schema.NullOr(Schema.String),
      /** The room the window had when the page loaded. */
      initialRoom: Schema.optional(Room),
      /** Whether the tab kept unsent work, which goes on without a document open. */
      hasWork: Schema.optional(Schema.Boolean),
    }),
    model: Schema.Struct({
      route: AppRoute,
      session: Session,
      /** Whether there has been a session, since when the gate stands over the app. */
      opened: Schema.Boolean,
      reason: Schema.String,
      /** Where this browser gets a session, or null when it needs a launch link. */
      signIn: Schema.NullOr(Schema.String),
      /** How many checks in a row the gateway did not answer. */
      unanswered: Schema.Number,
      /** What was wrong with the link a person pasted last, or an empty string. */
      refused: Schema.String,
      canRegisterHosts: Schema.Boolean,
      /** Whether a document opened or unsent work waits, so {@link Documents} is mounted. */
      documents: Schema.Boolean,
    }),
    message: AppMessage,
  }).make({
    init: ($) =>
      $.set({
        route: $.props.route,
        session: "checking",
        opened: false,
        reason: "",
        signIn: null,
        unanswered: 0,
        refused: "",
        canRegisterHosts: false,
        documents: $.props.hasWork === true || isWorkspace($.props.route),
      }).run(Authenticate.make({ key: $.props.initialLaunchKey })),
    update: {
      ChangedRoute: ($, { route }) =>
        $.evolve({ route, documents: (mounted) => mounted || isWorkspace(route) }),
      SucceededAuthenticate: ($, { canRegisterHosts }) =>
        $.evolve({
          session: "ready",
          opened: true,
          reason: "",
          unanswered: 0,
          refused: "",
          canRegisterHosts,
        }),
      FailedAuthenticate: ($, { reason, session, signIn }) => {
        // Documents wait by themselves for a gateway that does not answer.
        if ($.model.session === "ready" && !session) {
          return $.model;
        }
        const failed = $.evolve({
          session: session ? "required" : "unreachable",
          reason,
          signIn,
          unanswered: (count) => (session ? 0 : count + 1),
        });
        // A page that was open stays, and whoever works in it signs in when ready.
        return signIn === null || $.model.opened
          ? failed
          : failed.evolve({ session: "checking" }).run(leave(signIn, false));
      },
      ClickedSignIn: ($) =>
        $.model.signIn === null ? $.model : $.run(leave($.model.signIn, true)),
      StayedOut: ($) =>
        $.model.session === "checking" && $.model.signIn !== null
          ? $.evolve({ session: "required" })
          : $.model,
      // The refusal can be for a request from before the present session, so it is checked.
      EndedSession: ($) =>
        $.model.session === "ready" ? $.run(Authenticate.make({ key: null })) : $.model,
      RequestedAuthentication: ($) =>
        $.evolve({ session: "checking" }).run(Authenticate.make({ key: null })),
      Waited: ($) =>
        $.model.session === "unreachable"
          ? $.run(Authenticate.make({ key: null }))
          : $.model,
      SubmittedLink: ($, { link }) => {
        const key = keyOf(link);
        return key === null
          ? $.evolve({
              refused: "That is no launch link. One ends in #key= and a key.",
            })
          : $.evolve({
              session: "checking",
              refused:
                "The gateway didn't take this link. Paste the latest one it printed.",
            }).run(Authenticate.make({ key }));
      },
    },
    subscriptions: ({ model }) => [
      launchLinks,
      Router.subscription(AppRoute, model.route, (route) =>
        AppMessage.ChangedRoute({ route }),
      ),
      // Each check that fails starts the wait for the next one.
      model.session === "unreachable" &&
        Subscription.make("look-again", [model.unanswered], () =>
          Stream.fromEffect(Effect.as(Effect.sleep("2 seconds"), AppMessage.Waited())),
        ),
    ],
    head: () => [Head.titleTemplate((title) => `${title} · mori`), HtmlHead.lang("en")],
    view: (h, model) => {
      const gate =
        model.session !== "ready" &&
        h.div.class("gate-card md-card").children(
          Brand.Lockup(h, { size: 30, label: "mori" }),
          model.session === "checking"
            ? h.p.class("md-caption").children("Connecting to the gateway…")
            : h.div.class("gate-body").children(
                ...(model.session === "unreachable"
                  ? [
                      h.h1.class("md-heading").children("The gateway is not answering"),
                      h.p.class("md-body").children(model.reason),
                      Button(h, { variant: "primary" })
                        .on("click", AppMessage.RequestedAuthentication())
                        .children(Icon(h, "restart"), "Check again"),
                    ]
                  : model.signIn !== null
                    ? [
                        h.h1
                          .class("md-heading")
                          .children(
                            model.opened ? "Your session has ended" : "Sign in to mori",
                          ),
                        Button(h, { variant: "primary" })
                          .on("click", AppMessage.ClickedSignIn())
                          .children("Sign in"),
                      ]
                    : [
                        h.h1
                          .class("md-heading")
                          .children("Open mori from its launch link"),
                        h.p
                          .class("md-body")
                          .children("Run this command and open the link it prints."),
                        h.pre
                          .class("gate-command")
                          .children(
                            "bun apps/@mori-cli/src/main.ts web --print-launch-link",
                          ),
                        h.form
                          .class("gate-link")
                          .on("submit", ({ entries }) =>
                            AppMessage.SubmittedLink({
                              link: String(
                                entries.find(([name]) => name === "link")?.[1] ?? "",
                              ),
                            }),
                          )
                          .children(
                            h.label.class("md-field").children(
                              h.span
                                .class("md-field-label")
                                .children("Or paste the link here"),
                              h.input.class("md-input").attrs({
                                name: "link",
                                type: "password",
                                required: "",
                                autocomplete: "off",
                              }),
                            ),
                            Button(h, { variant: "primary" })
                              .attr("type", "submit")
                              .children("Open"),
                            model.refused !== "" &&
                              h.p
                                .class("form-error")
                                .attr("role", "alert")
                                .children(model.refused),
                          ),
                      ]),
              ),
        );
      if (!model.opened) {
        return h.main.class("gate").children(gate);
      }

      return ToastProvider(h, {
        key: "toasts",
        props: { timeout: 6000, limit: 3 },
        view: (toastProvider) =>
          h.div
            .class("app")
            .onMount(trackKeyboard)
            .children(
              AppRoute.match(model.route, {
                Launcher: (route) =>
                  LauncherPage(h, {
                    key: AppRoute.printPath(route),
                    props: { views: infos, canRegisterHosts: model.canRegisterHosts },
                  }),
                Workspace: () => null,
                SavedWorkspace: () => null,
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
              model.documents &&
                Documents(h, {
                  key: "documents",
                  props: { route: isWorkspace(model.route) ? model.route : null },
                  onEmit: { EndedSession: () => AppMessage.EndedSession() },
                  fallback: (result) =>
                    result._tag === "Initial"
                      ? h.text("")
                      : h.p
                          .class("page-failure")
                          .children("This workspace stopped. Reload to try again."),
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
                          .title({
                            element: h.p.class("md-toast-title"),
                            toast,
                          })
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
              gate !== false &&
                h.dialog
                  .key("gate")
                  .class("gate gate-over")
                  .attr("aria-label", "Session with the gateway")
                  .onMount(StandOver().pipe(Mount.map(() => Component.noop)))
                  .children(gate),
            ),
      });
    },
  });

  return Component.provide(App, [
    { provider: Frame, props: (props) => ({ initial: props.initialRoom }) },
  ]);
};

/** Builds the app with page services supplied by its caller. */
export const makeNoDeps = <R>(views: ReadonlyArray<View.View<R>>) =>
  root(
    views,
    Component.lazy("Documents", () =>
      import("./Documents.ts").then((module) => module.makeNoDeps(views)),
    ),
  );

/**
 * Loads what documents need in steps, since running all of it at once would hold up a
 * phone for longer than a person waits for an answer. The files arrive together.
 */
const documents = async () => {
  await import("@mori/protocol/Schemas");
  await pause();
  await import("@mori/clients/Session");
  await pause();
  return import("./Documents.ts");
};

/** The root component around the views the panes can show, reaching hosts through the gateway. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) =>
  root(
    views,
    Component.lazy("Documents", () => documents().then((module) => module.make(views))),
  ).pipe(
    Component.provide(
      Layer.mergeAll(
        Authenticate.layer,
        Gateway.Hosts.layer,
        Gateway.ResolveNotebook.layer,
        Gateway.Identity.layer,
        Host.Notebooks.layer,
        Agent.layer,
      ),
    ),
  );
