/** Opens an import dialog for projects that accept data files. @module */
import { Command, Router, UiSchema } from "effect/ui";
import { Dialog } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Icon } from "@mori/design";
import * as Host from "@mori/view/Host";
import type * as Files from "@mori/protocol/Files";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { AppRoute, workspace } from "../routes.ts";

const Mode = Schema.Literals(["file", "url"]);
const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ChangedMode: { mode: Mode },
  ChangedProject: { project: Schema.String },
  ChoseFile: { file: Schema.NullOr(Schema.File) },
  Submitted: {
    project: Schema.String,
    url: Schema.String,
    filename: Schema.String,
    key: Schema.String,
  },
  Imported: { id: Schema.String },
  Failed: { message: Schema.String },
});

const initial = () => ({
  open: false,
  project: "",
  mode: "file" as const,
  file: null,
  last: null,
  error: "",
  pending: false,
});

/** The sentence that names the formats a project imports and its size limit. */
function accepted({ formats, max_bytes }: Files.Formats) {
  const labels = [...new Set(formats.map(({ label }) => label))];
  const listed =
    labels.length > 1
      ? labels.slice(0, -1).join(", ") + ", or " + labels.at(-1)
      : (labels[0] ?? "data");

  return `Choose a ${listed} file up to ${Math.floor(max_bytes / 1024 ** 2)} MiB.`;
}

/** Imports a local file or URL and opens the registered notebook. */
export const DataImport = Html.component({
  name: "DataImport",
  props: Schema.Struct({
    host: Schema.String,
    projects: Schema.Array(Host.Project),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    project: Schema.String,
    mode: Mode,
    file: Schema.NullOr(Schema.File),
    last: Schema.NullOr(Schema.Struct({ input: Schema.String, key: Schema.String })),
    error: Schema.String,
    pending: Schema.Boolean,
  }),
  message: Message,
  queries: {
    formats: {
      query: Host.FileFormats,
      args: ({ model, props }) =>
        model.open && model.project
          ? { host: props.host, project: model.project }
          : undefined,
      restore: false,
      dropPrevious: true,
    },
  },
  restore: false,
}).make({
  init: initial,
  update: {
    Opened: ($) => $.evolve({ open: true, project: $.props.projects[0]?.id ?? "" }),
    ChangedProject: ($, { project }) => $.evolve({ project, file: null, last: null }),
    Closed: ($) => ($.model.pending ? $.model : initial()),
    ChangedMode: ($, { mode }) =>
      mode === $.model.mode
        ? $.model
        : $.evolve({ mode, file: null, last: null, error: "" }),
    ChoseFile: ($, { file }) => $.evolve({ file, last: null, error: "" }),
    Submitted: ($, { project, url, filename, key }) => {
      if ($.model.pending || !$.props.projects.some(({ id }) => id === project)) {
        return $.model;
      }
      const file = $.model.file;
      const source =
        $.model.mode === "url"
          ? Host.ImportSource.Url({ url, filename })
          : file && Host.ImportSource.File({ file });
      if (!source) {
        return $.evolve({ error: "Choose a file to import." });
      }
      const input = JSON.stringify([project, url, filename]);
      const last = $.model.last?.input === input ? $.model.last : { input, key };
      return $.evolve({ last, error: "", pending: true }).run(
        Host.ImportFile.make({
          host: $.props.host,
          project,
          source,
          key: last.key,
        }).pipe(
          Command.match({
            onSuccess: (id) => Message.Imported({ id }),
            onFailure: (error) => Message.Failed({ message: error.message }),
          }),
        ),
      );
    },
    Imported: ($, { id }) =>
      $.set(initial()).run(
        Router.push(AppRoute, workspace($.props.host, id)).pipe(Command.asNoop),
      ),
    Failed: ($, { message }) => $.evolve({ pending: false, error: message }),
  },
  view: (h, { open, mode, error, pending }) => {
    const formats = AsyncResult.isSuccess(h.queries.formats)
      ? h.queries.formats.value
      : undefined;

    return Dialog(h, {
      props: { open },
      onEmit: {
        RequestedOpen: () => Message.Opened(),
        RequestedClose: () => Message.Closed(),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.children(
          dialog
            .trigger(Button(h, { variant: "quiet" }))
            .children(Icon(h, "import", 14), "Import data"),
          dialog.portal(h.div)?.children(
            dialog.backdrop(h.div.class("md-dialog-backdrop")),
            dialog.popup(h.div.class("md-dialog")).children(
              dialog.title(h.h2.class("md-heading")).children("Import data"),
              dialog
                .description(h.p.class("md-caption"))
                .children(
                  formats === undefined
                    ? "Reading the file types this project imports…"
                    : accepted(formats),
                ),
              h.form
                .class("data-import-form")
                .on("submit", ({ fields }) =>
                  Message.Submitted({
                    project: fields.project ?? h.props.projects[0]?.id ?? "",
                    url: fields.url?.trim() ?? "",
                    filename: fields.filename?.trim() ?? "",
                    key: crypto.randomUUID(),
                  }),
                )
                .children(
                  h.props.projects.length > 1 &&
                    h.label.class("md-field").children(
                      h.span.class("md-field-label").children("Project"),
                      h.select
                        .class("md-input")
                        .attr("name", "project")
                        .disabled(pending)
                        .on("change", ({ value }) =>
                          Message.ChangedProject({ project: value }),
                        )
                        .children(
                          h.props.projects.map((project) =>
                            h.option
                              .key(project.id)
                              .attr("value", project.id)
                              .children(project.name),
                          ),
                        ),
                    ),
                  h.div
                    .class("data-import-sources")
                    .attr("role", "group")
                    .attr("aria-label", "Data source")
                    .children(
                      Button(h, { variant: mode === "file" ? "secondary" : "quiet" })
                        .attr("type", "button")
                        .attr("aria-pressed", mode === "file" ? "true" : "false")
                        .disabled(pending)
                        .on("click", Message.ChangedMode({ mode: "file" }))
                        .children("File"),
                      Button(h, { variant: mode === "url" ? "secondary" : "quiet" })
                        .attr("type", "button")
                        .attr("aria-pressed", mode === "url" ? "true" : "false")
                        .disabled(pending)
                        .on("click", Message.ChangedMode({ mode: "url" }))
                        .children("URL"),
                    ),
                  mode === "file"
                    ? h.label.class("md-field").children(
                        h.span.class("md-field-label").children("Data file"),
                        h.input
                          .class("md-input")
                          .attrs({
                            type: "file",
                            accept: (formats?.formats ?? [])
                              .map(({ extension }) => extension)
                              .join(","),
                            required: "",
                          })
                          .disabled(pending || formats === undefined)
                          .on("change", ({ files }) =>
                            Message.ChoseFile({ file: files[0] ?? null }),
                          ),
                      )
                    : [
                        h.label.class("md-field").children(
                          h.span.class("md-field-label").children("File URL"),
                          h.input
                            .class("md-input")
                            .attrs({
                              name: "url",
                              type: "url",
                              required: "",
                              placeholder: "https://example.com/data.csv",
                            })
                            .disabled(pending),
                        ),
                        h.label
                          .class("md-field")
                          .children(
                            h.span
                              .class("md-field-label")
                              .children("Filename (optional)"),
                            h.input
                              .class("md-input")
                              .attr("name", "filename")
                              .disabled(pending),
                          ),
                        h.p
                          .class("md-caption")
                          .children(
                            "The URL must allow cross-origin reads from this page.",
                          ),
                      ],
                  error !== "" &&
                    h.p.class("form-error").attr("role", "alert").children(error),
                  h.div.class("dialog-actions").children(
                    dialog
                      .close(Button(h, { variant: "quiet" }))
                      .disabled(pending)
                      .children("Cancel"),
                    Button(h, { variant: "primary" })
                      .attr("type", "submit")
                      .disabled(pending)
                      .children(pending ? "Importing…" : "Import"),
                  ),
                ),
            ),
          ),
        ),
    });
  },
});
