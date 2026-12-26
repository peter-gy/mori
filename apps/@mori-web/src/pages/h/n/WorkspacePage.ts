/**
 * One open notebook in side-by-side panes.
 *
 * The route holds the layout and the selection: `panes` lists each pane's view and
 * `cell` is the cell every pane highlights. Switching notebooks or hosts keeps
 * `panes`, so the same views follow the new computation.
 *
 * The header says whether the document has reached storage and offers Save on hosts
 * that permit `notebook.save`. Run stale and the hint's nudge act only on a snapshot
 * that is live, connected, and of the notebook the route names, since cells arrive
 * before their results while a snapshot streams in.
 *
 * While the stream is lost the panes go on showing the notebook as it last was, so people
 * can read and type, and the page tells its parent, which looks for the notebook again.
 * Once the stream ends for good, the page says why and lists the code nobody sent.
 *
 * A compact window, such as a phone, shows one view: the route's `view`, or the first of
 * `panes`. Its header keeps the document, its state, Save and Run, and moves the rest
 * into the document menu. A `ViewBar` switches views, and a view that needs little width,
 * such as Inputs, opens as a sheet over the one shown. None of this changes `panes`, so
 * the same address keeps its panes in a wide window.
 *
 * @module
 */
import { Command, Head, Router, UiSchema } from "effect/ui";
import {
  Dialog,
  Drawer,
  DrawerSnapPoint,
  Menu,
  Select,
  ToastProvider,
} from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Brand from "@mori/brand";
import * as Popup from "@mori/design/Popup";
import { Button, Dot, EngineMark, Icon, IconButton, Logo } from "@mori/design";
import { DangerButton } from "@mori/design/Kit";
import { engineOf, notebookFileLogo } from "../../../engines.ts";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as Agent from "../../../agent/Agent.ts";
import * as Bridge from "../../../agent/Bridge.ts";
import * as Report from "../../../agent/Report.ts";
import { SlideBars } from "../../../components/Bars.ts";
import { Frame, FrameMessage, Shares } from "../../../components/Frame.ts";
import { NotebookMenu } from "../../../components/NotebookMenu.ts";
import { failure, notice } from "../../../components/Notice.ts";
import * as Pane from "../../../components/Pane.ts";
import { PaneDivider, columns } from "../../../components/PaneDivider.ts";
import {
  SaveDecisionProvider,
  decide,
  overtaken,
  withdraw,
} from "../../../components/SaveDecision.ts";
import { Presence, RuntimeBadge, compactState } from "../../../components/Status.ts";
import { ViewBar } from "../../../components/ViewBar.ts";
import * as Visits from "../../../components/Visits.ts";
import {
  AppRoute,
  placeAt,
  placeIn,
  WorkspaceRoute,
  workspace,
} from "../../../routes.ts";
import { Drafts, DraftsMessage } from "../../../views/notebook/Drafts.ts";
import { KeptDrafts } from "../../../views/notebook/KeptDrafts.ts";
import * as Sent from "../../../views/notebook/Sent.ts";
import * as Typist from "../../../views/notebook/Typist.ts";
import { placeOf, stateOf } from "../../../views/inputs/SourceParameter.ts";
import * as Registry from "../../../views/registry.ts";

const WorkspaceProps = Schema.Struct({
  route: WorkspaceRoute,
  target: Notebook.Target,
  /** Whether the process that served the notebook has stopped. */
  away: Schema.Boolean,
});

/** What the workspace reports to the page that opened its notebook. */
const WorkspaceEvents = UiSchema.TaggedEnum({
  /** The notebook's stream was lost, or came back. */
  ChangedStream: { lost: Schema.Boolean },
});

/** The most panes a workspace shows side by side. */
const maxPanes = 3;

const WorkspacePageMessage = UiSchema.TaggedEnum({
  SelectedCell: { cell: Schema.NullOr(Schema.String) },
  OpenedCell: { index: Schema.Number, cell: Schema.String, view: Schema.String },
  RequestedPaneView: { index: Schema.Number, view: Schema.String },
  RequestedSplitPane: { index: Schema.Number },
  RequestedClosePane: { index: Schema.Number },
  SizedPanes: { shares: Shares },
  PickedView: { view: Schema.String },
  /** Goes to a place in `view`, or back to its start with null. */
  RequestedPlace: { view: Schema.String, place: Schema.NullOr(Schema.String) },
  /** The window shows other views, so the last history entry is no longer their start. */
  LeftView: {},
  RequestedCloseSheet: {},
  SnappedSheet: { snapPoint: DrawerSnapPoint },
  RequestedOpenHostSelect: {},
  RequestedCloseHostSelect: {},
  PickedHostSelectChoice: { host: Schema.String },
  RequestedOpenNotebookSelect: {},
  RequestedCloseNotebookSelect: {},
  PickedNotebookSelectChoice: { notebook: Schema.String },
  RequestedOpenRuntimeMenu: {},
  RequestedCloseRuntimeMenu: {},
  PickedRuntimeAction: { action: Schema.String },
  ClickedRunStale: {},
  ClickedNudge: {
    cell: Schema.String,
    name: Schema.String,
    direction: Schema.Literals([1, -1]),
  },
  ClickedDismissHint: {},
  ClickedSave: {},
  SucceededSave: { etag: Schema.String },
  SucceededControl: { action: Schema.String },
  FailedSave: {
    etag: Schema.String,
    error: Notebook.OperationFailed,
    /** Whether the person asked for the save, or it followed an edit. */
    asked: Schema.Boolean,
  },
  FailedOperation: { error: Notebook.OperationFailed },
  AgentAsked: { asked: Bridge.Asked },
  ChangedOperations: {},
  ListedHosts: {},
  AgentDeletedNotebook: {},
  ClickedConfirmAgentDelete: {},
  RequestedCloseAgentDelete: {},
  ClickedConfirmAgentRun: {},
  RequestedCloseAgentRun: {},
});
type WorkspacePageMessage = typeof WorkspacePageMessage.Type;

const decodeDecisions = Schema.decodeUnknownOption(Schema.Array(Notebook.Decision));

/**
 * Whether scratch code may change something outside the notebook: the notebook runs
 * Hurl, whose requests may write to a server, the code is a `%%hurl` cell's, or the
 * notebook already holds a manual cell.
 */
const mayWrite = (live: Snapshot.Snapshot, code: string) =>
  live.language === "hurl" ||
  /^\s*%%hurl\b/.test(code) ||
  live.cells.some((cell) => cell.manual || cell.engine === "hurl");

/** Answers an agent's question about running manual cells. */
const answerRun = (asked: number, confirmed: boolean) =>
  Bridge.AnswerAgent.make({
    id: asked,
    answer: confirmed ? { _tag: "Confirmed", result: null } : { _tag: "Declined" },
  }).pipe(Command.asNoop);

/** A save an agent could not finish, as the save decision dialog reads it. */
const saveFailure = (failure: Bridge.Question & { readonly _tag: "Save" }) =>
  new Notebook.OperationFailed({
    operation: "notebook.save",
    status: failure.failure.problem.status,
    title: failure.failure.problem.title,
    detail: failure.failure.problem.detail,
    cell: null,
    current: null,
    decisions: Option.getOrElse(decodeDecisions(failure.failure.current), () => []),
  });

const OpenPopup = Schema.Literals(["host", "notebook", "runtime"]);

/** An open document as the launcher remembers it, under the name it has now. */
const visitOf = (
  { notebook: id }: Notebook.Target,
  host: Gateway.HostSummary,
  { name, path }: Snapshot.Snapshot,
) => Visits.visitOf(host.name, { id, name: name ?? "Untitled", path });

/** The cells of an open notebook, as its unsent code finds them. */
const seenOf = ({ cells }: Snapshot.Snapshot) =>
  cells.map(({ id, name, etag, code }) => ({ id, name, etag, code }));

const snapshotOf = (
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, Notebook.Disconnected>,
) => (AsyncResult.isSuccess(result) ? result.value : Snapshot.empty);

const runtimeActions = [
  { value: "start", label: "Start runtime", icon: "play", operation: "runtime.start" },
  {
    value: "interrupt",
    label: "Interrupt",
    icon: "interrupt",
    operation: "runtime.interrupt",
  },
  { value: "restart", label: "Restart", icon: "restart", operation: "runtime.restart" },
  { value: "stop", label: "Stop runtime", icon: "stop", operation: "runtime.stop" },
] as const;

/** The runtime actions the host permits, and which of them make sense now. */
const runtimeChoices = (snapshot: Snapshot.Snapshot, ready: boolean) => {
  const { runtime } = snapshot;
  const live = runtime !== null && runtime.status !== "ended";
  // Interrupt also stops work without a run, such as a cell's background thread, so it
  // is offered whenever the runtime is ready.
  const enabled = {
    start: !live,
    interrupt: runtime?.status === "ready",
    restart: live,
    stop: live,
  };
  return runtimeActions.flatMap(({ value, label, icon, operation }) =>
    View.permits(snapshot, operation)
      ? [{ value, label, icon, disabled: !ready || !enabled[value] }]
      : [],
  );
};

/** The file mark beside a notebook in the picker. */
const NotebookLogo = <M>(
  h: Pick<Html.H<M>, "img">,
  notebook: Pick<Snapshot.Snapshot, "path" | "name">,
) => {
  const logo = notebookFileLogo(notebook.path ?? notebook.name ?? "");

  return logo === undefined ? null : Logo(h, logo, 16);
};

const setPanes = (route: WorkspaceRoute, panes: ReadonlyArray<string>) =>
  Router.patchSearch(
    AppRoute,
    route,
    { panes: panes.join(",") },
    { history: "push" },
  ).pipe(Command.asNoop);

const go = (route: WorkspaceRoute, host: string, notebook: string) =>
  Router.push(AppRoute, workspace(host, notebook, route.search)).pipe(Command.asNoop);

/**
 * Closes the sheet. When it was the last step, that step is undone, so Back doesn't
 * open the sheet again.
 */
const closeSheet = (route: WorkspaceRoute, opened: boolean) =>
  opened
    ? Router.Back.make({}).pipe(Command.asNoop)
    : Router.patchSearch(AppRoute, route, { sheet: undefined }).pipe(Command.asNoop);

/** The address without the place in a view and the selection, which name what is open. */
const openIn = (route: WorkspaceRoute) =>
  JSON.stringify([route.search.panes, route.search.view, route.search.sheet]);

/** The heights a sheet rests at: the view above stays in sight, or the sheet fills it. */
const sheetHeights = [0.5, 1] as const;

/** The hint's number as the person left it, and whether it takes another nudge. */
const hinted = (
  work: Sent.Work,
  target: Notebook.Target,
  cell: Snapshot.Cell,
  parameter: Snapshot.NumberParameter,
) => {
  const { value, ready } = stateOf(work, { target, cell, parameter, ready: true });
  return { value: typeof value === "number" ? value : parameter.literal.value, ready };
};

/** Builds the workspace page around the views its panes offer. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) => {
  const PaneOf = Pane.make(views);
  const infos = views.map(({ component: _component, ...info }) => info);
  const titleOf = (id: string | undefined) =>
    infos.find((view) => view.id === id)?.title ?? "the next pane";
  const layout = (
    route: WorkspaceRoute,
    result: AsyncResult.AsyncResult<Snapshot.Snapshot, Notebook.Disconnected>,
  ) => {
    const notebook =
      AsyncResult.isSuccess(result) &&
      !result.waiting &&
      result.value.phase !== "snapshot"
        ? result.value
        : undefined;
    const choices = views
      .values()
      .filter((view) => View.available(view, notebook))
      .map((view) => view.id)
      .toArray();
    const requested = (route.search.panes ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== "")
      .slice(0, maxPanes);

    return {
      choices,
      panes:
        requested.length > 0
          ? requested
          : View.defaults(views, notebook).map((view) => view.id),
      get current() {
        return route.search.view ?? this.panes[0] ?? choices[0] ?? "";
      },
      /** The view over the current one, when it is offered and not the current one. */
      get sheet() {
        const { sheet } = route.search;
        return sheet !== undefined && sheet !== this.current && choices.includes(sheet)
          ? sheet
          : null;
      },
      capabilities:
        notebook !== undefined
          ? ("ready" as const)
          : AsyncResult.isFailure(result)
            ? ("failed" as const)
            : ("loading" as const),
    };
  };

  const WorkspacePageDef = Html.component({
    name: "WorkspacePage",
    props: WorkspaceProps,
    model: Schema.Struct({
      popup: Schema.NullOr(OpenPopup),
      hintDismissed: Schema.Boolean,
      /** The agent's question that waits for the person to allow deleting the notebook. */
      consent: Schema.NullOr(Schema.Number),
      /** The agent's question that waits for the person to allow running manual cells. */
      runConsent: Schema.NullOr(Schema.Number),
      /** The manual cells the latest such question names, kept while its dialog closes. */
      runCells: Schema.Array(Schema.String),
      /** The scratch code the latest such question asks to run, or null. */
      runCode: Schema.NullOr(Schema.String),
      /** This visit as the launcher remembers it, or null before it does. */
      visited: Schema.NullOr(Visits.Visit),
      /** The route and operations the agent's tools were last offered. */
      offered: Schema.NullOr(Schema.String),
      /** The notebook's host as last listed, which names it while it is stopped. */
      host: Schema.NullOr(Gateway.HostSummary),
      /** Whether the stream was lost when the page last reported it. */
      lost: Schema.Boolean,
      /** Whether drafts from before the host restarted were given to the cells. */
      reopened: Schema.Boolean,
      /** The height the sheet rests at. */
      sheetHeight: DrawerSnapPoint,
      /** Whether the previous history entry is this view without its sheet. */
      sheetOpened: Schema.Boolean,
      /** Whether the previous history entry is this view at its start. */
      placed: Schema.Boolean,
    }),
    message: WorkspacePageMessage,
    events: WorkspaceEvents,
    // A nudge and an agent's questions end with the visit, and the page reports its
    // stream and its operations anew.
    restore: (model) => ({
      ...model,
      popup: null,
      consent: null,
      runConsent: null,
      offered: null,
      lost: false,
      reopened: false,
    }),
    reads: { sent: Sent.Sent, typist: Typist.Typist, frame: Frame },
    queries: {
      notebook: {
        query: Notebook.Live,
        args: ({ props }) => props.target,
        restore: false,
        dropPrevious: true,
        onChange: () => WorkspacePageMessage.ChangedOperations(),
      },
      hosts: {
        query: Gateway.Hosts,
        args: () => ({}),
        onChange: () => WorkspacePageMessage.ListedHosts(),
      },
      identity: { query: Gateway.Identity, args: () => ({}) },
      catalogs: {
        queryMany: Host.Notebooks,
        args: ({ queries, model, props }) =>
          (model.popup === "host" || model.popup === "notebook") &&
          AsyncResult.isSuccess(queries.hosts)
            ? queries.hosts.value.map((host) => ({ host: host.id }))
            : [{ host: props.target.host }],
      },
    },
  });

  const failed = (error: Notebook.OperationFailed) =>
    WorkspacePageMessage.FailedOperation({ error });

  const save = (target: Notebook.Target, etag: string, asked: boolean) =>
    Notebook.Save.make({ target, etag }).pipe(
      Command.match({
        onSuccess: (saved) => WorkspacePageMessage.SucceededSave({ etag: saved }),
        onFailure: (error) => WorkspacePageMessage.FailedSave({ etag, error, asked }),
      }),
    );

  const HostSwitcher = WorkspacePageDef.fragment(
    (
      h,
      model: typeof WorkspacePageDef.model.Type,
      hosts: ReadonlyArray<Gateway.HostSummary>,
    ) => {
      const keep = Popup.keeper(h);
      const current = hosts.find((host) => host.id === h.props.target.host);
      const items = hosts.map((host) => ({ value: host.id, label: host.name }));

      return Select(h, {
        key: "host",
        props: {
          open: model.popup === "host",
          value: h.props.target.host,
          items:
            items.length > 0
              ? items
              : [
                  {
                    value: h.props.target.host,
                    label: h.props.target.host,
                  },
                ],
          alignItemWithTrigger: false,
          side: "bottom",
          align: "start",
          sideOffset: 6,
        },
        onEmit: {
          RequestedOpen: () => WorkspacePageMessage.RequestedOpenHostSelect(),
          RequestedClose: () => WorkspacePageMessage.RequestedCloseHostSelect(),
          Picked: ({ value }) =>
            typeof value === "string"
              ? WorkspacePageMessage.PickedHostSelectChoice({ host: value })
              : undefined,
          Settled: () => undefined,
        },
        view: (select) =>
          h.div.class("crumb").children(
            select
              .trigger(
                h.button
                  .class("crumb-trigger")
                  .attr("aria-label", `Host: ${current?.name ?? "unknown"}`),
              )
              .attr("title", engineOf(current?.engine ?? "other").label)
              .children(
                EngineMark(h, engineOf(current?.engine ?? "other"), "sm"),
                select.value(h.span.class("crumb-value")),
                Icon(h, "chevron-down", 13),
              ),
            select
              .positioner(h.div.class("md-positioner"))
              .children(
                select
                  .popup(h.div.class("md-popup"))
                  .children(
                    ...keep("host", select, () =>
                      hosts.map((host) =>
                        select
                          .item({ element: h.div.class("md-option"), value: host.id })
                          .children(
                            EngineMark(h, engineOf(host.engine), "sm"),
                            h.span
                              .class("md-option-text")
                              .children(
                                select.itemText(h.div).children(host.name),
                                h.span
                                  .class("md-option-hint")
                                  .children(
                                    `${engineOf(host.engine).label} · ${host.source}`,
                                  ),
                              ),
                            h.span
                              .class("md-option-check")
                              .children(
                                select
                                  .itemIndicator({ element: h.span, value: host.id })
                                  ?.children(Icon(h, "check", 14)),
                              ),
                          ),
                      ),
                    ),
                  ),
              ),
          ),
      });
    },
  );

  const NotebookSwitcher = WorkspacePageDef.fragment(
    (
      h,
      model: typeof WorkspacePageDef.model.Type,
      hosts: ReadonlyArray<Gateway.HostSummary>,
      snapshot: Snapshot.Snapshot,
    ) => {
      const keep = Popup.keeper(h);
      const { host, notebook } = h.props.target;
      // An id tells a person nothing, so it waits until the document has no name.
      const title =
        snapshot.name ?? (snapshot.phase === "snapshot" ? "Opening…" : notebook);
      const rows = hosts.flatMap((summary) => {
        const entry = h.queries.catalogs.get({ host: summary.id });
        const catalog =
          entry._tag === "Some" && AsyncResult.isSuccess(entry.value.result)
            ? entry.value.result.value
            : undefined;

        return (catalog?.notebooks ?? []).map((item) => ({
          host: summary,
          notebook: item,
        }));
      });
      const value = `${host}\u0000${notebook}`;
      const items = rows.map((row) => ({
        value: `${row.host.id}\u0000${row.notebook.id}`,
        label: row.notebook.name,
      }));

      return Select(h, {
        key: "notebook",
        props: {
          open: model.popup === "notebook",
          value,
          items: items.some((item) => item.value === value)
            ? items
            : [...items, { value, label: title }],
          alignItemWithTrigger: false,
          side: "bottom",
          align: "start",
          sideOffset: 6,
        },
        onEmit: {
          RequestedOpen: () => WorkspacePageMessage.RequestedOpenNotebookSelect(),
          RequestedClose: () => WorkspacePageMessage.RequestedCloseNotebookSelect(),
          Picked: ({ value: picked }) =>
            typeof picked === "string"
              ? WorkspacePageMessage.PickedNotebookSelectChoice({ notebook: picked })
              : undefined,
          Settled: () => undefined,
        },
        view: (select) =>
          h.div.class("crumb").children(
            select
              .trigger(
                h.button
                  .class("crumb-trigger")
                  .attr("aria-label", `Document: ${title}`),
              )
              .children(
                NotebookLogo(h, snapshot),
                select.value(h.span.class("crumb-value")),
                Icon(h, "chevron-down", 13),
              ),
            select.positioner(h.div.class("md-positioner")).children(
              select.popup(h.div.class("md-popup notebook-popup")).children(
                ...keep("notebook", select, () =>
                  hosts.map((summary) => {
                    const mine = rows.filter((row) => row.host.id === summary.id);

                    return mine.length === 0
                      ? null
                      : h.div
                          .key(summary.id)
                          .class("notebook-group")
                          .children(
                            h.div
                              .class("md-group-label md-label")
                              .children(
                                EngineMark(h, engineOf(summary.engine), "sm"),
                                summary.name,
                              ),
                            mine.map((row) =>
                              select
                                .item({
                                  element: h.div.class("md-option"),
                                  value: `${row.host.id}\u0000${row.notebook.id}`,
                                })
                                .children(
                                  Dot(
                                    h,
                                    row.notebook.runtime?.status === "ready"
                                      ? "running"
                                      : "unexecuted",
                                  ),
                                  h.span
                                    .class("md-option-text")
                                    .children(
                                      select
                                        .itemText(h.div.class("notebook-option-name"))
                                        .children(
                                          NotebookLogo(h, row.notebook),
                                          row.notebook.name,
                                        ),
                                      row.notebook.path !== null &&
                                        row.notebook.path !== row.notebook.name &&
                                        h.span
                                          .class("md-option-hint md-mono")
                                          .children(row.notebook.path),
                                    ),
                                  h.span.class("md-option-check").children(
                                    select
                                      .itemIndicator({
                                        element: h.span,
                                        value: `${row.host.id}\u0000${row.notebook.id}`,
                                      })
                                      ?.children(Icon(h, "check", 14)),
                                  ),
                                ),
                            ),
                          );
                  }),
                ),
              ),
            ),
          ),
      });
    },
  );

  const RuntimeMenu = WorkspacePageDef.fragment(
    (
      h,
      model: typeof WorkspacePageDef.model.Type,
      snapshot: Snapshot.Snapshot,
      ready: boolean,
    ) => {
      const keep = Popup.keeper(h);
      const runtime = snapshot.runtime;
      const actions = runtimeChoices(snapshot, ready);
      const items = actions.map(({ value, label, disabled }) => ({
        value,
        label,
        disabled,
      }));

      if (actions.length === 0) {
        return runtime === null ? null : RuntimeBadge(h, runtime);
      }
      return Menu(h, {
        key: "runtime",
        props: {
          open: model.popup === "runtime",
          items,
          side: "bottom",
          align: "end",
          sideOffset: 6,
        },
        onEmit: {
          RequestedOpen: () => WorkspacePageMessage.RequestedOpenRuntimeMenu(),
          RequestedClose: () => WorkspacePageMessage.RequestedCloseRuntimeMenu(),
          Picked: ({ value }) =>
            WorkspacePageMessage.PickedRuntimeAction({ action: value }),
          Highlighted: () => undefined,
          RequestedQuery: () => undefined,
          Settled: () => undefined,
        },
        view: (menu) =>
          h.div.class("runtime-menu").children(
            menu
              .trigger({
                element: h.button
                  .class("runtime-trigger")
                  .attr("aria-label", "Runtime"),
              })
              .children(RuntimeBadge(h, runtime), Icon(h, "chevron-down", 14)),
            menu.positioner(h.div.class("md-positioner")).children(
              menu.popup(h.div.class("md-popup runtime-popup")).children(
                ...keep("runtime", menu, () => [
                  runtime !== null &&
                    runtime.message !== null &&
                    h.p.class("runtime-message md-caption").children(runtime.message),
                  actions.map((action) =>
                    menu
                      .item({
                        element: h.div.class("md-option"),
                        value: action.value,
                      })
                      .children(
                        Icon(h, action.icon),
                        h.span.class("md-option-text").children(action.label),
                      ),
                  ),
                ]),
              ),
            ),
          ),
      });
    },
  );

  /** The latest custom events, newest first, shown once a client sends any. */
  const Ticker = WorkspacePageDef.fragment(
    (h, events: ReadonlyArray<Snapshot.CustomEvent>) =>
      h.div
        .class("ticker")
        .attr("aria-label", "Custom events")
        .children(
          Icon(h, "bolt", 13),
          h.ol.class("ticker-list").children(
            events.slice(0, 2).map((event) =>
              h.li
                .key(event.id)
                .class("ticker-item")
                .attr("title", event.data)
                .children(
                  h.span.class("md-mono").children(event.type),
                  h.time.class("ticker-time").children(
                    new Date(event.time).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    }),
                  ),
                ),
            ),
          ),
        ),
  );

  const SaveState = WorkspacePageDef.fragment(
    (h, document: Snapshot.Document, savable: boolean, ready: boolean) => {
      const saving = h.isRunning(Notebook.Save);
      const { target } = h.props;

      // What someone types is saved as soon as it rests, and nobody has to ask for it.
      if (!document.saved && Typist.willSave(h.reads.typist, target)) {
        return h.div
          .class("save-state")
          .attr("data-saving", "")
          .children(h.span.class("save-state-text").children("Saving…"));
      }

      return h.div
        .class("save-state")
        .attr("data-saved", document.saved ? "" : undefined)
        .children(
          document.saved
            ? h.span
                .class("save-state-text")
                .attr("role", "status")
                .children(Icon(h, "check", 14), "Saved")
            : h.span
                .class("save-state-text")
                .attr("role", "status")
                .children(
                  Dot(h, "outdated"),
                  saving ? "Saving…" : savable ? "Unsaved changes" : "Not saved yet",
                ),
          !document.saved &&
            savable &&
            Button(h, { variant: "secondary", size: "sm" })
              .disabled(saving || !ready)
              .on("click", WorkspacePageMessage.ClickedSave())
              .children(Icon(h, "save", 14), "Save"),
        );
    },
  );

  const Hint = WorkspacePageDef.fragment(
    (
      h,
      cell: Snapshot.Cell,
      parameter: Snapshot.NumberParameter,
      { value, blocked }: { readonly value: number; readonly blocked: boolean },
    ) =>
      h.aside
        .class("hint")
        .attr("aria-label", "Try it")
        .children(
          h.span.class("hint-mark").children(Icon(h, "sliders", 16)),
          h.p
            .class("hint-text")
            .children(
              "Change ",
              h.code.class("hint-name").children(parameter.name),
              " and watch every pane follow: dependents turn outdated, then run, then settle.",
            ),
          h.div.class("hint-nudge").children(
            h.button
              .class("nudge")
              .attrs({ type: "button", "aria-label": `Decrease ${parameter.name}` })
              .disabled(blocked)
              .on(
                "click",
                WorkspacePageMessage.ClickedNudge({
                  cell: cell.id,
                  name: parameter.name,
                  direction: -1,
                }),
              )
              .children("−"),
            h.code.class("nudge-value").children(String(value)),
            h.button
              .class("nudge")
              .attrs({ type: "button", "aria-label": `Increase ${parameter.name}` })
              .disabled(blocked)
              .on(
                "click",
                WorkspacePageMessage.ClickedNudge({
                  cell: cell.id,
                  name: parameter.name,
                  direction: 1,
                }),
              )
              .children("+"),
          ),
          h.button
            .class("md-icon-button")
            .attrs({ type: "button", "aria-label": "Dismiss" })
            .on("click", WorkspacePageMessage.ClickedDismissHint())
            .children(Icon(h, "close", 14)),
        ),
  );

  /** Asks the person whether an agent may delete the notebook. */
  const AgentDelete = WorkspacePageDef.fragment(
    (h, open: boolean, snapshot: Snapshot.Snapshot) => {
      const keep = Popup.keeper(h);

      return Dialog(h, {
        props: { open },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => WorkspacePageMessage.RequestedCloseAgentDelete(),
          Settled: () => undefined,
        },
        view: (dialog) =>
          h.div.children(
            dialog
              .portal(h.div)
              ?.children(
                dialog.backdrop(h.div.class("md-dialog-backdrop")),
                dialog
                  .popup(h.div.class("md-dialog"))
                  .children(
                    ...keep("agent-delete", dialog, () => [
                      dialog
                        .title(h.h2.class("md-heading"))
                        .children("An agent asks to delete this document"),
                      dialog
                        .description(h.p.class("md-caption"))
                        .children(
                          `Delete “${snapshot.name ?? h.props.target.notebook}”${snapshot.path === null ? "" : ` at ${snapshot.path}`}? This cannot be undone.`,
                        ),
                      h.div
                        .class("dialog-actions")
                        .children(
                          dialog
                            .close(Button(h, { variant: "quiet" }))
                            .children("Keep it"),
                          DangerButton(h)
                            .on(
                              "click",
                              WorkspacePageMessage.ClickedConfirmAgentDelete(),
                            )
                            .children("Delete document"),
                        ),
                    ]),
                  ),
              ),
          ),
      });
    },
  );

  /**
   * Asks the person whether an agent may run cells, or scratch code, that change
   * something outside the notebook.
   */
  const AgentRun = WorkspacePageDef.fragment(
    (h, open: boolean, cells: ReadonlyArray<string>, code: string | null) => {
      const keep = Popup.keeper(h);

      return Dialog(h, {
        key: "agent-run",
        props: { open },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => WorkspacePageMessage.RequestedCloseAgentRun(),
          Settled: () => undefined,
        },
        view: (dialog) =>
          h.div.children(
            dialog
              .portal(h.div)
              ?.children(
                dialog.backdrop(h.div.class("md-dialog-backdrop")),
                dialog
                  .popup(h.div.class("md-dialog"))
                  .children(
                    ...keep("agent-run", dialog, () => [
                      dialog
                        .title(h.h2.class("md-heading"))
                        .children(
                          code === null
                            ? "An agent asks to run a manual cell"
                            : "An agent asks to run code",
                        ),
                      dialog
                        .description(h.p.class("md-caption"))
                        .children(
                          code === null
                            ? `Run ${cells.join(", ")}? ${
                                cells.length === 1 ? "It changes" : "They change"
                              } something outside the document, such as data on a server, so ${
                                cells.length === 1 ? "it runs" : "they run"
                              } only when someone asks.`
                            : "This code may change something outside the document, such as data on a server.",
                        ),
                      code !== null &&
                        h.pre.class("md-code agent-run-code").children(code),
                      h.div
                        .class("dialog-actions")
                        .children(
                          dialog
                            .close(Button(h, { variant: "quiet" }))
                            .children("Don't run"),
                          Button(h, { variant: "primary" })
                            .on("click", WorkspacePageMessage.ClickedConfirmAgentRun())
                            .children("Run"),
                        ),
                    ]),
                  ),
              ),
          ),
      });
    },
  );

  const Page = WorkspacePageDef.make({
    init: () => ({
      popup: null,
      hintDismissed: false,
      consent: null,
      runConsent: null,
      runCells: [],
      runCode: null,
      offered: null,
      host: null,
      lost: false,
      reopened: false,
      sheetHeight: sheetHeights[0],
      sheetOpened: false,
      placed: false,
      visited: null,
    }),
    onPropsChange: ({ route }, { route: previous }) =>
      openIn(route) === openIn(previous) ? undefined : WorkspacePageMessage.LeftView(),
    update: {
      SelectedCell: ($, { cell }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { cell: cell ?? undefined }).pipe(
            Command.asNoop,
          ),
        ),
      OpenedCell: ($, { index, cell, view }) => {
        const { choices, panes } = layout($.props.route, $.queries.notebook);
        if ($.reads.frame.compact) {
          return choices.includes(view)
            ? $.run(
                Router.patchSearch(
                  AppRoute,
                  $.props.route,
                  { view, cell, sheet: undefined },
                  { history: "push" },
                ).pipe(Command.asNoop),
              )
            : $.model;
        }
        // A pane that already shows the view takes the cell. Otherwise the view opens
        // beside the asking pane, or in place of another pane when the row is full.
        const shown = panes.includes(view) || !choices.includes(view);
        const replaced = panes.findLastIndex((_, at) => at !== index);
        const next = shown
          ? panes
          : panes.length < maxPanes || replaced === -1
            ? panes.toSpliced(index + 1, 0, view)
            : panes.with(replaced, view);
        return $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            { panes: next.join(","), cell },
            { history: "push" },
          ).pipe(Command.asNoop),
        );
      },
      RequestedPaneView: ($, { index, view }) => {
        const { choices, panes } = layout($.props.route, $.queries.notebook);
        if (!choices.includes(view) || panes[index] === undefined) {
          return $.model;
        }
        return $.run(setPanes($.props.route, panes.with(index, view)));
      },
      RequestedSplitPane: ($, { index }) => {
        const { choices, panes } = layout($.props.route, $.queries.notebook);
        const next = choices.find((id) => !panes.includes(id)) ?? choices[0];
        if (
          panes.length >= maxPanes ||
          panes[index] === undefined ||
          next === undefined
        ) {
          return $.model;
        }
        return $.run(setPanes($.props.route, panes.toSpliced(index + 1, 0, next)));
      },
      RequestedClosePane: ($, { index }) => {
        const panes = layout($.props.route, $.queries.notebook).panes.filter(
          (_, at) => at !== index,
        );

        return panes.length === 0 ? $.model : $.run(setPanes($.props.route, panes));
      },
      SizedPanes: ($, { shares }) => $.send(Frame, FrameMessage.SizedPanes({ shares })),
      PickedView: ($, { view }) => {
        const { route } = $.props;
        const { current, sheet } = layout(route, $.queries.notebook);
        if (view === sheet || (view === current && sheet !== null)) {
          return $.evolve({ sheetOpened: false }).run(
            closeSheet(route, $.model.sheetOpened),
          );
        }
        if (view === current) {
          return $.model;
        }
        const over = views.find(({ id }) => id === view)?.width === "compact";
        return $.evolve({ sheetHeight: sheetHeights[0], sheetOpened: over }).run(
          Router.patchSearch(AppRoute, route, over ? { sheet: view } : { view }, {
            history: "push",
          }).pipe(Command.asNoop),
        );
      },
      RequestedCloseSheet: ($) =>
        $.evolve({ sheetOpened: false }).run(
          closeSheet($.props.route, $.model.sheetOpened),
        ),
      RequestedPlace: ($, { view, place }) => {
        const { route } = $.props;
        if (place === null) {
          return $.evolve({ placed: false }).run(
            $.model.placed
              ? Router.Back.make({}).pipe(Command.asNoop)
              : Router.patchSearch(AppRoute, route, { at: undefined }).pipe(
                  Command.asNoop,
                ),
          );
        }
        // On a phone a place covers the view, so Back returns from it. A wide window
        // shows both, and the place follows the person as the selection does.
        const further = placeIn(route, view) !== undefined;
        const push = $.reads.frame.compact && !further;
        return $.evolve({ placed: push || (further && $.model.placed) }).run(
          Router.patchSearch(
            AppRoute,
            route,
            { at: placeAt(view, place) },
            { history: push ? "push" : "replace" },
          ).pipe(Command.asNoop),
        );
      },
      LeftView: ($) => $.evolve({ placed: false }),
      SnappedSheet: ($, { snapPoint }) => $.evolve({ sheetHeight: snapPoint }),
      RequestedOpenHostSelect: ($) => $.evolve({ popup: "host" }),
      RequestedCloseHostSelect: ($) => $.evolve({ popup: null }),
      PickedHostSelectChoice: ($, { host }) => {
        const catalog = $.queries.catalogs.get({ host });
        const first =
          catalog._tag === "Some" && AsyncResult.isSuccess(catalog.value.result)
            ? catalog.value.result.value.notebooks[0]
            : undefined;

        return first === undefined || host === $.props.target.host
          ? $.evolve({ popup: null })
          : $.evolve({ popup: null }).run(go($.props.route, host, first.id));
      },
      RequestedOpenNotebookSelect: ($) => $.evolve({ popup: "notebook" }),
      RequestedCloseNotebookSelect: ($) => $.evolve({ popup: null }),
      PickedNotebookSelectChoice: ($, { notebook }) => {
        const [host, id] = notebook.split("\u0000");

        return host === undefined || id === undefined
          ? $.evolve({ popup: null })
          : $.evolve({ popup: null }).run(go($.props.route, host, id));
      },
      RequestedOpenRuntimeMenu: ($) => $.evolve({ popup: "runtime" }),
      RequestedCloseRuntimeMenu: ($) => $.evolve({ popup: null }),
      PickedRuntimeAction: ($, { action }) => {
        const choice = runtimeActions.find((entry) => entry.value === action);
        const notebook = Notebook.ready($.queries.notebook);

        if (
          choice === undefined ||
          notebook === undefined ||
          !View.permits(notebook, choice.operation)
        ) {
          return $.evolve({ popup: null });
        }
        const step = $.evolve({ popup: null }).run(
          Notebook.Control.make({
            target: $.props.target,
            action: choice.value,
          }).pipe(
            Command.match({
              onSuccess: () =>
                WorkspacePageMessage.SucceededControl({ action: choice.value }),
              onFailure: failed,
            }),
          ),
        );
        // A run that has not reached the host yet stays out of the next page.
        return choice.value === "start"
          ? step
          : step.send(
              Sent.Sent,
              Sent.SentMessage.StoppedRuntime({ target: $.props.target }),
            );
      },
      ClickedRunStale: ($) => {
        const live = Notebook.ready($.queries.notebook);
        const stale = live === undefined ? [] : Snapshot.stale(live);

        return stale.length === 0 || live === undefined || !Snapshot.canRun(live)
          ? $.model
          : $.send(
              Sent.Sent,
              Sent.SentMessage.AskedRun({
                target: $.props.target,
                label: stale.map(({ label }) => label).join(", "),
                cells: stale.map((cell) => ({ id: cell.id, etag: cell.etag })),
              }),
            );
      },
      ClickedNudge: ($, { cell, name, direction }) => {
        const live = Notebook.ready($.queries.notebook);
        const found = live === undefined ? undefined : Snapshot.cell(live, cell);
        const parameter = found?.parameters.find(
          (candidate) => candidate.name === name,
        );

        if (
          live === undefined ||
          !View.permits(live, "notebook.edit") ||
          found === undefined ||
          found.code === null ||
          parameter === undefined ||
          parameter.literal.kind !== "number"
        ) {
          return $.model;
        }
        const { literal } = parameter;
        const { value: from, ready } = hinted($.reads.sent, $.props.target, found, {
          ...parameter,
          literal,
        });
        if (!ready) {
          return $.model;
        }
        const value = Snapshot.step({ ...literal, value: from }, direction);
        const code = Snapshot.withParameter(found.code, parameter, value);

        return code === undefined
          ? $.model
          : $.send(
              Sent.Sent,
              Sent.SentMessage.ChangedValue({
                target: $.props.target,
                place: placeOf(found, parameter),
                label: parameter.name,
                value,
                whole: { code, name: found.name, config: found.config },
                seen: { name: found.etag, version: found.version },
                run: Snapshot.runsOnEdit(found) && Snapshot.canRun(live),
                save: View.permits(live, "notebook.save"),
              }),
            );
      },
      ClickedDismissHint: ($) => $.evolve({ hintDismissed: true }),
      ClickedSave: ($) => {
        const notebook = Notebook.ready($.queries.notebook);
        if (notebook === undefined || !View.permits(notebook, "notebook.save")) {
          return $.model;
        }

        const document = notebook.document;
        return document === null || document.saved
          ? $.model
          : $.run(save($.props.target, document.etag, true));
      },
      SucceededSave: ($) => $.model,
      SucceededControl: ($) => $.model,
      FailedSave: ($, { etag, error, asked }) =>
        !asked && overtaken(error)
          ? $.model
          : $.send(SaveDecisionProvider, decide($.props.target, etag, error)),
      FailedOperation: ($, { error }) => $.send(ToastProvider, notice(failure(error))),
      AgentAsked: ($, { asked: { id, question } }) => {
        const { route, target } = $.props;
        const live = Notebook.ready($.queries.notebook);
        const { choices, panes, current } = layout(route, $.queries.notebook);
        const { compact } = $.reads.frame;
        const report = (
          cell: string | null,
          shown: ReadonlyArray<string>,
          framed: ReadonlyArray<string>,
          // The one view a compact window shows.
          view: string,
        ) =>
          Report.ReportWorkspace.make({
            id,
            workspace: compact
              ? { ...target, cell, panes: shown, view }
              : { ...target, cell, panes: shown },
            route: question._tag === "Show" ? route : null,
            canvas: (compact ? [view] : shown).includes(Registry.canvas.id),
            framed,
            table:
              live?.cells.find((each) => each.id === cell)?.output?.relation ?? null,
          }).pipe(Command.asNoop);

        switch (question._tag) {
          case "Delete":
            // One dialog asks at a time, so a newer request declines the one it replaces.
            return $.evolve({ consent: id }).run(
              ...($.model.consent === null
                ? []
                : [
                    Bridge.AnswerAgent.make({
                      id: $.model.consent,
                      answer: { _tag: "Declined" },
                    }).pipe(Command.asNoop),
                  ]),
            );
          case "Save":
            return $.send(
              SaveDecisionProvider,
              decide(target, live?.document?.etag ?? "*", saveFailure(question), id),
            );
          case "Run":
          case "Execute": {
            // Without the notebook, the page cannot tell a manual cell, so it declines.
            if (live === undefined) {
              return $.run(answerRun(id, false));
            }
            // A cell the page does not know may be manual, so the person decides.
            const asked =
              question._tag === "Execute"
                ? mayWrite(live, question.code)
                  ? [question.code]
                  : []
                : question.cells.flatMap((reference) => {
                    const found = Bridge.cellOf(live, reference);
                    return found === undefined
                      ? [reference]
                      : found.manual
                        ? [found.label]
                        : [];
                  });
            return asked.length === 0
              ? $.run(answerRun(id, true))
              : $.evolve({
                  runConsent: id,
                  runCells: question._tag === "Run" ? asked : [],
                  runCode: question._tag === "Execute" ? question.code : null,
                }).run(
                  ...($.model.runConsent === null
                    ? []
                    : [answerRun($.model.runConsent, false)]),
                );
          }
          case "Read":
            return $.run(report(route.search.cell ?? null, panes, [], current));
          case "Show": {
            const named = (reference: string) =>
              live === undefined ? undefined : Bridge.cellOf(live, reference)?.id;
            const cell =
              question.cell === undefined
                ? (route.search.cell ?? null)
                : (named(question.cell) ?? route.search.cell ?? null);
            const asked = (question.panes ?? []).filter((view) =>
              choices.includes(view),
            );
            const shown = asked.length > 0 ? asked.slice(0, maxPanes) : panes;
            const framed = (question.cells ?? []).flatMap((reference) =>
              Option.toArray(Option.fromNullishOr(named(reference))),
            );
            // An agent that asks for the canvas's cells means the canvas.
            const view =
              framed.length > 0 && shown.includes(Registry.canvas.id)
                ? Registry.canvas.id
                : (asked[0] ?? current);
            return $.run(report(cell, shown, framed, view));
          }
          case "Withdrawn":
            return $.model.consent === id
              ? $.evolve({ consent: null }).send(SaveDecisionProvider, withdraw(id))
              : $.model.runConsent === id
                ? $.evolve({ runConsent: null })
                : $.send(SaveDecisionProvider, withdraw(id));
        }
      },
      ChangedOperations: ($) => {
        const result = $.queries.notebook;
        const live = Notebook.ready(result);
        const operations =
          live === undefined
            ? AsyncResult.isFailure(result)
              ? []
              : undefined
            : [...live.operations].sort();
        const route = Bridge.workspaceRoute($.props.target);
        const offered =
          operations === undefined ? null : `${route} ${operations.join(" ")}`;
        const offering =
          operations === undefined || offered === $.model.offered
            ? $
            : $.evolve({ offered }).run(
                Bridge.OfferTools.make({ route, operations }).pipe(Command.asNoop),
              );
        const opening =
          live === undefined || $.model.reopened
            ? offering
            : offering.evolve({ reopened: true }).send(
                Drafts,
                DraftsMessage.ReopenedNotebook({
                  target: $.props.target,
                  cells: seenOf(live),
                }),
              );
        // The host's name and the document arrive in either order.
        const { host, visited } = $.model;
        const visit =
          live === undefined || host === null
            ? null
            : visitOf($.props.target, host, live);
        // A document that gets another name while it is open is remembered under it.
        const visiting =
          visit === null || Visits.isCurrent(visited, visit)
            ? opening
            : opening.evolve({ visited: visit }).run(Visits.KeepVisit.make({ visit }));
        const lost =
          AsyncResult.isSuccess(result) && result.value.connection !== "connected";
        return lost === $.model.lost
          ? visiting.evolve({})
          : visiting.evolve({ lost }).emit(WorkspaceEvents.ChangedStream({ lost }));
      },
      ListedHosts: ($) => {
        const { hosts } = $.queries;
        const host = AsyncResult.isSuccess(hosts)
          ? hosts.value.find(({ id }) => id === $.props.target.host)
          : undefined;
        if (host === undefined) {
          return $.model;
        }
        const live = Notebook.ready($.queries.notebook);
        if (live === undefined) {
          return $.evolve({ host });
        }
        const visit = visitOf($.props.target, host, live);
        return Visits.isCurrent($.model.visited, visit)
          ? $.evolve({ host })
          : $.evolve({ host, visited: visit }).run(Visits.KeepVisit.make({ visit }));
      },
      AgentDeletedNotebook: ($) =>
        $.run(Router.replace(AppRoute, AppRoute.Launcher()).pipe(Command.asNoop)),
      ClickedConfirmAgentDelete: ($) =>
        $.model.consent === null
          ? $.model
          : $.evolve({ consent: null }).run(
              Bridge.AnswerAgent.make({
                id: $.model.consent,
                answer: { _tag: "Confirmed", result: null },
              }).pipe(Command.asNoop),
            ),
      RequestedCloseAgentDelete: ($) =>
        $.model.consent === null
          ? $.model
          : $.evolve({ consent: null }).run(
              Bridge.AnswerAgent.make({
                id: $.model.consent,
                answer: { _tag: "Declined" },
              }).pipe(Command.asNoop),
            ),
      ClickedConfirmAgentRun: ($) =>
        $.model.runConsent === null
          ? $.model
          : $.evolve({ runConsent: null }).run(
              Bridge.AnswerAgent.make({
                id: $.model.runConsent,
                answer: { _tag: "Confirmed", result: null },
              }).pipe(Command.asNoop),
            ),
      RequestedCloseAgentRun: ($) =>
        $.model.runConsent === null
          ? $.model
          : $.evolve({ runConsent: null }).run(
              Bridge.AnswerAgent.make({
                id: $.model.runConsent,
                answer: { _tag: "Declined" },
              }).pipe(Command.asNoop),
            ),
    },
    subscriptions: ({ props }) => [
      Agent.workspace<WorkspacePageMessage>(props.target, {
        asked: (asked) => WorkspacePageMessage.AgentAsked({ asked }),
        deleted: () => WorkspacePageMessage.AgentDeletedNotebook(),
      }),
    ],
    head: ({ queries }) => [
      Head.title(
        AsyncResult.isSuccess(queries.notebook)
          ? (queries.notebook.value.name ?? "Document")
          : "Document",
      ),
    ],
    view: (h, model) => {
      const keep = Popup.keeper(h);
      const { route, target } = h.props;
      const result = h.queries.notebook;
      const snapshot = snapshotOf(result);
      // Hosts whose catalog can't be read, such as a stale discovery record, can't be
      // switched to, so the switchers leave them out.
      const listed = AsyncResult.isSuccess(h.queries.hosts)
        ? h.queries.hosts.value
        : [];
      const hosts = (
        model.host === null || listed.some(({ id }) => id === target.host)
          ? listed
          : [model.host, ...listed]
      ).filter((host) => {
        const entry = h.queries.catalogs.get({ host: host.id });

        return (
          host.id === target.host ||
          (entry._tag === "Some" && AsyncResult.isSuccess(entry.value.result))
        );
      });
      const { choices, panes, capabilities, current, sheet } = layout(route, result);
      const { compact, landscape } = h.reads.frame;
      const shares =
        h.reads.frame.shares?.length === panes.length ? h.reads.frame.shares : null;
      // The notebook and Inputs panes edit source parameters themselves.
      const showsSourceParameters = [Registry.notebook.id, Registry.inputs.id].some(
        (id) => panes.includes(id) && choices.includes(id),
      );
      const selected = route.search.cell ?? null;
      const live = Notebook.ready(result);
      const hostCatalog = h.queries.catalogs.get({ host: target.host });
      const catalog =
        hostCatalog._tag === "Some" && AsyncResult.isSuccess(hostCatalog.value.result)
          ? hostCatalog.value.result.value
          : undefined;
      const notebook = catalog?.notebooks.find(({ id }) => id === target.notebook);
      const stale = Snapshot.stale(snapshot);
      const featured = Snapshot.featured(snapshot);
      const hint =
        featured === undefined
          ? undefined
          : hinted(h.reads.sent, target, featured.cell, featured.parameter);
      const editable = View.permits(snapshot, "notebook.edit");
      const canSave = View.permits(snapshot, "notebook.save");
      const counts = {
        cells: snapshot.cells.length,
        outdated: snapshot.cells.filter((cell) => cell.status === "outdated").length,
        running: snapshot.cells.filter(
          (cell) => cell.status === "running" || cell.status === "queued",
        ).length,
      };
      const identity =
        Sent.isRunning(h.reads.sent, h.props.target) || h.isRunning(Notebook.Edit);

      // A runtime ends with the process that served it.
      const present = h.props.away ? { ...snapshot, runtime: null } : snapshot;
      const ended = AsyncResult.isFailure(result)
        ? Notebook.stopped(result).reason === "removed"
          ? "No longer on its host"
          : "Lost the document's stream"
        : null;
      const canRun = View.permits(snapshot, "runtime.run");
      const runBlocked =
        stale.length === 0 ||
        live === undefined ||
        Sent.isRunning(h.reads.sent, target) ||
        !Snapshot.canRun(snapshot);
      const never = snapshot.cells.every((cell) => cell.status === "unexecuted");
      const documentMenu = NotebookMenu(h, {
        key: target.notebook,
        props: {
          host: target.host,
          projects: catalog === undefined ? [] : Host.creatable(catalog),
          operations: catalog?.operations ?? [],
          panes: route.search.panes,
          inWorkspace: true,
          runtime: compact
            ? {
                runtime: present.runtime,
                actions: runtimeChoices(present, live !== undefined),
              }
            : undefined,
          notebook:
            notebook === undefined || live === undefined
              ? undefined
              : {
                  ...notebook,
                  name: live.name ?? notebook.name,
                  path: live.path,
                  operations: notebook.operations.filter((operation) =>
                    live.operations.includes(operation),
                  ),
                  sourceVisible:
                    live.document !== null &&
                    live.cells.every((cell) => cell.code !== null),
                },
        },
        onEmit: {
          PickedRuntimeAction: ({ action }) =>
            WorkspacePageMessage.PickedRuntimeAction({ action }),
        },
      });
      const homeLink = h.a.class("app-home").attrs({
        href: AppRoute.print(AppRoute.Launcher()),
        "aria-label": "All hosts",
      });
      const pane = (view: string, index: number, bare: boolean) =>
        PaneOf(h, {
          key: bare ? `only:${view}` : `${index}`,
          props: {
            view,
            host: target.host,
            notebook: target.notebook,
            selected,
            place: placeIn(route, view),
            choices,
            capabilities,
            canSplit: choices.length > 0 && panes.length < maxPanes,
            canClose: panes.length > 1,
            bare,
          },
          onEmit: {
            RequestedView: ({ view: next }) =>
              WorkspacePageMessage.RequestedPaneView({ index, view: next }),
            RequestedSplit: () => WorkspacePageMessage.RequestedSplitPane({ index }),
            RequestedClose: () => WorkspacePageMessage.RequestedClosePane({ index }),
            Selected: ({ cell }) => WorkspacePageMessage.SelectedCell({ cell }),
            Opened: ({ cell, view: next }) =>
              WorkspacePageMessage.OpenedCell({ index, cell, view: next }),
            Placed: ({ place }) => WorkspacePageMessage.RequestedPlace({ view, place }),
          },
        });
      const endedNotice = AsyncResult.isFailure(result)
        ? h.div
            .class("ws-ended")
            .children(
              h.p.class("view-empty").children(Notebook.stopped(result).message),
              KeptDrafts(h, { props: { address: target } }),
            )
        : null;
      const closedTabs =
        live !== undefined &&
        KeptDrafts(h, {
          key: "closed-tabs",
          props: { address: target, open: { target, cells: seenOf(live) } },
        });
      const dialogs = [
        AgentDelete(h, model.consent !== null, snapshot),
        AgentRun(h, model.runConsent !== null, model.runCells, model.runCode),
      ];

      if (compact) {
        const document = snapshot.document;
        const savable = canSave && document?.saved === false;
        const [tone, text] = compactState({
          away: h.props.away,
          snapshot,
          ended,
          saving: h.isRunning(Notebook.Save),
          savable,
          running: counts.running,
          sending: identity,
        });
        const interruptible =
          counts.running > 0 &&
          runtimeChoices(present, live !== undefined).some(
            ({ value, disabled }) => value === "interrupt" && !disabled,
          );
        const over = views.find(({ id }) => id === sheet);

        return h.div
          .class("workspace")
          .attrs({
            "data-compact": "",
            "data-landscape": landscape ? "" : undefined,
            "data-sheet":
              over === undefined
                ? undefined
                : model.sheetHeight === 1
                  ? "full"
                  : "half",
          })
          .onMount(SlideBars())
          .children(
            h.header.class("ws-bar").children(
              homeLink.children(Brand.Mark(h, { size: 24 })),
              h.div
                .class("ws-title")
                .children(
                  NotebookSwitcher(h, model, hosts, snapshot),
                  h.p
                    .class("ws-state")
                    .attrs({ role: "status", "data-tone": tone })
                    .children(Dot(h, tone), h.span.children(text)),
                ),
              savable &&
                h.button
                  .class("md-icon-button ws-save")
                  .attrs({ type: "button", "aria-label": "Save" })
                  .disabled(h.isRunning(Notebook.Save) || live === undefined)
                  .on("click", WorkspacePageMessage.ClickedSave())
                  .children(Icon(h, "save", 20)),
              interruptible
                ? IconButton(h, { label: "Interrupt", icon: "stop" })
                    .class("ws-interrupt")
                    .on(
                      "click",
                      WorkspacePageMessage.PickedRuntimeAction({ action: "interrupt" }),
                    )
                : canRun &&
                    Button(h, { variant: stale.length > 0 ? "primary" : "quiet" })
                      .class("run-stale")
                      .attrs({
                        "data-stale": stale.length > 0 ? "" : undefined,
                        "aria-label": `${never ? "Run document" : "Run stale"} ${stale.length}`,
                      })
                      .disabled(runBlocked)
                      .on("click", WorkspacePageMessage.ClickedRunStale())
                      .children(
                        Icon(h, "play", 14),
                        stale.length > 0 && "Run",
                        stale.length > 0 &&
                          h.span
                            .class("run-stale-count")
                            .children(String(stale.length)),
                      ),
              documentMenu,
            ),
            closedTabs,
            endedNotice ??
              h.div
                .key("panes")
                .class("ws-panes")
                .children(
                  pane(current, Math.max(0, panes.indexOf(current)), true),
                  Drawer(h, {
                    key: "sheet",
                    props: {
                      open: over !== undefined,
                      modal: false,
                      topLayer: false,
                      disablePointerDismissal: true,
                      swipeDirection: landscape ? "right" : "down",
                      snapPoints: landscape ? [] : sheetHeights,
                      snapPoint: landscape ? null : model.sheetHeight,
                    },
                    onEmit: {
                      RequestedOpen: () => undefined,
                      RequestedClose: () => WorkspacePageMessage.RequestedCloseSheet(),
                      Settled: () => undefined,
                      Snapped: ({ snapPoint }) =>
                        WorkspacePageMessage.SnappedSheet({ snapPoint }),
                    },
                    view: (drawer) =>
                      h.div.class("view-sheet-anchor").children(
                        drawer.portal(h.div)?.children(
                          drawer.viewport(h.div.class("view-sheet-viewport")).children(
                            drawer.popup(h.div.class("view-sheet")).children(
                              ...keep("sheet", drawer, () => [
                                h.div
                                  .class("view-sheet-head")
                                  .children(
                                    !landscape &&
                                      drawer
                                        .snapTrigger(h.button.class("view-sheet-grip"))
                                        .attr(
                                          "aria-label",
                                          model.sheetHeight === 1
                                            ? "Show half of the sheet"
                                            : "Show the whole sheet",
                                        ),
                                    drawer
                                      .title(h.h2.class("view-sheet-title"))
                                      .children(over?.title ?? ""),
                                    drawer
                                      .close(
                                        h.button
                                          .class("md-icon-button")
                                          .attr("aria-label", "Close"),
                                      )
                                      .children(Icon(h, "close", 18)),
                                  ),
                                // A mouse selects and drags in the view.
                                drawer
                                  .content(h.div.class("view-sheet-content"))
                                  .children(
                                    over !== undefined && pane(over.id, 0, true),
                                  ),
                              ]),
                            ),
                          ),
                        ),
                      ),
                  }),
                ),
            endedNotice === null &&
              ViewBar(h, {
                key: "views",
                props: {
                  views: infos.filter(({ id }) => choices.includes(id)),
                  open: panes,
                  current,
                  sheet,
                  asking:
                    snapshot.prompts.length > 0 &&
                    ![current, sheet].includes(Registry.inputs.id)
                      ? Registry.inputs.id
                      : null,
                },
                onEmit: {
                  Picked: ({ view }) => WorkspacePageMessage.PickedView({ view }),
                },
              }),
            ...dialogs,
          );
      }

      return h.div.class("workspace").children(
        h.header.class("ws-bar").children(
          h.nav
            .class("ws-crumbs")
            .attr("aria-label", "Document")
            .children(
              homeLink.children(Brand.Mark(h)),
              h.span.class("crumb-sep").attr("aria-hidden", "true").children("/"),
              HostSwitcher(h, model, hosts),
              h.span.class("crumb-sep").attr("aria-hidden", "true").children("/"),
              NotebookSwitcher(h, model, hosts, snapshot),
              h.p
                .class("ws-status")
                .attr("role", "status")
                .children(
                  Dot(
                    h,
                    AsyncResult.isFailure(result)
                      ? "failed"
                      : snapshot.phase === "live"
                        ? "current"
                        : h.props.away
                          ? "outdated"
                          : "queued",
                  ),
                  h.span
                    .class("ws-status-text")
                    .children(
                      ended !== null
                        ? ended
                        : snapshot.phase === "live"
                          ? `Live · ${counts.cells} ${counts.cells === 1 ? "cell" : "cells"}`
                          : h.props.away
                            ? route._tag === "SavedWorkspace"
                              ? "Host stopped, waiting for it to start again"
                              : "Host stopped"
                            : snapshot.phase === "snapshot"
                              ? "Connecting…"
                              : snapshot.connection === "connected"
                                ? "Catching up…"
                                : "Reconnecting…",
                    ),
                  counts.outdated > 0 &&
                    h.span
                      .class("ws-status-outdated")
                      .children(`${counts.outdated} outdated`),
                  counts.running > 0 &&
                    h.span
                      .class("ws-status-running")
                      .children(`${counts.running} running`),
                  identity && h.span.class("ws-status-sending").children("sending…"),
                ),
            ),
          h.div.class("ws-controls").children(
            snapshot.custom.length > 0 && Ticker(h, snapshot.custom),
            Presence(
              h,
              snapshot.attachments,
              AsyncResult.isSuccess(h.queries.identity)
                ? h.queries.identity.value
                : null,
            ),
            snapshot.document !== null &&
              (editable || canSave) &&
              SaveState(h, snapshot.document, canSave, live !== undefined),
            documentMenu,
            RuntimeMenu(h, model, present, live !== undefined),
            canRun &&
              Button(h, { variant: stale.length > 0 ? "primary" : "quiet" })
                .class("run-stale")
                .attr("data-stale", stale.length > 0 ? "" : undefined)
                .disabled(runBlocked)
                .on("click", WorkspacePageMessage.ClickedRunStale())
                .children(
                  Icon(h, "play", 13),
                  never ? "Run document" : "Run stale",
                  h.span.class("run-stale-count").children(String(stale.length)),
                ),
          ),
        ),
        !model.hintDismissed &&
          snapshot.phase !== "snapshot" &&
          editable &&
          !showsSourceParameters &&
          featured !== undefined &&
          hint !== undefined &&
          Hint(h, featured.cell, featured.parameter, {
            value: hint.value,
            blocked: live === undefined || !hint.ready,
          }),
        closedTabs,
        endedNotice ??
          h.div
            .key("panes")
            .class("ws-panes")
            .attr("data-count", String(panes.length))
            .style({ "--panes": shares === null ? undefined : columns(shares) })
            .children(
              panes.flatMap((view, index) => [
                index > 0 &&
                  PaneDivider(h, {
                    key: `after-${index - 1}`,
                    props: {
                      index: index - 1,
                      between: [titleOf(panes[index - 1]), titleOf(view)],
                      shares,
                    },
                    onEmit: {
                      Sized: (sized) =>
                        WorkspacePageMessage.SizedPanes({ shares: sized.shares }),
                    },
                  }),
                pane(view, index, false),
              ]),
            ),
        ...dialogs,
      );
    },
  });

  // The page and its panes send failed saves to one provider, which asks how to
  // finish them in one dialog.
  return Html.component({
    name: "Workspace",
    props: WorkspaceProps,
    model: Schema.Null,
    message: WorkspaceEvents,
    events: WorkspaceEvents,
  }).make({
    init: () => null,
    update: ($, message) => $.emit(message),
    view: (h) =>
      Page(h, {
        props: h.props,
        onEmit: { ChangedStream: WorkspaceEvents.ChangedStream },
      }),
  });
};
