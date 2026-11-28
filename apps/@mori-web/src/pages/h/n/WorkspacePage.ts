/**
 * `/h/:host/n/:notebook`: one notebook in side-by-side panes.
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
 * @module
 */
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Menu, Select, ToastProvider } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import {
  Button,
  Dot,
  EngineMark,
  Icon,
  Logo,
  Wordmark,
  databaseLogo,
  engineOf,
} from "@mori/design";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import type * as View from "@mori/view/View";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { failure, notice } from "../../../components/Notice.ts";
import * as Pane from "../../../components/Pane.ts";
import {
  SaveDecisionDialog,
  SaveDecisionProvider,
  decide,
} from "../../../components/SaveDecision.ts";
import { Presence, RuntimeBadge } from "../../../components/Status.ts";
import { AppRoute, defaultPanes, workspace } from "../../../routes.ts";

const WorkspaceRoute = AppRoute.subset(["Workspace"]);
type WorkspaceRoute = typeof WorkspaceRoute.Type;

/** The most panes a workspace shows side by side. */
const maxPanes = 3;

/** The views a `panes` search names, keeping known ids and at most {@link maxPanes}. */
function panesOf(panes: string, known: ReadonlyArray<string>): ReadonlyArray<string> {
  const listed = panes
    .split(",")
    .map((id) => id.trim())
    .filter((id) => known.includes(id))
    .slice(0, maxPanes);

  if (listed.length > 0) {
    return listed;
  }
  const fallback = defaultPanes.split(",").filter((id) => known.includes(id));

  return fallback.length > 0 ? fallback : known.slice(0, 1);
}

const WorkspacePageMessage = UiSchema.TaggedEnum({
  SelectedCell: { cell: Schema.NullOr(Schema.String) },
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
  CompletedWaitBeforeRun: { cell: Schema.String, etag: Schema.String },
  SucceededRun: { run: Schema.String },
  SucceededSave: { etag: Schema.String },
  SucceededControl: { action: Schema.String },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
  FailedEditNudge: { error: Notebook.OperationFailed },
  FailedOperation: { error: Notebook.OperationFailed },
});
type WorkspacePageMessage = typeof WorkspacePageMessage.Type;

const Popup = Schema.Literals(["host", "notebook", "runtime"]);

/** A nudge from the hint: its cell and the etag its edit started from. */
const Nudge = Schema.Struct({
  cell: Schema.String,
  base: Schema.String,
  /** Set once its run is sent. */
  sent: Schema.Boolean,
});

/**
 * Waits a moment between a nudge's edit and its run, so the dependents' outdated
 * state shows before the run replaces it, even on an engine that runs in milliseconds.
 */
const WaitBeforeRun = Command.make(
  "WaitBeforeRun",
  { args: { cell: Schema.String, etag: Schema.String } },
  ({ cell, etag }) =>
    Effect.as(
      Effect.sleep("650 millis"),
      WorkspacePageMessage.CompletedWaitBeforeRun({ cell, etag }),
    ),
);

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

/** The logo of the database a SQL notebook reads, such as DuckDB for `.duckdb`. */
const NotebookLogo = <M>(
  h: Pick<Html.H<M>, "img">,
  notebook: Pick<Snapshot.Snapshot, "path" | "name">,
) => {
  const logo = databaseLogo(notebook.path ?? notebook.name ?? "");

  return logo === undefined ? null : Logo(h, logo, 16);
};

/** Builds the workspace page around the views its panes offer. */
export const make = <R>(views: ReadonlyArray<View.View<R>>) => {
  const PaneOf = Pane.make(views);
  const known = views.map((view) => view.id);

  const WorkspacePageDef = Html.component({
    name: "WorkspacePage",
    props: Schema.Struct({ route: WorkspaceRoute }),
    model: Schema.Struct({
      popup: Schema.NullOr(Popup),
      hintDismissed: Schema.Boolean,
      /** The hint's nudge until its run is sent and the stream shows its edit. */
      nudge: Schema.NullOr(Nudge),
    }),
    message: WorkspacePageMessage,
    queries: {
      notebook: {
        query: Notebook.Live,
        args: ({ props }) => ({
          host: props.route.params.host,
          notebook: props.route.params.notebook,
        }),
        restore: false,
      },
      hosts: { query: Gateway.Hosts, args: () => ({}) },
      identity: { query: Gateway.Identity, args: () => ({}) },
      catalogs: {
        queryMany: Host.Notebooks,
        args: ({ queries, model }) =>
          (model.popup === "host" || model.popup === "notebook") &&
          AsyncResult.isSuccess(queries.hosts)
            ? queries.hosts.value.map((host) => ({ host: host.id }))
            : [],
      },
    },
  });

  const targetOf = (route: WorkspaceRoute): Notebook.Target => ({
    host: route.params.host,
    notebook: route.params.notebook,
  });

  const failed = (error: Notebook.OperationFailed) =>
    WorkspacePageMessage.FailedOperation({ error });

  const save = (route: WorkspaceRoute, etag: string) =>
    Notebook.Save.make({ target: targetOf(route), etag }).pipe(
      Command.match({
        onSuccess: (saved) => WorkspacePageMessage.SucceededSave({ etag: saved }),
        onFailure: (error) => WorkspacePageMessage.FailedSave({ etag, error }),
      }),
    );

  /**
   * Whether a nudge of `cell` must wait for the last one: its edit or run is still on
   * the way, or the stream doesn't show its edit yet, so the literal on screen is old.
   */
  const nudging = (nudge: typeof Nudge.Type | null, cell: Snapshot.Cell) =>
    nudge !== null &&
    nudge.cell === cell.id &&
    (!nudge.sent || cell.etag === nudge.base);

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

  const HostSwitcher = WorkspacePageDef.fragment(
    (
      h,
      model: typeof WorkspacePageDef.model.Type,
      hosts: ReadonlyArray<Gateway.HostSummary>,
    ) => {
      const current = hosts.find((host) => host.id === h.props.route.params.host);
      const items = hosts.map((host) => ({ value: host.id, label: host.name }));

      return Select(h, {
        key: "host",
        props: {
          open: model.popup === "host",
          value: h.props.route.params.host,
          items:
            items.length > 0
              ? items
              : [
                  {
                    value: h.props.route.params.host,
                    label: h.props.route.params.host,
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
                EngineMark(h, current?.engine ?? "other", "sm"),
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
                            EngineMark(h, host.engine, "sm"),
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
      const { host, notebook } = h.props.route.params;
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
                  .attr("aria-label", `Notebook: ${snapshot.name ?? notebook}`),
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
                                EngineMark(h, summary.engine, "sm"),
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
    (h, model: typeof WorkspacePageDef.model.Type, snapshot: Snapshot.Snapshot) => {
      const runtime = snapshot.runtime;
      const live = runtime !== null && runtime.status !== "ended";
      const permits = (operation: string) => snapshot.operations.includes(operation);
      // Interrupt also stops work without a run, such as a cell's background thread,
      // so it is offered whenever the runtime is ready.
      const enabled = {
        start: !live,
        interrupt: runtime?.status === "ready",
        restart: live,
        stop: live,
      };
      const items = runtimeActions.map((action) => ({
        value: action.value,
        label: action.label,
        disabled: !enabled[action.value] || !permits(action.operation),
      }));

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
                runtimeActions.map((action) =>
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
    (h, document: Snapshot.Document, savable: boolean) => {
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
              .disabled(saving)
              .on("click", WorkspacePageMessage.ClickedSave())
              .children(Icon(h, "save", 14), "Save"),
        );
    },
  );

  const Hint = WorkspacePageDef.fragment(
    (h, cell: Snapshot.Cell, parameter: Snapshot.Parameter, blocked: boolean) =>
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
            h.code.class("nudge-value").children(parameter.literal),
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

  const Tip = WorkspacePageDef.fragment((h) =>
    h.aside
      .class("hint")
      .attr("aria-label", "Tip")
      .children(
        h.span.class("hint-mark").children(Icon(h, "sliders", 16)),
        h.p
          .class("hint-text")
          .children(
            "A cell that only binds a number, such as ",
            h.code.class("hint-name").children("limit = 10"),
            ", becomes a parameter you can nudge here. Read it from another cell and every pane follows the change.",
          ),
        h.button
          .class("md-icon-button")
          .attrs({ type: "button", "aria-label": "Dismiss" })
          .on("click", WorkspacePageMessage.ClickedDismissHint())
          .children(Icon(h, "close", 14)),
      ),
  );

  const Page = WorkspacePageDef.make({
    init: () => ({ popup: null, hintDismissed: false, nudge: null }),
    update: {
      SelectedCell: ($, { cell }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { cell: cell ?? undefined }).pipe(
            Command.asNoop,
          ),
        ),
      RequestedPaneView: ($, { index, view }) => {
        const panes = [...panesOf($.props.route.search.panes, known)];
        panes[index] = view;

        return $.run(setPanes($.props.route, panes));
      },
      RequestedSplitPane: ($, { index }) => {
        const panes = [...panesOf($.props.route.search.panes, known)];

        if (panes.length >= maxPanes) {
          return $.model;
        }
        const unused =
          known.find((id) => !panes.includes(id)) ?? panes[index] ?? known[0] ?? "";
        panes.splice(index + 1, 0, unused);

        return $.run(setPanes($.props.route, panes));
      },
      RequestedClosePane: ($, { index }) => {
        const panes = panesOf($.props.route.search.panes, known).filter(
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

        return first === undefined || host === $.props.route.params.host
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
        const decoded = Schema.decodeUnknownOption(Notebook.Action)(action);

        return decoded._tag === "None"
          ? $.evolve({ popup: null })
          : $.evolve({ popup: null }).run(
              Notebook.Control.make({
                target: targetOf($.props.route),
                action: decoded.value,
              }).pipe(
                Command.match({
                  onSuccess: () =>
                    WorkspacePageMessage.SucceededControl({ action: decoded.value }),
                  onFailure: failed,
                }),
              ),
            );
      },
      ClickedRunStale: ($) => {
        const live = Notebook.ready($.queries.notebook);
        const stale = live === undefined ? [] : Snapshot.stale(live);

        return stale.length === 0
          ? $.model
          : $.run(
              Notebook.Run.make({
                target: targetOf($.props.route),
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
          found === undefined ||
          found.code === null ||
          parameter === undefined ||
          nudging($.model.nudge, found)
        ) {
          return $.model;
        }
        const code = Snapshot.withParameter(
          found.code,
          name,
          Snapshot.step(parameter, direction),
        );

        return $.evolve({ nudge: { cell, base: found.etag, sent: false } }).run(
          Notebook.Edit.make({
            target: targetOf($.props.route),
            changes: [Notebook.replace(found, code)],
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
        const document = snapshotOf($.queries.notebook).document;

        return document === null || document.saved
          ? $.model
          : $.run(save($.props.route, document.etag));
      },
      SucceededEditNudge: ($, { cell, accepted }) => {
        const etag = Notebook.acceptedEtag(accepted, cell);
        const saving = snapshotOf($.queries.notebook).operations.includes(
          "notebook.save",
        )
          ? [save($.props.route, accepted.document)]
          : [];

        return etag === undefined
          ? $.evolve({ nudge: null }).run(...saving)
          : $.run(WaitBeforeRun.make({ cell, etag }), ...saving);
      },
      CompletedWaitBeforeRun: ($, { cell, etag }) =>
        $.evolve({
          nudge: (nudge) => (nudge === null ? null : { ...nudge, sent: true }),
        }).run(
          Notebook.Run.make({
            target: targetOf($.props.route),
            cells: [{ id: cell, etag }],
          }).pipe(
            Command.match({
              onSuccess: (run) => WorkspacePageMessage.SucceededRun({ run }),
              onFailure: failed,
            }),
          ),
        ),
      SucceededRun: ($) => $.model,
      SucceededSave: ($) => $.model,
      SucceededControl: ($) => $.model,
      FailedSave: ($, { etag, error }) =>
        $.send(SaveDecisionProvider, decide(targetOf($.props.route), etag, error)),
      FailedEditNudge: ($, { error }) =>
        $.evolve({ nudge: null }).send(ToastProvider, notice(failure(error))),
      FailedOperation: ($, { error }) => $.send(ToastProvider, notice(failure(error))),
    },
    head: ({ queries }) => [
      Head.title(
        AsyncResult.isSuccess(queries.notebook)
          ? (queries.notebook.value.name ?? "Notebook")
          : "Notebook",
      ),
    ],
    view: (h, model) => {
      const route = h.props.route;
      const result = h.queries.notebook;
      const snapshot = snapshotOf(result);
      // Hosts whose catalog can't be read, such as a stale discovery record, can't be
      // switched to, so the switchers leave them out.
      const hosts = (
        AsyncResult.isSuccess(h.queries.hosts) ? h.queries.hosts.value : []
      ).filter((host) => {
        const entry = h.queries.catalogs.get({ host: host.id });

        return (
          host.id === route.params.host ||
          (entry._tag === "Some" && AsyncResult.isSuccess(entry.value.result))
        );
      });
      const panes = panesOf(route.search.panes, known);
      const selected = route.search.cell ?? null;
      const live = Notebook.ready(result);
      const stale = live === undefined ? [] : Snapshot.stale(live);
      const featured = Snapshot.featured(snapshot);
      const editable = snapshot.operations.includes("notebook.edit");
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
            .attr("aria-label", "Notebook")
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
                        : "queued",
                  ),
                  h.span
                    .class("ws-status-text")
                    .children(
                      AsyncResult.isFailure(result)
                        ? "Lost the notebook's stream"
                        : snapshot.phase === "live"
                          ? `Live · ${counts.cells} cells`
                          : "Connecting…",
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
              SaveState(
                h,
                snapshot.document,
                snapshot.operations.includes("notebook.save"),
              ),
            RuntimeMenu(h, model, snapshot),
            Button(h, { variant: stale.length > 0 ? "primary" : "quiet" })
              .class("run-stale")
              .attr("data-stale", stale.length > 0 ? "" : undefined)
              .disabled(
                stale.length === 0 || !snapshot.operations.includes("runtime.run"),
              )
              .on("click", WorkspacePageMessage.ClickedRunStale())
              .children(
                Icon(h, "play", 13),
                `Run stale`,
                h.span.class("run-stale-count").children(String(stale.length)),
              ),
          ),
        ),
        !model.hintDismissed &&
          snapshot.phase === "live" &&
          editable &&
          (featured === undefined
            ? Tip(h)
            : Hint(
                h,
                featured.cell,
                featured.parameter,
                live === undefined || nudging(model.nudge, featured.cell),
              )),
        h.div
          .class("ws-panes")
          .attr("data-count", String(panes.length))
          .children(
            panes.map((view, index) =>
              PaneOf(h, {
                key: `${index}`,
                props: {
                  view,
                  host: route.params.host,
                  notebook: route.params.notebook,
                  selected,
                  canSplit: panes.length < maxPanes,
                  canClose: panes.length > 1,
                },
                onEmit: {
                  RequestedView: ({ view: next }) =>
                    WorkspacePageMessage.RequestedPaneView({ index, view: next }),
                  RequestedSplit: () =>
                    WorkspacePageMessage.RequestedSplitPane({ index }),
                  RequestedClose: () =>
                    WorkspacePageMessage.RequestedClosePane({ index }),
                  Selected: ({ cell }) => WorkspacePageMessage.SelectedCell({ cell }),
                },
              }),
            ),
          ),
      );
    },
  });

  // The page and its panes send failed saves to one provider, which asks how to
  // finish them in one dialog.
  return Html.component({
    name: "Workspace",
    props: Schema.Struct({ route: WorkspaceRoute }),
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: ($) => $.model,
    view: (h) =>
      SaveDecisionProvider(h, {
        props: {},
        view: () =>
          h.div
            .class("workspace-frame")
            .children(
              Page(h, { props: { route: h.props.route } }),
              SaveDecisionDialog(h, {}),
            ),
      }),
  });
};

/** Builds the workspace with its notebook stream and commands. */
export const makeLive = <R>(views: ReadonlyArray<View.View<R>>) =>
  make(views).pipe(Component.provide(Notebook.layer));
