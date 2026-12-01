/**
 * `/`: every host the gateway reaches, grouped by engine, with their notebooks.
 *
 * @module
 */
import { Head, UiSchema } from "@effect/ui";
import { Dialog, ToastProvider } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import {
  Button,
  Dot,
  EngineMark,
  Icon,
  Label,
  Logo,
  Tag,
  Wordmark,
  databaseLogo,
  engineOf,
  isIconName,
} from "@mori/design";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import { Command } from "@effect/ui";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Presence, runtimeText, runtimeTone } from "../components/Status.ts";
import { ViewInfo } from "../components/ViewInfo.ts";
import { notice } from "../components/Notice.ts";
import { AppRoute, workspace } from "../routes.ts";

const LauncherPageMessage = UiSchema.TaggedEnum({
  RequestedOpenAddHost: {},
  RequestedCloseAddHost: {},
  SubmittedAddHost: { url: Schema.String, token: Schema.String, name: Schema.String },
  SucceededAddHost: { name: Schema.String },
  FailedAddHost: { reason: Schema.String },
});

interface Column {
  readonly engine: "sql" | "js" | "python" | "compose" | "other";
  readonly title: string;
  readonly description: string;
  readonly empty: string;
  readonly command: string | null;
}

const columns: ReadonlyArray<Column> = [
  {
    engine: "sql",
    title: "SQL",
    description: "Reactive queries over DuckDB and SQLite.",
    empty: "No SQL host is running.",
    command: "bun apps/@mori-cli/src/main.ts serve sql <dir-with-databases>",
  },
  {
    engine: "js",
    title: "JavaScript",
    description: "Reactive JavaScript cells evaluated in a worker.",
    empty: "No JavaScript host is running.",
    command: "bun apps/@mori-cli/src/main.ts serve js <dir>",
  },
  {
    engine: "python",
    title: "Python",
    description: "Reactive Python cells served by marimo.",
    empty: "No marimo host is running.",
    command: "marimo edit <dir> --headless",
  },
  {
    engine: "compose",
    title: "Composite",
    description: "DuckDB, Python, and JavaScript cells form one reactive graph.",
    empty: "No composite host is running.",
    command: "bun apps/@mori-cli/src/main.ts serve compose <dir>",
  },
  {
    engine: "other",
    title: "Other",
    description: "Hosts that speak the protocol and name another engine.",
    empty: "",
    command: null,
  },
];

const portOf = (url: string) => {
  try {
    const parsed = new URL(url);

    return `${parsed.hostname}:${parsed.port}`;
  } catch {
    return url;
  }
};

const LauncherPageDef = Html.component({
  name: "LauncherPage",
  props: Schema.Struct({ views: Schema.Array(ViewInfo) }),
  model: Schema.Struct({ adding: Schema.Boolean, error: Schema.String }),
  message: LauncherPageMessage,
  queries: {
    hosts: { query: Gateway.Hosts, args: () => ({}) },
    catalogs: {
      queryMany: Host.Notebooks,
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.hosts)
          ? queries.hosts.value.map((host) => ({ host: host.id }))
          : [],
    },
  },
});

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
        .children("This host serves no notebooks yet.");
    }

    const composite = engineOf(host.engine).id === "compose";

    return h.ul.class("notebook-rows").children(
      catalog.notebooks.map((notebook) => {
        const logo = databaseLogo(notebook.path ?? notebook.name);

        return h.li.key(notebook.id).children(
          h.a
            .class("notebook-row")
            .attr("href", AppRoute.print(workspace(host.id, notebook.id)))
            .children(
              Dot(h, runtimeTone(notebook.runtime)),
              h.span
                .class("notebook-row-text")
                .children(
                  h.span
                    .class("notebook-row-name")
                    .children(
                      composite
                        ? notebook.engines.map((engine) => EngineMark(h, engine, "sm"))
                        : logo !== undefined && Logo(h, logo, 14),
                      notebook.name,
                    ),
                  h.span
                    .class("notebook-row-meta")
                    .children(
                      runtimeText(notebook.runtime),
                      notebook.path !== null &&
                        notebook.path !== notebook.name &&
                        h.span.class("md-mono").children(notebook.path),
                    ),
                ),
              notebook.attachments.length > 0 &&
                Presence(h, notebook.attachments, null),
              h.span.class("notebook-row-go").children(Icon(h, "arrow-right", 15)),
            ),
        );
      }),
    );
  },
);

const HostCard = LauncherPageDef.fragment(
  (h, host: Gateway.HostSummary, catalog: Host.Catalog | undefined, failed: boolean) =>
    h.article
      .key(host.id)
      .class("host-card")
      .attrs({
        "data-engine": engineOf(host.engine).id,
        "data-failed": failed ? "" : undefined,
      })
      .children(
        h.header
          .class("host-card-head")
          .children(
            h.div
              .class("host-card-title")
              .children(
                h.h3.class("host-card-name").children(host.name),
                h.span.class("host-card-url md-mono").children(portOf(host.url)),
              ),
            Tag(h).children(host.source),
          ),
        host.description !== null &&
          h.p.class("host-card-description md-caption").children(host.description),
        failed
          ? h.p
              .class("host-empty md-caption")
              .children(
                host.source === "local"
                  ? "Its discovery record remains. Check whether the host is running."
                  : "The host catalog is unavailable. Check the host and its credentials.",
              )
          : NotebookRows(h, host, catalog),
      ),
);

export const LauncherPage = LauncherPageDef.make({
  init: () => ({ adding: false, error: "" }),
  update: {
    RequestedOpenAddHost: ($) => $.evolve({ adding: true, error: "" }),
    RequestedCloseAddHost: ($) => $.evolve({ adding: false }),
    SubmittedAddHost: ($, { url, token, name }) =>
      $.evolve({ error: "" }).run(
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
  },
  head: () => [Head.title("Hosts")],
  view: (h, model) => {
    const hosts = AsyncResult.isSuccess(h.queries.hosts) ? h.queries.hosts.value : [];
    const catalogs = h.queries.catalogs;

    const grouped = columns.map((column) => ({
      column,
      hosts: hosts.filter((host) => engineOf(host.engine).id === column.engine),
    }));

    return h.div.class("launcher").children(
      h.header.class("app-bar").children(
        h.a
          .class("app-home")
          .attr("href", AppRoute.print(AppRoute.Launcher()))
          .children(Wordmark(h)),
        h.div.class("app-bar-actions").children(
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
                dialog.portal(h.dialog.class("md-dialog-portal"))?.children(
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
        h.section.class("launcher-intro").children(
          h.h1.class("md-display").children("Same protocol, any engine, any view."),
          h.p
            .class("launcher-lead")
            .children(
              "Open a notebook to follow its live computation in several views. Each host speaks the marimo host protocol.",
            ),
          h.dl.class("axes").children(
            h.div.class("axis").children(
              h.dt.children(Label(h).children("Engines")),
              h.dd.class("axis-chips").children(
                columns.slice(0, 3).map((column) =>
                  h.span
                    .key(column.engine)
                    .class("axis-chip")
                    .children(EngineMark(h, column.engine, "sm"), column.title),
                ),
              ),
            ),
            h.div
              .class("axis-join md-mono")
              .attr("aria-hidden", "true")
              .children("host protocol"),
            h.div.class("axis").children(
              h.dt.children(Label(h).children("Views")),
              h.dd.class("axis-chips").children(
                h.props.views.map((view) =>
                  h.span
                    .key(view.id)
                    .class("axis-chip")
                    .attr("title", view.description)
                    .children(
                      isIconName(view.icon) ? Icon(h, view.icon, 14) : null,
                      view.title,
                    ),
                ),
              ),
            ),
          ),
        ),
        AsyncResult.isFailure(h.queries.hosts)
          ? h.p.class("launcher-error").children("The gateway did not list its hosts.")
          : h.section
              .class("engine-columns")
              .attr(
                "aria-busy",
                AsyncResult.isInitial(h.queries.hosts) ? "true" : "false",
              )
              .children(
                grouped.flatMap(({ column, hosts }) =>
                  column.engine === "other" && hosts.length === 0
                    ? []
                    : [
                        h.section
                          .key(column.engine)
                          .class("engine-column")
                          .attr("data-engine", column.engine)
                          .children(
                            h.header
                              .class("engine-head")
                              .children(
                                EngineMark(h, column.engine),
                                h.div.children(
                                  h.h2
                                    .class("engine-title")
                                    .children(
                                      column.title,
                                      h.span
                                        .class("engine-count")
                                        .children(String(hosts.length)),
                                    ),
                                  h.p.class("md-caption").children(column.description),
                                ),
                              ),
                            hosts.length === 0
                              ? h.div
                                  .class("engine-empty")
                                  .children(
                                    h.p
                                      .class("md-caption")
                                      .children(
                                        AsyncResult.isInitial(h.queries.hosts)
                                          ? "Looking for hosts…"
                                          : column.empty,
                                      ),
                                    column.command !== null &&
                                      !AsyncResult.isInitial(h.queries.hosts) &&
                                      h.code
                                        .class("engine-command")
                                        .children(column.command),
                                  )
                              : hosts
                                  .map((host) => ({
                                    host,
                                    catalog: catalogs.find(
                                      (entry) => entry.args.host === host.id,
                                    )?.result,
                                  }))
                                  .sort(
                                    (a, b) =>
                                      Number(
                                        a.catalog !== undefined &&
                                          AsyncResult.isFailure(a.catalog),
                                      ) -
                                      Number(
                                        b.catalog !== undefined &&
                                          AsyncResult.isFailure(b.catalog),
                                      ),
                                  )
                                  .map(({ host, catalog }) =>
                                    HostCard(
                                      h,
                                      host,
                                      catalog !== undefined &&
                                        AsyncResult.isSuccess(catalog)
                                        ? catalog.value
                                        : undefined,
                                      catalog !== undefined &&
                                        AsyncResult.isFailure(catalog),
                                    ),
                                  ),
                          ),
                      ],
                ),
              ),
      ),
    );
  },
});
