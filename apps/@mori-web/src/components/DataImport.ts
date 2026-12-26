/** Opens an import dialog for projects that accept data files. @module */
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Dialog, FileDrop, FileDropRejectReason } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import * as Popup from "@mori/design/Popup";
import { Button, Icon } from "@mori/design";
import * as Host from "@mori/view/Host";
import * as Manage from "@mori/view/Manage";
import type * as Files from "@mori/protocol/Files";
import { ByteSize, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { AppRoute, workspace } from "../routes.ts";
import "./data-import.css";

const Mode = Schema.Literals(["file", "url"]);
const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ChangedMode: { mode: Mode },
  ChangedProject: { project: Schema.String },
  ChoseFile: { file: Schema.File },
  RefusedFile: { reason: FileDropRejectReason, name: Schema.String },
  Submitted: {
    project: Schema.String,
    url: Schema.String,
    filename: Schema.String,
  },
  Imported: { id: Schema.String },
  Failed: { message: Schema.String },
});

const initial = () => ({
  open: false,
  project: "",
  mode: "file" as const,
  file: null,
  error: "",
  pending: false,
});

/** A file's size as a person reads it, such as `12.4 MiB`. */
const sizeOf = (bytes: number) => {
  const mebibytes = bytes / 1024 ** 2;
  return mebibytes >= 1
    ? `${mebibytes.toFixed(mebibytes < 10 ? 1 : 0)} MiB`
    : `${Math.max(1, Math.round(bytes / 1024))} KiB`;
};

const opened = (props: { readonly projects: ReadonlyArray<Host.Project> }) => ({
  ...initial(),
  open: true,
  project: props.projects[0]?.id ?? "",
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

const DataImportNoDeps = Html.component({
  name: "DataImport",
  props: Schema.Struct({
    host: Schema.String,
    projects: Schema.Array(Host.Project),
    /** Whether a person already pressed the button that stood here, so it starts open. */
    pressed: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    project: Schema.String,
    mode: Mode,
    file: Schema.NullOr(Schema.File),
    error: Schema.String,
    pending: Schema.Boolean,
  }),
  message: Message,
  queries: {
    formats: {
      query: Manage.FileFormats,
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
  init: ($) => ($.props.pressed === true ? opened($.props) : initial()),
  update: {
    Opened: ($) => opened($.props),
    ChangedProject: ($, { project }) => $.evolve({ project, file: null }),
    Closed: ($) => ($.model.pending ? $.model : initial()),
    ChangedMode: ($, { mode }) =>
      mode === $.model.mode ? $.model : $.evolve({ mode, file: null, error: "" }),
    ChoseFile: ($, { file }) => $.evolve({ file, error: "" }),
    RefusedFile: ($, { reason, name }) =>
      $.evolve({
        error:
          reason === "file-too-large"
            ? `${name} is larger than this project imports.`
            : reason === "too-many-files"
              ? "Choose one file at a time."
              : `This project does not import files like ${name}.`,
      }),
    Submitted: ($, { project, url, filename }) => {
      if ($.model.pending || !$.props.projects.some(({ id }) => id === project)) {
        return $.model;
      }
      const file = $.model.file;
      const source =
        $.model.mode === "url"
          ? Manage.ImportSource.Url({ url, filename })
          : file && Manage.ImportSource.File({ file });
      if (!source) {
        return $.evolve({ error: "Choose a file to import." });
      }
      return $.evolve({ error: "", pending: true }).run(
        Manage.ImportFile.make({
          host: $.props.host,
          project,
          source,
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
  view: (h, { open, mode, file, error, pending }) => {
    const formats = AsyncResult.isSuccess(h.queries.formats)
      ? h.queries.formats.value
      : undefined;
    const keep = Popup.keeper(h);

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
              ...keep("dialog", dialog, () => [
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
                      ? FileDrop(h, {
                          props: {
                            accept: (formats?.formats ?? []).map(
                              ({ extension }) => extension,
                            ),
                            ...(formats !== undefined && {
                              maxSize: ByteSize.bytes(formats.max_bytes),
                            }),
                            disabled: pending || formats === undefined,
                          },
                          onEmit: {
                            Picked: ({ files: [chosen] }) =>
                              chosen && Message.ChoseFile({ file: chosen }),
                            Rejected: ({ reason, files: [refused] }) =>
                              Message.RefusedFile({
                                reason,
                                name: refused?.name ?? "",
                              }),
                          },
                          view: (drop) =>
                            drop
                              .root(
                                drop.trigger(
                                  h.button
                                    .class("data-import-file")
                                    .attr(
                                      "data-chosen",
                                      file === null ? undefined : "",
                                    ),
                                ),
                              )
                              .children(
                                Icon(h, file === null ? "import" : "check", 18),
                                file === null
                                  ? h.span.children(
                                      "Choose a data file, or drop it here",
                                    )
                                  : h.span.children(
                                      h.span
                                        .class("data-import-name")
                                        .children(file.name),
                                      h.small.children(`${sizeOf(file.size)} · change`),
                                    ),
                              ),
                        })
                      : [
                          h.label.class("md-field").children(
                            h.span.class("md-field-label").children("File URL"),
                            h.input
                              .class("md-input")
                              .attrs({
                                name: "url",
                                type: "url",
                                inputmode: "url",
                                autocapitalize: "off",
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
                    // The browser doesn't tell how much of an upload has arrived.
                    pending &&
                      h.div
                        .class("data-import-progress")
                        .attr("role", "status")
                        .children(
                          h.progress.attr("aria-hidden", "true"),
                          h.span.children(
                            file === null
                              ? "Fetching the file and sending it to the host…"
                              : `Sending ${file.name}, ${sizeOf(file.size)}, to the host…`,
                          ),
                        ),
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
              ]),
            ),
          ),
        ),
    });
  },
});

/** Imports a local file or URL and opens the registered notebook. */
export const DataImport = DataImportNoDeps.pipe(
  Component.provide(Layer.mergeAll(Manage.ImportFile.layer, Manage.FileFormats.layer)),
);
