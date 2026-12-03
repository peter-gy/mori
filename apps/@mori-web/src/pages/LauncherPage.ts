/**
 * `/`: the connected hosts and their notebooks.
 *
 * @module
 */
import { Head, UiSchema } from "@effect/ui";
import { Dialog, ToastProvider } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import {
  Button,
  Dot,
  Icon,
  Logo,
  Tag,
  Wordmark,
  cellEngineLabel,
  cellLogo,
  engineOf,
  notebookFileLogo,
} from "@mori/design";
import type { LogoName } from "@mori/design";
import * as Gateway from "@mori/view/Gateway";
import * as Host from "@mori/view/Host";
import * as View from "@mori/view/View";
import { Command } from "@effect/ui";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Presence, runtimeText, runtimeTone } from "../components/Status.ts";
import { NotebookMenu } from "../components/NotebookMenu.ts";
import { DataImport } from "../components/DataImport.ts";
import { JoinData } from "../components/JoinData.ts";
import { notice } from "../components/Notice.ts";
import { AppRoute, workspace } from "../routes.ts";

const LauncherPageMessage = UiSchema.TaggedEnum({
  Filtered: { value: Schema.String },
  RequestedOpenAddHost: {},
  RequestedCloseAddHost: {},
  SubmittedAddHost: { url: Schema.String, token: Schema.String, name: Schema.String },
  SucceededAddHost: { name: Schema.String },
  FailedAddHost: { reason: Schema.String },
});

const addressOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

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
  }),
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

/** Logos a stack draws before it counts the rest, so every stack fits its slot. */
const stackLimit = 3;

interface Mark {
  readonly logo: LogoName;
  readonly label: string;
}

/**
 * A notebook's logos as overlapping tiles in a slot of fixed width. Past
 * {@link stackLimit} logos, the last tile counts the rest. The stack is decorative:
 * the link around it names the notebook, and its {@link EngineFan} names the engines.
 */
const LogoStack = LauncherPageDef.fragment((h, marks: ReadonlyArray<Mark>) => {
  const shown = marks.length > stackLimit ? marks.slice(0, stackLimit - 1) : marks;
  const rest = marks.length - shown.length;

  return h.span
    .class("logo-stack")
    .attr("aria-hidden", "true")
    .children(
      shown.length === 0
        ? h.span.class("logo-tile").children(Icon(h, "notebook", 14))
        : shown.map(({ logo }) =>
            h.span.class("logo-tile").children(Logo(h, logo, 14)),
          ),
      rest > 0 && h.span.class("logo-tile logo-tile-more").children(`+${rest}`),
    );
});

/**
 * Every engine of a notebook that runs more than one, each logo beside its name. The
 * list floats above the row and opens while a pointer rests on the row or the row
 * has keyboard focus, so the row keeps its layout. It stays in the link's content,
 * so a screen reader reads the engines with the notebook.
 */
const EngineFan = LauncherPageDef.fragment((h, marks: ReadonlyArray<Mark>) =>
  h.ul.class("engine-fan").children(
    marks.map(({ logo, label }, index) =>
      h.li
        .class("engine-chip")
        .style({ "--i": String(index) })
        .children(h.span.class("logo-tile").children(Logo(h, logo, 14)), label),
    ),
  ),
);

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
  return logo === undefined ? [] : [{ logo, label: logo }];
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
        .children("This host serves no notebooks yet.");
    }

    const marks = catalog.notebooks.map(notebookMarks);
    const slots = Math.max(
      1,
      ...marks.map((mark) => Math.min(mark.length, stackLimit)),
    );

    return h.ul
      .class("notebook-rows")
      .attr("data-slots", String(slots))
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
                  LogoStack(h, engines),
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
                  engines.length > 1 && EngineFan(h, engines),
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
  init: () => ({ adding: false, error: "", filter: "" }),
  update: {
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
  },
  head: () => [Head.title("Notebooks")],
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
          .children(Wordmark(h)),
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
        h.header.class("launcher-heading").children(
          h.h1.class("md-display").children("Notebooks"),
          hosts.length > 0 &&
            h.input
              .class("md-input notebook-filter")
              .attrs({
                type: "search",
                placeholder: "Filter notebooks or hosts",
                "aria-label": "Filter notebooks or hosts",
              })
              .value(model.filter)
              .on("input", ({ value }) => LauncherPageMessage.Filtered({ value })),
        ),
        AsyncResult.isFailure(h.queries.hosts)
          ? h.p
              .class("launcher-error")
              .attr("role", "alert")
              .children("The gateway could not list the hosts.")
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
                      "Start a host on the gateway machine, then open a notebook here.",
                    ),
                    h.code
                      .class("md-mono")
                      .children("bun examples/hosts/arithmetic.ts"),
                  )
              : cards.length === 0
                ? h.p
                    .class("launcher-empty")
                    .attr("role", "status")
                    .children("No notebooks match your filter.")
                : h.div.class("host-grid").children(cards),
      ),
    );
  },
});
