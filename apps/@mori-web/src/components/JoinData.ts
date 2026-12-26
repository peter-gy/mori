/** Opens a SQL notebook over two sources already admitted by a project. @module */
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Dialog } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Popup from "@mori/design/Popup";
import { Button, Icon } from "@mori/design";
import type * as Sql from "@mori/protocol/Sql";
import * as Host from "@mori/view/Host";
import * as Manage from "@mori/view/Manage";
import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { AppRoute } from "../routes.ts";
import "./data-import.css";

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ChangedProject: { project: Schema.String },
  ChoseLeft: { left: Schema.String },
  Submitted: { right: Schema.String },
  Joined: { notebook: Schema.String },
  Failed: { message: Schema.String },
});

const Def = Html.component({
  name: "JoinData",
  props: Schema.Struct({
    host: Schema.String,
    projects: Schema.Array(Host.Project),
    /** Whether a person already pressed the button that stood here, so it starts open. */
    pressed: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    project: Schema.String,
    left: Schema.String,
    error: Schema.String,
  }),
  message: Message,
  queries: {
    sources: {
      query: Manage.SqlSources,
      args: ({ model, props }) =>
        model.open && model.project
          ? { host: props.host, project: model.project }
          : undefined,
      restore: false,
      dropPrevious: true,
    },
  },
});

const sourceLabel = (source: Sql.Source) =>
  (source.path ?? source.name) +
  " · " +
  (source.dialect === "duckdb" ? "DuckDB" : "SQLite") +
  (source.mode === "snapshot" ? " snapshot" : "");

export const JoinData = Def.make({
  init: ($) => ({
    open: $.props.pressed === true,
    project: $.props.projects[0]?.id ?? "",
    left: "",
    error: "",
  }),
  update: {
    Opened: ($) =>
      $.evolve({
        open: true,
        project: $.props.projects[0]?.id ?? "",
        left: "",
        error: "",
      }),
    Closed: ($) => $.evolve({ open: false }),
    ChangedProject: ($, { project }) => $.evolve({ project, left: "", error: "" }),
    ChoseLeft: ($, { left }) => $.evolve({ left, error: "" }),
    Submitted: ($, { right }) => {
      const { project, left } = $.model;
      const sources = AsyncResult.isSuccess($.queries.sources)
        ? $.queries.sources.value
        : [];
      const source = sources.find((item) => item.id === left);
      if (
        !source ||
        !sources.some(
          (item) =>
            item.id === right && item.id !== left && item.dialect === source.dialect,
        )
      ) {
        return $.evolve({
          error: "Choose two different data sources served by the same engine.",
        });
      }
      return $.evolve({ error: "" }).run(
        Manage.JoinSources.make({
          host: $.props.host,
          project,
          left,
          right,
        }).pipe(
          Command.match({
            onSuccess: (notebook) => Message.Joined({ notebook }),
            onFailure: (error) => Message.Failed({ message: error.message }),
          }),
        ),
      );
    },
    Joined: ($, { notebook }) =>
      $.evolve({ open: false }).run(
        Router.push(
          AppRoute,
          AppRoute.Workspace({
            params: { host: $.props.host, notebook },
            search: { panes: "database,notebook", cell: "join" },
          }),
        ).pipe(Command.asNoop),
      ),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, { open, project, left, error }) => {
    const loading = AsyncResult.isInitial(h.queries.sources);
    const sources = AsyncResult.isSuccess(h.queries.sources)
      ? h.queries.sources.value
      : [];
    const eligible = sources.filter((source) =>
      sources.some(
        (other) => other.id !== source.id && other.dialect === source.dialect,
      ),
    );
    const first = eligible.find((source) => source.id === left);
    const second = first
      ? eligible.filter(
          (source) => source.id !== first.id && source.dialect === first.dialect,
        )
      : [];
    const busy = h.isRunning(Manage.JoinSources);
    const keep = Popup.keeper(h);
    return Dialog(h, {
      props: { open },
      onEmit: {
        RequestedOpen: () => Message.Opened(),
        RequestedClose: () => (busy ? undefined : Message.Closed()),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.children(
          dialog
            .trigger(Button(h, { variant: "quiet" }))
            .children(Icon(h, "join", 14), "Join data"),
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div.class("md-dialog-backdrop")),
            dialog.popup(h.div.class("md-dialog")).children(
              ...keep("dialog", dialog, () => [
                dialog.title(h.h2.class("md-heading")).children("Join data"),
                dialog
                  .description(h.p.class("md-caption"))
                  .children(
                    "Choose two project sources served by the same engine. The new document opens both read-only.",
                  ),
                h.form
                  .class("data-import-form")
                  .on("submit", ({ fields }) =>
                    Message.Submitted({
                      right: fields.right ?? "",
                    }),
                  )
                  .children(
                    h.props.projects.length > 1 &&
                      h.label.class("md-field").children(
                        h.span.class("md-field-label").children("Project"),
                        h.select
                          .class("md-input")
                          .value(project)
                          .disabled(busy)
                          .on("change", ({ value }) =>
                            Message.ChangedProject({ project: value }),
                          )
                          .children(
                            h.props.projects.map((item) =>
                              h.option
                                .key(item.id)
                                .attr("value", item.id)
                                .children(item.name),
                            ),
                          ),
                      ),
                    eligible.length === 0
                      ? h.p
                          .class("md-caption")
                          .children(
                            loading
                              ? "Reading project sources…"
                              : AsyncResult.isSuccess(h.queries.sources)
                                ? "This project needs two data documents served by the same engine."
                                : "Could not read the project sources.",
                          )
                      : [
                          h.label.class("md-field").children(
                            h.span.class("md-field-label").children("Source 1"),
                            h.select
                              .class("md-input")
                              .attr("required", "")
                              .value(left)
                              .disabled(busy)
                              .on("change", ({ value }) =>
                                Message.ChoseLeft({ left: value }),
                              )
                              .children(
                                h.option.attr("value", "").children("Choose a source"),
                                eligible.map((item) =>
                                  h.option
                                    .key(item.id)
                                    .attr("value", item.id)
                                    .children(sourceLabel(item)),
                                ),
                              ),
                          ),
                          h.label.class("md-field").children(
                            h.span.class("md-field-label").children("Source 2"),
                            h.select
                              .key(left)
                              .class("md-input")
                              .attrs({ name: "right", required: "" })
                              .disabled(!first || busy)
                              .children(
                                h.option.attr("value", "").children("Choose a source"),
                                second.map((item) =>
                                  h.option
                                    .key(item.id)
                                    .attr("value", item.id)
                                    .children(sourceLabel(item)),
                                ),
                              ),
                          ),
                        ],
                    // The field cuts off a long path, so the whole of it stands here.
                    first !== undefined &&
                      sourceLabel(first).length > 32 &&
                      h.p
                        .class("data-import-choice")
                        .children(`Source 1 is ${first.path ?? first.name}.`),
                    error !== "" &&
                      h.p.class("form-error").attr("role", "alert").children(error),
                    h.div.class("dialog-actions").children(
                      dialog
                        .close(Button(h, { variant: "quiet" }))
                        .disabled(busy)
                        .children("Cancel"),
                      Button(h, { variant: "primary" })
                        .attr("type", "submit")
                        .disabled(!first || busy)
                        .children(busy ? "Opening…" : "Open join document"),
                    ),
                  ),
              ]),
            ),
          ),
        ),
    });
  },
}).pipe(
  Component.provide(Layer.mergeAll(Manage.SqlSources.layer, Manage.JoinSources.layer)),
);
