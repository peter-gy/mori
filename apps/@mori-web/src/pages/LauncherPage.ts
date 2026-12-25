/**
 * `/`: the connected hosts and their notebooks.
 *
 * @module
 */
import { Head, Router, UiSchema } from "effect/ui";
import { Dialog, ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Brand from "@mori/brand";
import { Button, Dot, Icon, Logo, Tag } from "@mori/design";
import { cellEngineLabel, cellLogo, engineOf, notebookFileLogo } from "../engines.ts";
import type { LogoName } from "@mori/design";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as View from "@mori/view/View";
import { Command } from "effect/ui";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Presence, runtimeText, runtimeTone } from "../components/Status.ts";
import { NotebookMenu } from "../components/NotebookMenu.ts";
import { DataImport } from "../components/DataImport.ts";
import { JoinData } from "../components/JoinData.ts";
import { notice } from "../components/Notice.ts";
import * as Agent from "../agent/Agent.ts";
import * as Bridge from "../agent/Bridge.ts";
import { AppRoute, workspace } from "../routes.ts";

const LauncherPageMessage = UiSchema.TaggedEnum({
  Filtered: { value: Schema.String },
  RequestedOpenAddHost: {},
  RequestedCloseAddHost: {},
  SubmittedAddHost: { url: Schema.String, token: Schema.String, name: Schema.String },
  SucceededAddHost: { name: Schema.String },
  FailedAddHost: { reason: Schema.String },
  AgentOpenedNotebook: { host: Schema.String, notebook: Schema.String },
  ChangedCatalogs: {},
});

const addressOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Why there is no list of hosts, and what brings it back. */
const hostsProblem = (
  result: AsyncResult.Failure<unknown, Gateway.SessionRequired | Gateway.Unreachable>,
) =>
  Option.match(AsyncResult.error(result), {
    onNone: () => "The gateway could not list the hosts.",
    onSome: (error) =>
      Schema.is(Gateway.SessionRequired)(error)
        ? `The gateway started again and ended this session. ${error.message}`
        : `${error.message} The list comes back once it does.`,
  });

const LauncherPageDef = Html.component({
  name: "LauncherPage",
  props: Schema.Struct({
    views: Schema.Array(View.Info),
    canRegisterHosts: Schema.Boolean,
  }),
  model: Schema.Struct({
    adding: Schema.Boolean,
    error: Schema.String,
    filter: Schema.String,
    /** The operations the agent's tools were last offered, space separated. */
    offered: Schema.NullOr(Schema.String),
  }),
  message: LauncherPageMessage,
  // The page that showed meanwhile offered the agent its own tools.
  restore: (model) => ({ ...model, offered: null }),
  queries: {
    hosts: {
      query: Gateway.Hosts,
      args: () => ({}),
      onChange: () => LauncherPageMessage.ChangedCatalogs(),
    },
    catalogs: {
      queryMany: Host.Notebooks,
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.hosts)
          ? queries.hosts.value.map((host) => ({ host: host.id }))
          : [],
      onChange: () => LauncherPageMessage.ChangedCatalogs(),
    },
  },
});

/**
 * The operations the listed hosts advertise, sorted, once every host's catalog has
 * answered or failed. Undefined while the list or a catalog loads.
 */
const advertised = (
  hosts: AsyncResult.AsyncResult<ReadonlyArray<{ readonly id: string }>, unknown>,
  catalogs: ReadonlyArray<{
    readonly args: { readonly host: string };
    readonly result: AsyncResult.AsyncResult<Host.Catalog, unknown>;
  }>,
) => {
  if (AsyncResult.isInitial(hosts)) {
    return undefined;
  }
  const listed = Option.getOrElse(AsyncResult.value(hosts), () => []);
  const results = listed.map(
    (host) => catalogs.find((entry) => entry.args.host === host.id)?.result,
  );
  if (results.some((result) => result === undefined || AsyncResult.isInitial(result))) {
    return undefined;
  }
  return [
    ...new Set(
      results.flatMap((result) =>
        result === undefined
          ? []
          : Option.match(AsyncResult.value(result), {
              onNone: () => [],
              onSome: (catalog) => catalog.operations,
            }),
      ),
    ),
  ].sort();
};

/** Logos a stack draws at rest before it counts the rest. */
const stackLimit = 3;

interface Mark {
  readonly logo: LogoName;
  /** The engine the logo names, or `undefined` for a file format's decorative logo. */
  readonly label: string | undefined;
}

/**
 * A notebook's logos as overlapping coins. Past {@link stackLimit} logos, the last coin
 * at rest counts the rest. While a pointer rests on the row or the row has keyboard
 * focus, the coins spread apart in their lane and the count gives way to the logos it
 * stood for. The lane is as wide as the spread stack, so the row keeps its layout.
 *
 * Every engine logo stays in the link's content with its engine as its name, so a
 * screen reader reads the engines after the notebook.
 */
const LogoStack = LauncherPageDef.fragment((h, marks: ReadonlyArray<Mark>) => {
  const shown = marks.length > stackLimit ? stackLimit - 1 : marks.length;
  const rest = marks.length - shown;

  return h.span
    .class("logo-stack")
    .style({ "--shown": String(shown) })
    .children(
      marks.length === 0
        ? h.span
            .class("logo-tile")
            .attr("aria-hidden", "true")
            .children(Icon(h, "document", 14))
        : marks.map(({ logo, label }, index) =>
            h.span
              .class("logo-tile")
              .attr("data-overflow", index >= shown ? "" : undefined)
              .style({ "--i": String(index) })
              .children(Logo(h, logo, 14, label)),
          ),
      rest > 0 &&
        h.span
          .class("logo-tile logo-tile-more")
          .attr("aria-hidden", "true")
          .style({ "--i": String(shown) })
          .children(`+${rest}`),
    );
});

/** The logos of a notebook's engines, or of its file format when it names none. */
const notebookMarks = (notebook: Host.Notebook): ReadonlyArray<Mark> => {
  const engines = notebook.engines.flatMap((engine) => {
    const logo = cellLogo(engine);
    return logo === undefined ? [] : [{ logo, label: cellEngineLabel(engine) }];
  });
  if (engines.length > 0) {
    return engines;
  }
  const logo = notebookFileLogo(notebook.path ?? notebook.name);
  return logo === undefined ? [] : [{ logo, label: undefined }];
};

const NotebookRows = LauncherPageDef.fragment(
  (h, host: Gateway.HostSummary, catalog: Host.Catalog | undefined) => {
    if (
      catalog === undefined ||
      (catalog.phase === "snapshot" && catalog.notebooks.length === 0)
    ) {
      return h.p.class("host-empty md-caption").children("Reading the catalog…");
    }

    if (catalog.notebooks.length === 0) {
      return h.p
        .class("host-empty md-caption")
        .children("This host serves no documents yet.");
    }

    const marks = catalog.notebooks.map(notebookMarks);
    const slots = Math.max(1, ...marks.map((mark) => mark.length));

    return h.ul
      .class("notebook-rows")
      .style({ "--slots": String(slots) })
      .children(
        catalog.notebooks.map((notebook, index) => {
          const views = h.props.views.filter((view) => View.available(view, notebook));
          const engines = marks[index] ?? [];

          return h.li
            .key(notebook.id)
            .class("notebook-choice")
            .children(
              h.a
                .class("notebook-row")
                .attr("href", AppRoute.print(workspace(host.id, notebook.id)))
                .children(
                  h.span.class("notebook-row-text").children(
                    h.span.class("notebook-row-name").children(notebook.name),
                    h.span.class("notebook-row-meta").children(
                      h.span
                        .class("notebook-status")
                        .attr("data-tone", runtimeTone(notebook.runtime))
                        .children(
                          Dot(h, runtimeTone(notebook.runtime)),
                          runtimeText(notebook.runtime),
                        ),
                      notebook.path !== null &&
                        notebook.path !== notebook.name &&
                        h.span
                          .class("notebook-row-path md-mono")
                          .attr("title", notebook.path)
                          .children(notebook.path),
                    ),
                  ),
                  notebook.attachments.length > 0 &&
                    Presence(h, notebook.attachments, null),
                  LogoStack(h, engines),
                ),
              NotebookMenu(h, {
                key: JSON.stringify([host.id, notebook.id]),
                props: {
                  host: host.id,
                  projects: Host.creatable(catalog),
                  operations: catalog.operations,
                  notebook: { ...notebook, sourceVisible: null },
                  views,
                },
              }),
            );
        }),
      );
  },
);

/** How a host reached the gateway, when the gateway didn't start it. */
const sourceLabel = (source: string) =>
  source === "local" ? "Discovered" : source === "manual" ? "Added" : null;

const HostCard = LauncherPageDef.fragment(
  (
    h,
    host: Gateway.HostSummary,
    catalog: Host.Catalog | undefined,
    failed: boolean,
  ) => {
    const engine = engineOf(host.engine);
    const importProjects = catalog ? Host.importable(catalog) : [];
    const joinProjects = catalog ? Host.joinable(catalog) : [];
    const source = sourceLabel(host.source);
    const meta = [
      host.engine !== "unknown" && engine.label !== host.name ? engine.label : null,
      addressOf(host.url),
    ].filter((part) => part !== null);

    return h.article
      .key(host.id)
      .class("host-card")
      .attrs({
        "data-engine": engine.id,
        "data-failed": failed ? "" : undefined,
      })
      .children(
        h.header.class("host-card-head").children(
          h.span
            .class("host-mark")
            .attrs({ title: engine.label, "aria-hidden": "true" })
            .children(
              engine.logos.length === 0
                ? Icon(h, "server", 20)
                : engine.logos.map((logo, index) =>
                    index === 0
                      ? Logo(h, logo, 22)
                      : h.span.class("host-mark-badge").children(Logo(h, logo, 12)),
                  ),
            ),
          h.div
            .class("host-card-title")
            .children(
              h.h2.class("host-card-name").attr("title", host.name).children(host.name),
              h.span
                .class("host-card-meta")
                .attr("title", host.url)
                .children(meta.join(" · ")),
            ),
          source !== null && Tag(h).children(source),
        ),
        h.p
          .class("host-card-description md-caption")
          .attrs({ title: host.description ?? undefined })
          .children(host.description ?? ""),
        failed
          ? h.p
              .class("host-empty md-caption")
              .children(
                host.source === "local"
                  ? "Its discovery record remains. Check whether the host is running."
                  : "The host catalog is unavailable. Check the host and its credentials.",
              )
          : NotebookRows(h, host, catalog),
        catalog !== undefined &&
          h.footer.class("host-card-actions").children(
            NotebookMenu(h, {
              key: JSON.stringify([host.id]),
              props: {
                host: host.id,
                projects: Host.creatable(catalog),
                operations: catalog.operations,
              },
            }),
            importProjects.length > 0 &&
              DataImport(h, {
                key: host.id,
                props: { host: host.id, projects: importProjects },
              }),
            joinProjects.length > 0 &&
              JoinData(h, {
                key: host.id,
                props: { host: host.id, projects: joinProjects },
              }),
          ),
      );
  },
);

export const LauncherPage = LauncherPageDef.make({
  init: () => ({ adding: false, error: "", filter: "", offered: null }),
  update: {
    ChangedCatalogs: ($) => {
      const operations = advertised($.queries.hosts, $.queries.catalogs);
      const offered = operations?.join(" ") ?? null;
      return operations === undefined || offered === $.model.offered
        ? $.model
        : $.evolve({ offered }).run(
            Bridge.OfferTools.make({ route: Agent.launcherRoute, operations }).pipe(
              Command.asNoop,
            ),
          );
    },
    Filtered: ($, { value }) => $.evolve({ filter: value }),
    RequestedOpenAddHost: ($) =>
      $.props.canRegisterHosts ? $.evolve({ adding: true, error: "" }) : $.model,
    RequestedCloseAddHost: ($) => $.evolve({ adding: false }),
    SubmittedAddHost: ($, { url, token, name }) =>
      !$.props.canRegisterHosts
        ? $.model
        : $.evolve({ error: "" }).run(
            Gateway.AddHost.make({ url, token, name }).pipe(
              Command.match({
                onSuccess: (host) =>
                  LauncherPageMessage.SucceededAddHost({ name: host.name }),
                onFailure: (error) =>
                  LauncherPageMessage.FailedAddHost({ reason: error.message }),
              }),
            ),
          ),
    SucceededAddHost: ($, { name }) =>
      $.evolve({ adding: false }).send(
        ToastProvider,
        notice({ id: `added:${name}`, title: `Added ${name}`, type: "success" }),
      ),
    FailedAddHost: ($, { reason }) => $.evolve({ error: reason }),
    AgentOpenedNotebook: ($, { host, notebook }) =>
      $.run(Router.push(AppRoute, workspace(host, notebook)).pipe(Command.asNoop)),
  },
  subscriptions: () => [
    Agent.launcher((target) => LauncherPageMessage.AgentOpenedNotebook(target)),
  ],
  head: () => [Head.title("Documents")],
  view: (h, model) => {
    const hosts = AsyncResult.isSuccess(h.queries.hosts) ? h.queries.hosts.value : [];
    const catalogs = h.queries.catalogs;

    const query = model.filter.trim().toLowerCase();
    const cards = hosts.flatMap((host) => {
      const result = catalogs.find((entry) => entry.args.host === host.id)?.result;
      const catalog =
        result && AsyncResult.isSuccess(result) ? result.value : undefined;
      const failed = result !== undefined && AsyncResult.isFailure(result);
      if (
        !query ||
        [host.name, engineOf(host.engine).label].some((name) =>
          name.toLowerCase().includes(query),
        )
      ) {
        return [HostCard(h, host, catalog, failed)];
      }
      if (!catalog) {
        return [];
      }
      const notebooks = catalog.notebooks.filter((notebook) =>
        [notebook.name, notebook.path ?? ""].some((name) =>
          name.toLowerCase().includes(query),
        ),
      );
      return notebooks.length > 0
        ? [HostCard(h, host, { ...catalog, notebooks }, false)]
        : [];
    });

    return h.div.class("launcher").children(
      h.header.class("app-bar").children(
        h.a
          .class("app-home")
          .attr("href", AppRoute.print(AppRoute.Launcher()))
          .children(Brand.Lockup(h, { size: 22, label: "mori" })),
        h.div.class("app-bar-actions").children(
          h.props.canRegisterHosts &&
            Dialog(h, {
              key: "add-host",
              props: { open: model.adding },
              onEmit: {
                RequestedOpen: () => LauncherPageMessage.RequestedOpenAddHost(),
                RequestedClose: () => LauncherPageMessage.RequestedCloseAddHost(),
                Settled: () => undefined,
              },
              view: (dialog) =>
                h.div.children(
                  dialog
                    .trigger(Button(h, { variant: "secondary" }))
                    .children(Icon(h, "plus"), "Add host"),
                  dialog.portal(h.div)?.children(
                    dialog.backdrop(h.div.class("md-dialog-backdrop")),
                    dialog.popup(h.div.class("md-dialog")).children(
                      dialog.title(h.h2.class("md-heading")).children("Add a host"),
                      dialog
                        .description(h.p.class("md-caption"))
                        .children(
                          "Any program that serves the marimo host protocol. The token stays in the gateway.",
                        ),
                      h.form
                        .class("add-host-form")
                        .on("submit", ({ entries }) => {
                          const field = (name: string) => {
                            const value = entries.find(([key]) => key === name)?.[1];

                            return typeof value === "string" ? value.trim() : "";
                          };

                          return LauncherPageMessage.SubmittedAddHost({
                            url: field("url"),
                            token: field("token"),
                            name: field("name"),
                          });
                        })
                        .children(
                          h.label.class("md-field").children(
                            h.span.class("md-field-label").children("API URL"),
                            h.input.class("md-input").attrs({
                              name: "url",
                              required: "",
                              placeholder: "http://127.0.0.1:2718/api/marimo/v1",
                              autocomplete: "off",
                            }),
                          ),
                          h.label.class("md-field").children(
                            h.span.class("md-field-label").children("Token"),
                            h.input.class("md-input").attrs({
                              name: "token",
                              type: "password",
                              required: "",
                              autocomplete: "off",
                            }),
                          ),
                          h.label.class("md-field").children(
                            h.span.class("md-field-label").children("Name"),
                            h.input.class("md-input").attrs({
                              name: "name",
                              placeholder: "Optional",
                              autocomplete: "off",
                            }),
                          ),
                          model.error !== "" &&
                            h.p
                              .class("form-error")
                              .attr("role", "alert")
                              .children(model.error),
                          h.div.class("dialog-actions").children(
                            dialog
                              .close(Button(h, { variant: "quiet" }))
                              .children("Cancel"),
                            Button(h, { variant: "primary" })
                              .attr("type", "submit")
                              .disabled(h.isRunning(Gateway.AddHost))
                              .children(
                                h.isRunning(Gateway.AddHost) ? "Adding…" : "Add host",
                              ),
                          ),
                        ),
                    ),
                  ),
                ),
            }),
        ),
      ),
      h.main.class("launcher-main").children(
        h.header.class("launcher-heading").children(
          h.h1.class("md-display").children("Documents"),
          hosts.length > 0 &&
            h.input
              .class("md-input notebook-filter")
              .attrs({
                type: "search",
                placeholder: "Filter documents or hosts",
                "aria-label": "Filter documents or hosts",
              })
              .value(model.filter)
              .on("input", ({ value }) => LauncherPageMessage.Filtered({ value })),
        ),
        AsyncResult.isFailure(h.queries.hosts)
          ? h.p
              .class("launcher-error")
              .attr("role", "alert")
              .children(hostsProblem(h.queries.hosts))
          : AsyncResult.isInitial(h.queries.hosts)
            ? h.p
                .class("launcher-empty")
                .attr("role", "status")
                .children("Finding hosts…")
            : hosts.length === 0
              ? h.div
                  .class("launcher-empty")
                  .children(
                    h.h2.class("md-heading").children("No connected hosts"),
                    h.p.children(
                      "Start a host on the gateway machine, then open a document here.",
                    ),
                    h.code
                      .class("md-mono")
                      .children("bun examples/hosts/arithmetic.ts"),
                  )
              : cards.length === 0
                ? h.p
                    .class("launcher-empty")
                    .attr("role", "status")
                    .children("No documents match your filter.")
                : h.div.class("host-grid").children(cards),
      ),
    );
  },
});
