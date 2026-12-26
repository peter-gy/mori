/**
 * The part of the app that opens documents, and the work people did in them.
 *
 * Unsent code, requests on their way, canvas changes and the questions a save asks
 * outlive the document they came from, so this stays mounted once a document opened,
 * also while the launcher shows. It brings the host protocol and its schemas, so the
 * app loads it with the first document, or at once in a tab that kept unsent work.
 *
 * @module
 */
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as Brand from "@mori/brand";
import { Button, Icon } from "@mori/design";
import { LinkButton } from "@mori/design/Kit";
import * as Gateway from "@mori/view/Gateway";
import * as Layout from "@mori/view/Layout";
import * as Notebook from "@mori/view/Notebook";
import type * as View from "@mori/view/View";
import { Effect, Layer, Match, Schema, Stream } from "effect";
import * as Report from "./agent/Report.ts";
import { SaveDecisionDialog, SaveDecisionProvider } from "./components/SaveDecision.ts";
import * as WorkspacePage from "./pages/h/n/WorkspacePage.ts";
import { AppRoute, WorkspaceRoute } from "./routes.ts";
import * as Canvases from "./views/canvas/CanvasChanges.ts";
import * as DraftTabs from "./views/notebook/DraftTabs.ts";
import {
  Drafts,
  DraftsMessage,
  SettleOffers,
  StoreDrafts,
  TakeOffers,
} from "./views/notebook/Drafts.ts";
import { KeptDrafts } from "./views/notebook/KeptDrafts.ts";
import * as Sent from "./views/notebook/Sent.ts";
import * as Typist from "./views/notebook/Typist.ts";

/** Why an address leads to no notebook now, and whether waiting can help. */
const Unresolved = Schema.Literals(["away", "unreachable", "missing", "session"]);

/** The gateway wants a new session before it answers for a document. */
export const DocumentsEvents = UiSchema.TaggedEnum({ EndedSession: {} });

const WorkspaceLinkMessage = UiSchema.TaggedEnum({
  SucceededResolve: { link: Gateway.NotebookLink },
  FailedResolve: { cause: Unresolved, reason: Schema.String },
  ClickedRetry: {},
  /** The open notebook's stream was lost, or came back. */
  ChangedStream: { lost: Schema.Boolean },
  /** Time passed while the stream was lost, or since the document was not found. */
  Waited: {},
});

/** The notebook at a workspace address. */
const Found = UiSchema.TaggedEnum({
  Opening: {},
  /** Looked up again once the browser has a session. */
  Locked: {},
  Open: {
    target: Notebook.Target,
    /** Its stream: followed, lost, or lost because its host's process stopped. */
    stream: Schema.Literals(["followed", "lost", "away"]),
    /** Whether the gateway is asked where the notebook is now. */
    asking: Schema.Boolean,
  },
  Unavailable: {
    reason: Schema.String,
    /** Whether that can pass, as when the gateway does not answer or the host starts. */
    passing: Schema.Boolean,
    /** Whether the gateway is asked again. */
    asking: Schema.Boolean,
  },
});

const causeOf = Match.type<
  Gateway.Rejected | Gateway.Unreachable | Gateway.HostAway | Gateway.SessionRequired
>().pipe(
  Match.withReturnType<typeof Unresolved.Type>(),
  Match.tag("@mori/view/HostAway", () => "away"),
  Match.tag("@mori/view/Unreachable", () => "unreachable"),
  Match.tag("@mori/view/Rejected", () => "missing"),
  Match.tag("@mori/view/SessionRequired", () => "session"),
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

/** What the tab keeps, read anew by each provider that starts. */
const drafts = () => Effect.runSync(DraftTabs.stored);
const canvases = () => Effect.runSync(Canvases.stored);
const sent = () => Effect.runSync(Sent.stored);

/** Builds the documents with services supplied by the caller. */
export const makeNoDeps = <R>(views: ReadonlyArray<View.View<R>>) => {
  const Workspace = WorkspacePage.make(views);
  const WorkspaceLink = Html.component({
    name: "WorkspaceLink",
    props: Schema.Struct({ route: WorkspaceRoute }),
    model: Found,
    message: WorkspaceLinkMessage,
    events: DocumentsEvents,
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
        if (cause === "session") {
          return $.set(
            open._tag === "Open"
              ? Found.Open({ ...open, asking: false })
              : Found.Locked(),
          ).emit(DocumentsEvents.EndedSession());
        }
        if (
          open._tag !== "Open" ||
          (cause === "missing" && open.stream !== "followed")
        ) {
          return Found.Unavailable({
            reason,
            passing: cause !== "missing",
            asking: false,
          });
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
        $.model._tag === "Locked"
          ? $.set(Found.Opening()).run(resolve($.props.route))
          : $.model._tag === "Open" && !$.model.asking
            ? $.set(Found.Open({ ...$.model, asking: true })).run(
                resolve($.props.route),
              )
            : $.model._tag === "Unavailable" && !$.model.asking
              ? $.set(Found.Unavailable({ ...$.model, asking: true })).run(
                  resolve($.props.route),
                )
              : $.model,
    },
    // A host that starts again serves the notebook under a new address.
    subscriptions: ({ model }) => [
      (model._tag === "Locked" ||
        (model._tag === "Unavailable" && model.passing) ||
        (model._tag === "Open" && model.stream !== "followed")) &&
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
            onFailure: () => undefined,
          })
        : h.main.class("gate").children(
            h.div.class("gate-card md-card").children(
              Brand.Lockup(h, { size: 30, label: "mori" }),
              model._tag !== "Unavailable"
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

  const Documents = Html.component({
    name: "Documents",
    props: Schema.Struct({
      /** The document the address names, or null while the launcher shows. */
      route: Schema.NullOr(WorkspaceRoute),
    }),
    model: Schema.Struct({}),
    message: DocumentsEvents,
    events: DocumentsEvents,
  }).make({
    init: () => ({}),
    update: ($, event) => $.emit(event),
    view: (h) =>
      h.div.class("documents").children(
        SaveDecisionProvider(h, {
          key: "saves",
          props: {},
          view: () =>
            Sent.Sent(h, {
              key: "sent",
              props: { stored: sent },
              view: () =>
                Typist.Typist(h, {
                  key: "typist",
                  props: {},
                  view: () =>
                    h.div.class("documents").children(
                      h.props.route !== null &&
                        WorkspaceLink(h, {
                          key: AppRoute.printPath(h.props.route),
                          props: { route: h.props.route },
                          onEmit: {
                            EndedSession: () => DocumentsEvents.EndedSession(),
                          },
                        }),
                      SaveDecisionDialog(h, {}),
                    ),
                }),
            }),
        }),
      ),
  });

  return Component.provide(Documents, [
    { provider: Drafts, props: () => ({ stored: drafts }) },
    Layer.mergeAll(StoreDrafts.layer, TakeOffers.layer, SettleOffers.layer).pipe(
      Layer.provide(DraftTabs.DraftTabs.layer),
    ),
    { provider: Canvases.CanvasChanges, props: () => ({ stored: canvases }) },
    Canvases.KeepBoards.layer,
    Sent.KeepWork.layer,
  ]);
};

/** Like {@link makeNoDeps}, reaching hosts through the page's gateway. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) =>
  makeNoDeps(views).pipe(
    Component.provide(
      Layer.mergeAll(
        Notebook.layer,
        Layout.Live.layer,
        Layout.Write.layer,
        Report.ReportWorkspace.layer,
      ),
    ),
  );
