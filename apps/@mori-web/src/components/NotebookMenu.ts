/** Opens and manages documents using the operations granted by their host. @module */
import { Command, Router, UiSchema } from "effect/ui";
import { Dialog, Menu } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Icon, Logo, isIconName } from "@mori/design";
import { LinkButton } from "@mori/design/Kit";
import { cellEngineLabel, cellLogo } from "../engines.ts";
import type { IconName } from "@mori/design";
import * as Host from "@mori/view/Host";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AppRoute, workspace } from "../routes.ts";
import { RuntimeBadge } from "./Status.ts";

const Action = Schema.Literals(["new", "rename", "duplicate", "delete", "close"]);
type Action = typeof Action.Type;
const actionOf = Schema.decodeUnknownOption(Action);

const labels = {
  new: "New document",
  rename: "Rename document",
  duplicate: "Duplicate document",
  delete: "Delete document",
  close: "Close document",
} satisfies Record<Action, string>;

const icons = {
  new: "new-document",
  rename: "rename",
  duplicate: "duplicate",
  delete: "trash",
  close: "close",
} satisfies Record<Action, IconName>;

const NotebookMenuMessage = UiSchema.TaggedEnum({
  RequestedOpenMenu: {},
  RequestedCloseMenu: {},
  PickedMenuItem: { value: Schema.String },
  RequestedCloseDialog: {},
  ChangedProject: { id: Schema.String },
  Submitted: { path: Schema.String, name: Schema.String },
  SucceededManageNotebook: { id: Schema.String, action: Action },
  FailedManageNotebook: { error: Host.NotebookActionFailed },
});

/** What the menu asks of the workspace it is in. */
export const NotebookMenuEvents = UiSchema.TaggedEnum({
  PickedRuntimeAction: { action: Schema.String },
});

const NotebookMenuProps = Schema.Struct({
  host: Schema.String,
  projects: Schema.Array(Host.Project),
  operations: Schema.Array(Schema.String),
  notebook: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      path: Schema.NullOr(Schema.String),
      project: Schema.String,
      operations: Schema.Array(Schema.String),
      sourceVisible: Schema.NullOr(Schema.Boolean),
      engines: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
  views: Schema.optional(Schema.Array(View.Info)),
  inWorkspace: Schema.optional(Schema.Boolean),
  panes: Schema.optional(Schema.String),
  /** The runtime's state and actions, for a header without room for their own menu. */
  runtime: Schema.optional(
    Schema.Struct({
      runtime: Schema.NullOr(Snapshot.Runtime),
      actions: Schema.Array(
        Schema.Struct({
          value: Schema.String,
          label: Schema.String,
          icon: Schema.String,
          disabled: Schema.Boolean,
        }),
      ),
    }),
  ),
});
type NotebookMenuProps = typeof NotebookMenuProps.Type;

const offered = ({
  operations,
  notebook,
  projects,
  inWorkspace,
}: NotebookMenuProps) => {
  const allows = (operation: string) =>
    operations.includes(operation) && notebook?.operations.includes(operation);

  const actions: Array<Action> = [];

  if (projects.length > 0 && (inWorkspace || notebook === undefined)) {
    actions.push("new");
  }
  if (allows("notebook.update")) {
    actions.push("rename");
  }
  if (
    operations.includes("notebook.edit") &&
    notebook !== undefined &&
    notebook.sourceVisible !== false &&
    projects.some(({ id }) => id === notebook.project)
  ) {
    actions.push("duplicate");
  }
  if (inWorkspace) {
    actions.push("close");
  }
  if (allows("notebook.delete")) {
    actions.push("delete");
  }

  return actions;
};

/** A runtime action's value among the menu's items. */
const runtimeValue = (action: string) => `runtime:${action}`;

const copyPath = (path: string) =>
  path.replace(/([^/\\]+?)(\.[^./\\]+)?$/, "$1 copy$2");

const close = () => Router.replace(AppRoute, AppRoute.Launcher()).pipe(Command.asNoop);
const openNotebook = ({ host, panes }: NotebookMenuProps, id: string) =>
  Router.push(AppRoute, workspace(host, id, { panes })).pipe(Command.asNoop);

const NotebookMenuModel = Schema.Struct({
  menu: Schema.Boolean,
  action: Schema.NullOr(Action),
  project: Schema.String,
  error: Schema.NullOr(Host.NotebookActionFailed),
  submitting: Schema.Boolean,
  renameBase: Schema.NullOr(
    Schema.Struct({ name: Schema.String, path: Schema.NullOr(Schema.String) }),
  ),
});

/** The launcher row menu, workspace menu, or project-scoped create button. */
export const NotebookMenu = Html.component({
  name: "NotebookMenu",
  props: NotebookMenuProps,
  model: NotebookMenuModel,
  message: NotebookMenuMessage,
  events: NotebookMenuEvents,
  restore: false,
}).make({
  init: () => ({
    menu: false,
    action: null,
    project: "",
    error: null,
    submitting: false,
    renameBase: null,
  }),
  update: {
    RequestedOpenMenu: ($) => $.evolve({ menu: true }),
    RequestedCloseMenu: ($) => $.evolve({ menu: false }),
    PickedMenuItem: ($, { value }) => {
      const runtime = $.props.runtime?.actions.find(
        (each) => runtimeValue(each.value) === value,
      );
      if (runtime !== undefined) {
        return $.evolve({ menu: false }).emit(
          NotebookMenuEvents.PickedRuntimeAction({ action: runtime.value }),
        );
      }
      const action = actionOf(value);

      if (action._tag === "None" || !offered($.props).includes(action.value)) {
        return $.evolve({ menu: false });
      }
      if (action.value === "close") {
        return $.evolve({ menu: false }).run(close());
      }
      const preferred = $.props.projects.find(
        ({ id }) => id === $.props.notebook?.project,
      );

      return $.evolve({
        menu: false,
        action: action.value,
        project: (preferred ?? $.props.projects[0])?.id ?? "",
        error: null,
        renameBase: action.value === "rename" ? ($.props.notebook ?? null) : null,
      });
    },
    RequestedCloseDialog: ($) =>
      $.model.submitting ? $.model : $.evolve({ action: null, error: null }),
    ChangedProject: ($, { id }) => $.evolve({ project: id, error: null }),
    Submitted: ($, { path, name }) => {
      const { props, model } = $;
      const { notebook } = props;
      const { action } = model;

      if (
        model.submitting ||
        model.error?.draft ||
        action === null ||
        !offered(props).includes(action)
      ) {
        return model;
      }

      let request: Host.NotebookAction;

      if (action === "new" || action === "duplicate") {
        const project = props.projects.find(({ id }) => id === model.project);

        if (
          project === undefined ||
          (project.root === null ? name.trim() === "" : path.trim() === "")
        ) {
          return $.evolve({
            error: new Host.NotebookActionFailed({
              message:
                project?.root === null
                  ? "Enter a document name."
                  : "Enter a project-relative path.",
              status: 400,
              draft: null,
            }),
          });
        }
        const location =
          project.root === null
            ? { project: project.id, name }
            : { project: project.id, path };

        if (action === "duplicate" && notebook === undefined) {
          return model;
        }
        request =
          action === "new"
            ? Host.NotebookAction.Create({ location })
            : Host.NotebookAction.Duplicate({ notebook: notebook?.id ?? "", location });
      } else if (
        notebook !== undefined &&
        action === "rename" &&
        model.renameBase !== null
      ) {
        const base = model.renameBase;

        if (name.trim() === "" || (base.path !== null && path.trim() === "")) {
          return $.evolve({
            error: new Host.NotebookActionFailed({
              message: "Enter a name and keep a path for a file-backed document.",
              status: 400,
              draft: null,
            }),
          });
        }
        const nextName = name === base.name ? undefined : name;
        const nextPath = base.path === null || path === base.path ? undefined : path;

        if (nextName === undefined && nextPath === undefined) {
          return $.evolve({ action: null });
        }
        request = Host.NotebookAction.Rename({
          notebook: notebook.id,
          name: nextName,
          path: nextPath,
        });
      } else if (notebook !== undefined && action === "delete") {
        request = Host.NotebookAction.Delete({ notebook: notebook.id });
      } else {
        return model;
      }

      return $.evolve({ submitting: true, error: null }).run(
        Host.ManageNotebook.make({ host: props.host, action: request }).pipe(
          Command.match({
            onSuccess: (id) =>
              NotebookMenuMessage.SucceededManageNotebook({ id, action }),
            onFailure: (error) => NotebookMenuMessage.FailedManageNotebook({ error }),
          }),
        ),
      );
    },
    SucceededManageNotebook: ($, { id, action }) => {
      const settled = $.evolve({ action: null, submitting: false });

      if (action === "new" || action === "duplicate") {
        return settled.run(openNotebook($.props, id));
      }

      return action === "delete" && $.props.inWorkspace
        ? settled.run(close())
        : settled;
    },
    FailedManageNotebook: ($, { error }) => $.evolve({ submitting: false, error }),
  },
  view: (h, model) => {
    const { notebook, inWorkspace } = h.props;
    const actions = offered(h.props);
    const views =
      notebook === undefined
        ? []
        : (h.props.views ?? []).map((view) => ({
            view,
            value: "view:" + view.id,
            href: AppRoute.print(
              workspace(h.props.host, notebook.id, { panes: view.id }),
            ),
          }));
    // A touch screen has no hover to fan out a row's engines, so the menu names them.
    const engines = inWorkspace
      ? []
      : (notebook?.engines ?? []).flatMap((engine) => {
          const logo = cellLogo(engine);
          return logo === undefined ? [] : [{ logo, label: cellEngineLabel(engine) }];
        });
    const runtime = h.props.runtime;
    const runtimeActions = runtime?.actions ?? [];
    const items = [
      ...runtimeActions.map(({ value, label, disabled }) => ({
        value: runtimeValue(value),
        label,
        disabled,
      })),
      ...views.map(({ view, value }) => ({ value, label: view.title })),
      ...actions.map((action) => ({ value: action, label: labels[action] })),
    ];

    if (items.length === 0 && model.action === null) {
      return h.div.attr("hidden", "");
    }
    const action = model.action;
    const project = h.props.projects.find(({ id }) => id === model.project);
    const creating = action === "new" || action === "duplicate";
    const withPath = creating
      ? project !== undefined && project.root !== null
      : model.renameBase?.path !== null && model.renameBase?.path !== undefined;
    const draft = model.error?.draft ?? null;
    // What keeps a document from being deleted, such as unsaved changes or a runtime, is
    // settled in the document, which the launcher does not show.
    const blocked =
      action === "delete" && !inWorkspace && model.error?.status === 409
        ? (notebook?.id ?? null)
        : null;
    const opened = draft ?? blocked;

    return h.div.class("notebook-open-menu").children(
      notebook === undefined && !inWorkspace
        ? Button(h, { variant: "quiet" })
            .on("click", NotebookMenuMessage.PickedMenuItem({ value: "new" }))
            .children(Icon(h, "new-document", 14), "New document")
        : Menu(h, {
            props: {
              open: model.menu,
              items,
              align: "end",
              side: "bottom",
              sideOffset: 4,
            },
            onEmit: {
              RequestedOpen: () => NotebookMenuMessage.RequestedOpenMenu(),
              RequestedClose: () => NotebookMenuMessage.RequestedCloseMenu(),
              Picked: ({ value }) => NotebookMenuMessage.PickedMenuItem({ value }),
              Highlighted: () => undefined,
              RequestedQuery: () => undefined,
              Settled: () => undefined,
            },
            view: (menu) =>
              h.div.class("notebook-menu-anchor").children(
                menu
                  .trigger({
                    element: h.button.class("md-icon-button").attrs({
                      type: "button",
                      "aria-label": inWorkspace
                        ? "Document actions"
                        : `Document actions for ${notebook?.name ?? ""}`,
                      title: inWorkspace ? "Document actions" : "Open in a view",
                    }),
                  })
                  .children(Icon(h, "more", 18)),
                menu.positioner(h.div.class("md-positioner")).children(
                  menu
                    .popup(
                      h.div.class(views.length > 0 ? "md-popup view-menu" : "md-popup"),
                    )
                    .children(
                      model.menu &&
                        engines.length > 1 &&
                        h.ul
                          .class("menu-engines")
                          .attr("aria-hidden", "true")
                          .children(
                            engines.map(({ logo, label }) =>
                              h.li
                                .class("engine-chip")
                                .children(
                                  h.span.class("logo-tile").children(Logo(h, logo, 14)),
                                  label,
                                ),
                            ),
                          ),
                      model.menu &&
                        runtime !== undefined &&
                        h.div
                          .class("menu-runtime")
                          .children(
                            RuntimeBadge(h, runtime.runtime),
                            runtime.runtime !== null &&
                              runtime.runtime.message !== null &&
                              h.p
                                .class("runtime-message md-caption")
                                .children(runtime.runtime.message),
                          ),
                      model.menu &&
                        runtimeActions.map(({ value, label, icon }) =>
                          menu
                            .item({
                              element: h.div.class("md-option"),
                              value: runtimeValue(value),
                            })
                            .children(
                              isIconName(icon) && Icon(h, icon, 16),
                              h.span.class("md-option-text").children(label),
                            ),
                        ),
                      model.menu &&
                        runtime !== undefined &&
                        h.div.class("md-separator"),
                      model.menu &&
                        views.map(({ view, value, href }) =>
                          menu
                            .linkItem({
                              element: h.a.class("md-option").attr("href", href),
                              value,
                              closeOnClick: true,
                            })
                            .children(
                              isIconName(view.icon) && Icon(h, view.icon, 16),
                              h.span
                                .class("md-option-text")
                                .children(
                                  h.span.children(view.title),
                                  h.span
                                    .class("md-option-hint")
                                    .children(view.description),
                                ),
                            ),
                        ),
                      model.menu &&
                        actions.map((value) =>
                          menu
                            .item({
                              element: h.div
                                .class("md-option")
                                .attr(
                                  "data-tone",
                                  value === "delete" ? "danger" : undefined,
                                ),
                              value,
                            })
                            .children(Icon(h, icons[value], 16), labels[value]),
                        ),
                    ),
                ),
              ),
          }),
      Dialog(h, {
        props: { open: action !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => NotebookMenuMessage.RequestedCloseDialog(),
          Settled: () => undefined,
        },
        view: (dialog) =>
          h.div.children(
            dialog.portal(h.div)?.children(
              dialog.backdrop(h.div.class("md-dialog-backdrop")),
              dialog.popup(h.div.class("md-dialog")).children(
                dialog
                  .title(h.h2.class("md-heading"))
                  .children(action === null ? "" : labels[action]),
                action === "delete" &&
                  dialog
                    .description(h.p.class("md-caption"))
                    .children(
                      `Delete “${notebook?.name ?? ""}”${notebook?.path ? ` at ${notebook.path}` : ""}? This cannot be undone.`,
                    ),
                action === "duplicate" &&
                  dialog
                    .description(h.p.class("md-caption"))
                    .children(
                      `Copies cells and their settings into ${project?.name ?? "the same project"}. The copy starts with a fresh runtime.`,
                    ),
                creating &&
                  project !== undefined &&
                  action === "new" &&
                  dialog
                    .description(h.p.class("md-caption"))
                    .children(
                      project.root === null
                        ? "This project creates documents by name."
                        : "The path is relative to the project root.",
                    ),
                h.form
                  .class("notebook-action-form")
                  .on("submit", ({ entries }) => {
                    const value = (key: string) =>
                      entries.find(([name]) => name === key)?.[1];

                    return NotebookMenuMessage.Submitted({
                      path: String(value("path") ?? ""),
                      name: String(value("name") ?? ""),
                    });
                  })
                  .children(
                    action === "new" &&
                      project !== undefined &&
                      h.label.class("md-field").children(
                        h.span.class("md-field-label").children("Project"),
                        h.select
                          .class("md-input")
                          .disabled(model.submitting)
                          .on("change", ({ value }) =>
                            NotebookMenuMessage.ChangedProject({ id: value }),
                          )
                          .children(
                            h.props.projects.map(({ id, name, root }) =>
                              h.option
                                .key(id)
                                .attrs({
                                  value: id,
                                  selected: id === project.id ? "" : undefined,
                                })
                                .children(root === null ? name : `${name} · ${root}`),
                            ),
                          ),
                      ),
                    draft === null &&
                      action !== null &&
                      action !== "delete" &&
                      (!withPath || action === "rename") &&
                      h.label.class("md-field").children(
                        h.span.class("md-field-label").children("Name"),
                        h.input
                          .key(action)
                          .class("md-input")
                          .attrs({
                            name: "name",
                            required: "",
                            autocomplete: "off",
                            value:
                              action === "new"
                                ? ""
                                : action === "duplicate"
                                  ? `${notebook?.name ?? ""} copy`
                                  : (model.renameBase?.name ?? ""),
                          }),
                      ),
                    draft === null &&
                      action !== null &&
                      action !== "delete" &&
                      withPath &&
                      h.label.class("md-field").children(
                        h.span.class("md-field-label").children("Path"),
                        h.input
                          .key(action)
                          .class("md-input")
                          .attrs({
                            name: "path",
                            required: "",
                            autocomplete: "off",
                            value:
                              action === "new"
                                ? ""
                                : action === "duplicate"
                                  ? copyPath(notebook?.path ?? notebook?.name ?? "")
                                  : (model.renameBase?.path ?? ""),
                          }),
                      ),
                    model.error !== null &&
                      h.p
                        .class("form-error")
                        .attr("role", "alert")
                        .children(model.error.message),
                    h.div.class("dialog-actions").children(
                      dialog
                        .close(Button(h, { variant: "quiet" }))
                        .disabled(model.submitting)
                        .children(draft === null ? "Cancel" : "Dismiss"),
                      opened !== null
                        ? LinkButton(h, { variant: "secondary" })
                            .attr(
                              "href",
                              AppRoute.print(
                                workspace(h.props.host, opened, {
                                  panes: h.props.panes,
                                }),
                              ),
                            )
                            .children(
                              draft === null
                                ? "Open the document"
                                : "Open the created document",
                            )
                        : Button(h, { variant: "primary" })
                            .attrs({
                              type: "submit",
                              "data-tone": action === "delete" ? "danger" : undefined,
                            })
                            .disabled(model.submitting)
                            .children(
                              model.submitting
                                ? "Working…"
                                : action === null
                                  ? ""
                                  : labels[action],
                            ),
                    ),
                  ),
              ),
            ),
          ),
      }),
    );
  },
});
