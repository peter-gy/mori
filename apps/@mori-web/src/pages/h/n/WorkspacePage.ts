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
 * @module
 */
import { Command, Head, Router, UiSchema } from "effect/ui";
import { Dialog, Menu, Select, ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Dot, EngineMark, Icon, Logo, Wordmark } from "@mori/design";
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
import { NotebookMenu } from "../../../components/NotebookMenu.ts";
import { failure, notice } from "../../../components/Notice.ts";
import * as Pane from "../../../components/Pane.ts";
import {
  SaveDecisionDialog,
  SaveDecisionProvider,
  decide,
  overtaken,
  withdraw,
} from "../../../components/SaveDecision.ts";
import { Presence, RuntimeBadge } from "../../../components/Status.ts";
import { AppRoute, WorkspaceRoute, workspace } from "../../../routes.ts";
import { Drafts, DraftsMessage } from "../../../views/notebook/Drafts.ts";
import { KeptDrafts } from "../../../views/notebook/KeptDrafts.ts";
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
  SucceededEditNudge: { cell: Schema.String, accepted: Notebook.Accepted },
  SucceededRun: { run: Schema.String },
  SucceededSave: { etag: Schema.String },
  SucceededControl: { action: Schema.String },
  FailedSave: {
    etag: Schema.String,
    error: Notebook.OperationFailed,
    /** Whether the person asked for the save, or it followed an edit. */
    asked: Schema.Boolean,
  },
  FailedEditNudge: { error: Notebook.OperationFailed },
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

const Popup = Schema.Literals(["host", "notebook", "runtime"]);

/** A nudge from the hint: its cell, and the cell's version once the host took the edit. */
const Nudge = Schema.Struct({
  cell: Schema.String,
  version: Schema.NullOr(Schema.Number),
});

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
  Router.push(AppRoute, workspace(host, notebook, route.search.panes)).pipe(
    Command.asNoop,
  );

/** Builds the workspace page around the views its panes offer. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) => {
  const PaneOf = Pane.make(views);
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
      popup: Schema.NullOr(Popup),
      hintDismissed: Schema.Boolean,
      /** The hint's nudge until its run is sent and the stream shows its edit. */
      nudge: Schema.NullOr(Nudge),
      /** The agent's question that waits for the person to allow deleting the notebook. */
      consent: Schema.NullOr(Schema.Number),
      /** The agent's question that waits for the person to allow running manual cells. */
      runConsent: Schema.NullOr(Schema.Number),
      /** The manual cells the latest such question names, kept while its dialog closes. */
      runCells: Schema.Array(Schema.String),
      /** The scratch code the latest such question asks to run, or null. */
      runCode: Schema.NullOr(Schema.String),
      /** The route and operations the agent's tools were last offered. */
      offered: Schema.NullOr(Schema.String),
      /** The notebook's host as last listed, which names it while it is stopped. */
      host: Schema.NullOr(Gateway.HostSummary),
      /** Whether the stream was lost when the page last reported it. */
      lost: Schema.Boolean,
      /** Whether drafts from before the host restarted were given to the cells. */
      reopened: Schema.Boolean,
    }),
    message: WorkspacePageMessage,
    events: WorkspaceEvents,
    // A nudge and an agent's questions end with the visit, and the page reports its
    // stream and its operations anew.
    restore: (model) => ({
      ...model,
      popup: null,
      nudge: null,
      consent: null,
      runConsent: null,
      offered: null,
      lost: false,
      reopened: false,
    }),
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

  /**
   * Whether a nudge of `cell` must wait for the last one: its edit is still on the way,
   * or the stream doesn't show it yet, so the literal on screen is old.
   */
  const nudging = (nudge: typeof Nudge.Type | null, cell: Snapshot.Cell) =>
    nudge !== null &&
    nudge.cell === cell.id &&
    (nudge.version === null || cell.version < nudge.version);

  const HostSwitcher = WorkspacePageDef.fragment(
    (
      h,
      model: typeof WorkspacePageDef.model.Type,
      hosts: ReadonlyArray<Gateway.HostSummary>,
    ) => {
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
                    model.popup === "host" &&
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
      const { host, notebook } = h.props.target;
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
            : [...items, { value, label: snapshot.name ?? notebook }],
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
                  .attr("aria-label", `Document: ${snapshot.name ?? notebook}`),
              )
              .children(
                NotebookLogo(h, snapshot),
                select.value(h.span.class("crumb-value")),
                Icon(h, "chevron-down", 13),
              ),
            select.positioner(h.div.class("md-positioner")).children(
              select.popup(h.div.class("md-popup notebook-popup")).children(
                model.popup === "notebook" &&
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
      const runtime = snapshot.runtime;
      const live = runtime !== null && runtime.status !== "ended";
      // Interrupt also stops work without a run, such as a cell's background thread,
      // so it is offered whenever the runtime is ready.
      const enabled = {
        start: !live,
        interrupt: runtime?.status === "ready",
        restart: live,
        stop: live,
      };
      const actions = runtimeActions.filter((action) =>
        View.permits(snapshot, action.operation),
      );
      const items = actions.map((action) => ({
        value: action.value,
        label: action.label,
        disabled: !ready || !enabled[action.value],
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
                runtime !== null &&
                  runtime.message !== null &&
                  h.p.class("runtime-message md-caption").children(runtime.message),
                actions.map((action) =>
                  menu
                    .item({ element: h.div.class("md-option"), value: action.value })
                    .children(
                      Icon(h, action.icon),
                      h.span.class("md-option-text").children(action.label),
                    ),
                ),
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
    (h, cell: Snapshot.Cell, parameter: Snapshot.NumberParameter, blocked: boolean) =>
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
            h.code.class("nudge-value").children(String(parameter.literal.value)),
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
    (h, open: boolean, snapshot: Snapshot.Snapshot) =>
      Dialog(h, {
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
                          .on("click", WorkspacePageMessage.ClickedConfirmAgentDelete())
                          .children("Delete document"),
                      ),
                  ),
              ),
          ),
      }),
  );

  /**
   * Asks the person whether an agent may run cells, or scratch code, that change
   * something outside the notebook.
   */
  const AgentRun = WorkspacePageDef.fragment(
    (h, open: boolean, cells: ReadonlyArray<string>, code: string | null) =>
      Dialog(h, {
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
                  ),
              ),
          ),
      }),
  );

  const Page = WorkspacePageDef.make({
    init: () => ({
      popup: null,
      hintDismissed: false,
      nudge: null,
      consent: null,
      runConsent: null,
      runCells: [],
      runCode: null,
      offered: null,
      host: null,
      lost: false,
      reopened: false,
    }),
    update: {
      SelectedCell: ($, { cell }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { cell: cell ?? undefined }).pipe(
            Command.asNoop,
          ),
        ),
      OpenedCell: ($, { index, cell, view }) => {
        const { choices, panes } = layout($.props.route, $.queries.notebook);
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

        return choice === undefined ||
          notebook === undefined ||
          !View.permits(notebook, choice.operation)
          ? $.evolve({ popup: null })
          : $.evolve({ popup: null }).run(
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
      },
      ClickedRunStale: ($) => {
        const live = Notebook.ready($.queries.notebook);
        const stale = live === undefined ? [] : Snapshot.stale(live);

        return stale.length === 0 || live === undefined || !Snapshot.canRun(live)
          ? $.model
          : $.run(
              Notebook.Run.make({
                target: $.props.target,
                cells: stale.map((cell) => ({ id: cell.id, etag: cell.etag })),
              }).pipe(
                Command.match({
                  onSuccess: (run) => WorkspacePageMessage.SucceededRun({ run }),
                  onFailure: failed,
                }),
              ),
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
          parameter.literal.kind !== "number" ||
          nudging($.model.nudge, found)
        ) {
          return $.model;
        }
        const value = Snapshot.step(parameter.literal, direction);

        if (Snapshot.withParameter(found.code, parameter, value) === undefined) {
          return $.model;
        }

        return $.evolve({ nudge: { cell, version: null } }).run(
          Notebook.Edit.make({
            target: $.props.target,
            read: Snapshot.read(live),
            changes: [{ kind: "set_parameter", cell, name: parameter.name, value }],
          }).pipe(
            Command.match({
              onSuccess: (accepted) =>
                WorkspacePageMessage.SucceededEditNudge({ cell, accepted }),
              onFailure: (error) => WorkspacePageMessage.FailedEditNudge({ error }),
            }),
          ),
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
      SucceededEditNudge: ($, { cell, accepted }) => {
        const revision = Notebook.revisionOf(accepted, cell);
        const live = Notebook.ready($.queries.notebook);
        const found = live === undefined ? undefined : Snapshot.cell(live, cell);
        const saving =
          live !== undefined && View.permits(live, "notebook.save")
            ? [save($.props.target, accepted.document, false)]
            : [];

        if (
          revision === undefined ||
          live === undefined ||
          found === undefined ||
          !Snapshot.runsOnEdit(found) ||
          !Snapshot.canRun(live)
        ) {
          return $.evolve({
            nudge: revision === undefined ? null : { cell, version: revision.version },
          }).run(...saving);
        }

        return $.evolve({ nudge: { cell, version: revision.version } }).run(
          Notebook.Run.make({
            target: $.props.target,
            cells: [{ id: cell, etag: revision.etag }],
          }).pipe(
            Command.match({
              onSuccess: (run) => WorkspacePageMessage.SucceededRun({ run }),
              onFailure: failed,
            }),
          ),
          ...saving,
        );
      },
      SucceededRun: ($) => $.model,
      SucceededSave: ($) => $.model,
      SucceededControl: ($) => $.model,
      FailedSave: ($, { etag, error, asked }) =>
        !asked && overtaken(error)
          ? $.model
          : $.send(SaveDecisionProvider, decide($.props.target, etag, error)),
      FailedEditNudge: ($, { error }) =>
        $.evolve({ nudge: null }).send(ToastProvider, notice(failure(error))),
      FailedOperation: ($, { error }) => $.send(ToastProvider, notice(failure(error))),
      AgentAsked: ($, { asked: { id, question } }) => {
        const { route, target } = $.props;
        const live = Notebook.ready($.queries.notebook);
        const { choices, panes } = layout(route, $.queries.notebook);
        const report = (
          cell: string | null,
          shown: ReadonlyArray<string>,
          framed: ReadonlyArray<string>,
        ) =>
          Bridge.ReportWorkspace.make({
            id,
            workspace: { ...target, cell, panes: shown },
            route: question._tag === "Show" ? route : null,
            canvas: shown.includes(Registry.canvas.id),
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
            return $.run(report(route.search.cell ?? null, panes, []));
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
            return $.run(report(cell, shown, framed));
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
        const route = Agent.workspaceRoute($.props.target);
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
        const lost =
          AsyncResult.isSuccess(result) && result.value.connection !== "connected";
        return lost === $.model.lost
          ? opening.evolve({})
          : opening.evolve({ lost }).emit(WorkspaceEvents.ChangedStream({ lost }));
      },
      ListedHosts: ($) => {
        const { hosts } = $.queries;
        const host = AsyncResult.isSuccess(hosts)
          ? hosts.value.find(({ id }) => id === $.props.target.host)
          : undefined;
        return host === undefined ? $.model : $.evolve({ host });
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
      const { choices, panes, capabilities } = layout(route, result);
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
      const editable = View.permits(snapshot, "notebook.edit");
      const canSave = View.permits(snapshot, "notebook.save");
      const counts = {
        cells: snapshot.cells.length,
        outdated: snapshot.cells.filter((cell) => cell.status === "outdated").length,
        running: snapshot.cells.filter(
          (cell) => cell.status === "running" || cell.status === "queued",
        ).length,
      };
      const identity = h.isRunning(Notebook.Run) || h.isRunning(Notebook.Edit);

      return h.div.class("workspace").children(
        h.header.class("ws-bar").children(
          h.nav
            .class("ws-crumbs")
            .attr("aria-label", "Document")
            .children(
              h.a
                .class("app-home")
                .attrs({
                  href: AppRoute.print(AppRoute.Launcher()),
                  "aria-label": "All hosts",
                })
                .children(Wordmark(h)),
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
                      AsyncResult.isFailure(result)
                        ? Notebook.stopped(result).reason === "removed"
                          ? "No longer on its host"
                          : "Lost the document's stream"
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
            NotebookMenu(h, {
              key: target.notebook,
              props: {
                host: target.host,
                projects: catalog === undefined ? [] : Host.creatable(catalog),
                operations: catalog?.operations ?? [],
                panes: route.search.panes,
                inWorkspace: true,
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
            }),
            RuntimeMenu(
              h,
              model,
              // A runtime ends with the process that served it.
              h.props.away ? { ...snapshot, runtime: null } : snapshot,
              live !== undefined,
            ),
            View.permits(snapshot, "runtime.run") &&
              Button(h, { variant: stale.length > 0 ? "primary" : "quiet" })
                .class("run-stale")
                .attr("data-stale", stale.length > 0 ? "" : undefined)
                .disabled(
                  stale.length === 0 ||
                    live === undefined ||
                    h.isRunning(Notebook.Run) ||
                    !Snapshot.canRun(snapshot),
                )
                .on("click", WorkspacePageMessage.ClickedRunStale())
                .children(
                  Icon(h, "play", 13),
                  snapshot.cells.every((cell) => cell.status === "unexecuted")
                    ? "Run document"
                    : "Run stale",
                  h.span.class("run-stale-count").children(String(stale.length)),
                ),
          ),
        ),
        !model.hintDismissed &&
          snapshot.phase !== "snapshot" &&
          editable &&
          !showsSourceParameters &&
          featured !== undefined &&
          Hint(
            h,
            featured.cell,
            featured.parameter,
            live === undefined || nudging(model.nudge, featured.cell),
          ),
        live !== undefined &&
          KeptDrafts(h, {
            key: "closed-tabs",
            props: { address: target, open: { target, cells: seenOf(live) } },
          }),
        AsyncResult.isFailure(result)
          ? h.div
              .class("ws-ended")
              .children(
                h.p.class("view-empty").children(Notebook.stopped(result).message),
                KeptDrafts(h, { props: { address: target } }),
              )
          : h.div
              .class("ws-panes")
              .attr("data-count", String(panes.length))
              .children(
                panes.map((view, index) =>
                  PaneOf(h, {
                    key: `${index}`,
                    props: {
                      view,
                      host: target.host,
                      notebook: target.notebook,
                      selected,
                      choices,
                      capabilities,
                      canSplit: choices.length > 0 && panes.length < maxPanes,
                      canClose: panes.length > 1,
                    },
                    onEmit: {
                      RequestedView: ({ view: next }) =>
                        WorkspacePageMessage.RequestedPaneView({ index, view: next }),
                      RequestedSplit: () =>
                        WorkspacePageMessage.RequestedSplitPane({ index }),
                      RequestedClose: () =>
                        WorkspacePageMessage.RequestedClosePane({ index }),
                      Selected: ({ cell }) =>
                        WorkspacePageMessage.SelectedCell({ cell }),
                      Opened: ({ cell, view }) =>
                        WorkspacePageMessage.OpenedCell({ index, cell, view }),
                    },
                  }),
                ),
              ),
        AgentDelete(h, model.consent !== null, snapshot),
        AgentRun(h, model.runConsent !== null, model.runCells, model.runCode),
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
      SaveDecisionProvider(h, {
        props: {},
        view: () =>
          h.div.class("workspace-frame").children(
            Page(h, {
              props: h.props,
              onEmit: { ChangedStream: WorkspaceEvents.ChangedStream },
            }),
            SaveDecisionDialog(h, {}),
          ),
      }),
  });
};
