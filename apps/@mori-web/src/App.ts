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
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import type * as View from "@mori/view/View";
import { Effect, Layer, Match, Schema, Stream } from "effect";
import * as Agent from "./agent/Agent.ts";
import { AppRoute, WorkspaceRoute } from "./routes.ts";
import { Boards, CanvasChanges, KeepBoards } from "./views/canvas/CanvasChanges.ts";
import { Frame, Room } from "./components/Frame.ts";
import { SaveDecisionDialog, SaveDecisionProvider } from "./components/SaveDecision.ts";
import { DraftTabs } from "./views/notebook/DraftTabs.ts";
import * as Sent from "./views/notebook/Sent.ts";
import {
  Drafts,
  DraftsMessage,
  SettleOffers,
  StoreDrafts,
  Stored as StoredDrafts,
  TakeOffers,
} from "./views/notebook/Drafts.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  SucceededAuthenticate: { canRegisterHosts: Schema.Boolean },
  FailedAuthenticate: { reason: Schema.String, session: Schema.Boolean },
  RequestedAuthentication: {},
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

const KeptDrafts = Component.lazy("KeptDrafts", () =>
  import("./views/notebook/KeptDrafts.ts").then((module) => module.KeptDrafts),
);

/** Writes the on-screen keyboard's height as `--keyboard-inset` for the styles. */
const trackKeyboard = VirtualKeyboard.TrackKeyboard().pipe(
  Mount.map(() => Component.noop),
);

const Session = Schema.Literals(["checking", "ready", "required", "unreachable"]);

/** Why an address leads to no notebook now, and whether waiting can help. */
const Unresolved = Schema.Literals(["away", "unreachable", "missing"]);

const WorkspaceLinkMessage = UiSchema.TaggedEnum({
  SucceededResolve: { link: Gateway.NotebookLink },
  FailedResolve: { cause: Unresolved, reason: Schema.String },
  ClickedRetry: {},
  /** The open notebook's stream was lost, or came back. */
  ChangedStream: { lost: Schema.Boolean },
  /** Time passed while the stream was lost. */
  Waited: {},
});

/** The notebook at a workspace address. */
const Found = UiSchema.TaggedEnum({
  Opening: {},
  Open: {
    target: Notebook.Target,
    /** Its stream: followed, lost, or lost because its host's process stopped. */
    stream: Schema.Literals(["followed", "lost", "away"]),
    /** Whether the gateway is asked where the notebook is now. */
    asking: Schema.Boolean,
  },
  Unavailable: { reason: Schema.String },
});

const causeOf = Match.type<
  Gateway.Rejected | Gateway.Unreachable | Gateway.HostAway
>().pipe(
  Match.withReturnType<typeof Unresolved.Type>(),
  Match.tag("@mori/view/HostAway", () => "away"),
  Match.tag("@mori/view/Unreachable", () => "unreachable"),
  Match.tag("@mori/view/Rejected", () => "missing"),
  Match.exhaustive,
);

const resolve = (route: WorkspaceRoute) =>
  Gateway.ResolveNotebook.make({ address: route.params }).pipe(
    Command.match({
      onSuccess: (link) => WorkspaceLinkMessage.SucceededResolve({ link }),
      onFailure: (error) =>
        WorkspaceLinkMessage.FailedResolve({
          cause: causeOf(error),
          reason: error.message,
        }),
    }),
  );

const root = <R, Services>(
  views: ReadonlyArray<View.View<R>>,
  Workspace: Component.Lazy<
    {
      readonly route: WorkspaceRoute;
      readonly target: Notebook.Target;
      readonly away: boolean;
    },
    { readonly _tag: "ChangedStream"; readonly lost: boolean },
    Services
  >,
) => {
  const infos = views.map(({ component: _component, ...info }) => info);
  const WorkspaceLink = Html.component({
    name: "WorkspaceLink",
    props: Schema.Struct({ route: WorkspaceRoute }),
    model: Found,
    message: WorkspaceLinkMessage,
    // The host may have started again since, so the notebook is looked up anew.
    restore: false,
  }).make({
    init: ($) => $.set(Found.Opening()).run(resolve($.props.route)),
    update: {
      SucceededResolve: ($, { link }) => {
        const { route } = $.props;
        const open = $.model;
        // The stream came back while the gateway looked, so the notebook is where it was.
        if (open._tag === "Open" && open.stream === "followed") {
          return Found.Open({ ...open, asking: false });
        }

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
        const target = { host: link.host, notebook: link.notebook };
        if (
          open._tag === "Open" &&
          open.target.host === target.host &&
          open.target.notebook === target.notebook
        ) {
          return Found.Open({ target, stream: "lost", asking: false });
        }
        const found = $.set(Found.Open({ target, stream: "followed", asking: false }));

        return link.source === null
          ? found
          : found.send(
              Drafts,
              DraftsMessage.PlacedNotebook({ target, source: link.source }),
            );
      },
      FailedResolve: ($, { cause, reason }) => {
        const open = $.model;
        if (
          open._tag !== "Open" ||
          (cause === "missing" && open.stream !== "followed")
        ) {
          return Found.Unavailable({ reason });
        }

        return Found.Open({
          ...open,
          asking: false,
          stream: cause === "away" && open.stream !== "followed" ? "away" : open.stream,
        });
      },
      ClickedRetry: ($) => $.set(Found.Opening()).run(resolve($.props.route)),
      ChangedStream: ($, { lost }) =>
        $.model._tag === "Open"
          ? Found.Open({ ...$.model, stream: lost ? "lost" : "followed" })
          : $.model,
      Waited: ($) =>
        $.model._tag === "Open" && !$.model.asking
          ? $.set(Found.Open({ ...$.model, asking: true })).run(resolve($.props.route))
          : $.model,
    },
    // A host that starts again serves the notebook under a new address.
    subscriptions: ({ model }) => [
      model._tag === "Open" &&
        model.stream !== "followed" &&
        Subscription.make(
          "look-again",
          Stream.tick("2 seconds").pipe(
            Stream.drop(1),
            Stream.map(() => WorkspaceLinkMessage.Waited()),
          ),
        ),
    ],
    view: (h, model) =>
      model._tag === "Open"
        ? Workspace(h, {
            key: JSON.stringify([model.target.host, model.target.notebook]),
            props: {
              route: h.props.route,
              target: model.target,
              away: model.stream === "away",
            },
            onEmit: {
              ChangedStream: ({ lost }) => WorkspaceLinkMessage.ChangedStream({ lost }),
            },
            fallback: (result) =>
              result._tag === "Initial"
                ? h.text("")
                : h.p
                    .class("page-failure")
                    .children("This workspace stopped. Reload to try again."),
          })
        : h.main.class("gate").children(
            h.div.class("gate-card md-card").children(
              Brand.Lockup(h, { size: 30, label: "mori" }),
              model._tag === "Opening"
                ? h.p.class("md-caption").children("Opening document…")
                : h.div.class("gate-body").children(
                    h.h1.class("md-heading").children("Document unavailable"),
                    h.p.class("md-body").children(model.reason),
                    Button(h, { variant: "secondary" })
                      .on("click", WorkspaceLinkMessage.ClickedRetry())
                      .children(Icon(h, "restart"), "Try again"),
                    LinkButton(h, { variant: "secondary" })
                      .attr("href", AppRoute.print(AppRoute.Launcher()))
                      .children("All hosts"),
                    KeptDrafts(h, {
                      props: { address: h.props.route.params },
                      fallback: () => h.text(""),
                    }),
                  ),
            ),
          ),
  });

  const App = Html.component({
    name: "App",
    props: Schema.Struct({
      route: AppRoute,
      /** The key from the launch link's fragment, traded for a session once. */
      initialLaunchKey: Schema.NullOr(Schema.String),
      /** The room the window had when the page loaded. */
      initialRoom: Schema.optional(Room),
      /** The unsent code the tab stored before the page loaded. */
      initialDrafts: Schema.optional(StoredDrafts),
      /** The canvas changes the tab kept before the page loaded. */
      initialCanvases: Schema.optional(Boards),
      /** What the page before this one had on its way. */
      initialSent: Schema.optional(Sent.Loaded),
    }),
    model: Schema.Struct({
      route: AppRoute,
      session: Session,
      reason: Schema.String,
      /** What was wrong with the link a person pasted last, or an empty string. */
      refused: Schema.String,
      canRegisterHosts: Schema.Boolean,
    }),
    message: AppMessage,
  }).make({
    init: ($) =>
      $.set({
        route: $.props.route,
        session: "checking",
        reason: "",
        refused: "",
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
    ],
    head: () => [Head.titleTemplate((title) => `${title} · mori`), HtmlHead.lang("en")],
    view: (h, model) => {
      if (model.session !== "ready") {
        return h.main.class("gate").children(
          h.div.class("gate-card md-card").children(
            Brand.Lockup(h, { size: 30, label: "mori" }),
            model.session === "checking"
              ? h.p.class("md-caption").children("Connecting to the gateway…")
              : h.div.class("gate-body").children(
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
                  model.session === "required"
                    ? h.form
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
                          Button(h, { variant: "secondary" })
                            .attr("type", "submit")
                            .children("Open"),
                          model.refused !== "" &&
                            h.p
                              .class("form-error")
                              .attr("role", "alert")
                              .children(model.refused),
                        )
                    : Button(h, { variant: "secondary" })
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
        // Work and its questions outlive the document they came from.
        view: (toastProvider) =>
          SaveDecisionProvider(h, {
            key: "saves",
            props: {},
            view: () =>
              Sent.Sent(h, {
                key: "sent",
                props: { initial: h.props.initialSent },
                view: () =>
                  h.div
                    .class("app")
                    .onMount(trackKeyboard)
                    .children(
                      AppRoute.match(model.route, {
                        Launcher: (route) =>
                          LauncherPage(h, {
                            key: AppRoute.printPath(route),
                            props: {
                              views: infos,
                              canRegisterHosts: model.canRegisterHosts,
                            },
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
                                  h.h1
                                    .class("md-heading")
                                    .children("Nothing lives here"),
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
                                .children(
                                  Icon(h, toast.type === "error" ? "alert" : "check"),
                                ),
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
                      SaveDecisionDialog(h, {}),
                    ),
              }),
          }),
      });
    },
  });

  // Unsent code and canvas changes outlive the views they were made in.
  return Component.provide(App, [
    { provider: Frame, props: (props) => ({ initial: props.initialRoom }) },
    { provider: Drafts, props: (props) => ({ initial: props.initialDrafts }) },
    Layer.mergeAll(StoreDrafts.layer, TakeOffers.layer, SettleOffers.layer).pipe(
      Layer.provide(DraftTabs.layer),
    ),
    { provider: CanvasChanges, props: (props) => ({ initial: props.initialCanvases }) },
    KeepBoards.layer,
    Sent.KeepWork.layer,
  ]);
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
      import("./pages/h/n/WorkspacePage.ts").then((page) => page.make(views)),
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
        Notebook.layer,
        Layout.Live.layer,
        Layout.Write.layer,
      ),
    ),
  );
