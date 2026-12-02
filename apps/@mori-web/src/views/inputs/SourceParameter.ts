/** Edits a literal in the source document and runs the revision the host accepts. @module */
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { ToastProvider } from "@effect/ui-kit";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Option, Schema } from "effect";
import { failure, notice } from "../../components/Notice.ts";
import { NumberControl } from "../../components/NumberControl.ts";
import { SaveDecisionProvider, decide } from "../../components/SaveDecision.ts";
import "./inputs.css";

const Scalar = Schema.Union([
  Schema.Finite,
  Schema.Boolean,
  Schema.String,
  Schema.Null,
]);
const parseScalar = Schema.decodeUnknownOption(Schema.fromJsonString(Scalar));

const Message = UiSchema.TaggedEnum({
  Committed: { value: Scalar, version: Schema.String },
  EditedText: { text: Schema.String, version: Schema.String },
  SubmittedText: {},
  SucceededEdit: { version: Schema.String, accepted: Notebook.Accepted },
  FailedEdit: { version: Schema.String, error: Notebook.OperationFailed },
  FailedRun: { error: Notebook.OperationFailed },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
});

/** Renders a source assignment and guards its edits with the cell etag. */
export const SourceParameter = Html.component({
  name: "SourceParameter",
  props: Schema.Struct({
    target: Notebook.Target,
    cell: Snapshot.Cell,
    parameter: Snapshot.Parameter,
    writable: Schema.Boolean,
    run: Schema.Boolean,
    save: Schema.Boolean,
  }),
  model: Schema.Struct({
    sending: Schema.Boolean,
    awaitingStream: Schema.NullOr(Schema.String),
    draft: Schema.NullOr(
      Schema.Struct({ version: Schema.String, text: Schema.String }),
    ),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: () => ({ sending: false, awaitingStream: null, draft: null, error: null }),
  update: ($, message) => {
    const { target, cell, parameter } = $.props;
    const commit = (value: Snapshot.Parameter["value"], version: string) => {
      if (
        !$.props.writable ||
        $.model.sending ||
        $.model.awaitingStream === cell.etag ||
        cell.code === null
      ) {
        return $.model;
      }
      const code = Snapshot.withParameter(cell.code, parameter.name, value);
      if (code === cell.code) {
        return $.evolve({ draft: null, error: null });
      }
      return $.evolve({ sending: true, error: null }).run(
        Notebook.Edit.make({
          target,
          changes: [Notebook.replace(cell, code, version)],
        }).pipe(
          Command.match({
            onSuccess: (accepted) => Message.SucceededEdit({ version, accepted }),
            onFailure: (error) => Message.FailedEdit({ version, error }),
          }),
        ),
      );
    };

    return Message.match(message, {
      Committed: ({ value, version }) => commit(value, version),
      EditedText: ({ text, version }) =>
        $.evolve({
          draft: { version: $.model.draft?.version ?? version, text },
          error: null,
        }),
      SubmittedText: () => {
        const draft = $.model.draft;
        if (draft === null) {
          return $.model;
        }
        if (parameter.value !== null) {
          return commit(draft.text, draft.version);
        }
        const parsed = parseScalar(draft.text);
        return Option.isSome(parsed)
          ? commit(parsed.value, draft.version)
          : $.evolve({ error: "Enter a JSON string, number, boolean, or null." });
      },
      SucceededEdit: ({ version, accepted }) => {
        const etag = Notebook.acceptedEtag(accepted, cell.id);
        const next = $.evolve({
          sending: false,
          awaitingStream: etag === version ? null : version,
          draft: null,
        });
        const run =
          $.props.run && etag !== undefined
            ? [
                Notebook.Run.make({ target, cells: [{ id: cell.id, etag }] }).pipe(
                  Command.match({
                    onSuccess: () => Component.noop,
                    onFailure: (error) => Message.FailedRun({ error }),
                  }),
                ),
              ]
            : [];
        const save = $.props.save
          ? [
              Notebook.Save.make({ target, etag: accepted.document }).pipe(
                Command.match({
                  onSuccess: () => Component.noop,
                  onFailure: (error) =>
                    Message.FailedSave({ etag: accepted.document, error }),
                }),
              ),
            ]
          : [];
        return next.run(...run, ...save);
      },
      FailedEdit: ({ version, error }) =>
        $.evolve({
          sending: false,
          awaitingStream: error.status === 412 ? version : null,
          draft: error.status === 412 ? null : $.model.draft,
          error:
            error.status === 412
              ? "This cell changed. Try again using its latest value."
              : (error.detail ?? error.title),
        }),
      FailedRun: ({ error }) => $.send(ToastProvider, notice(failure(error))),
      FailedSave: ({ etag, error }) =>
        $.send(SaveDecisionProvider, decide(target, etag, error)),
    });
  },
  view: (h, model) => {
    const { parameter, cell, writable } = h.props;
    const { name, value } = parameter;
    const version = cell.etag;
    const disabled = !writable || model.sending || model.awaitingStream === version;
    const field = () => {
      if (!writable) {
        return h.output
          .class("md-mono")
          .attr("aria-label", name)
          .children(parameter.literal);
      }
      if ("integer" in parameter) {
        const nudge = (direction: 1 | -1) => {
          const stepped = Snapshot.step(parameter, direction);
          return h.button
            .class("nudge")
            .attrs({
              type: "button",
              "aria-label": (direction === 1 ? "Increase " : "Decrease ") + name,
            })
            .disabled(disabled || stepped === parameter.value)
            .on("click", Message.Committed({ version, value: stepped }))
            .children(direction === 1 ? "+" : "−");
        };
        return h.span.class("nudge-group").children(
          nudge(-1),
          h.span.class("nudge-value").children(
            NumberControl(h, {
              props: {
                label: name,
                value: parameter.value,
                version,
                disabled: !writable,
                pending: model.sending || model.awaitingStream === version,
                step: parameter.integer
                  ? 1
                  : Number((Math.abs(parameter.value) * 0.01 || 0.01).toPrecision(2)),
              },
              onEmit: { Committed: Message.Committed },
            }),
          ),
          nudge(1),
        );
      }
      if (typeof value === "boolean") {
        return h.input
          .attrs({ type: "checkbox", "aria-label": name })
          .checked(value)
          .disabled(disabled)
          .on("change", ({ checked }) =>
            Message.Committed({ value: checked, version }),
          );
      }
      return h.form
        .class("binding-entry")
        .on("submit", Message.SubmittedText())
        .children(
          h.textarea
            .attrs({ rows: "1", "aria-label": name })
            .value(model.draft?.text ?? String(value))
            .disabled(disabled)
            .on("input", ({ value: text }) => Message.EditedText({ text, version }))
            .on(
              "keydown",
              ({ key, ctrl, meta }) =>
                key === "Enter" && (ctrl || meta) ? Message.SubmittedText() : undefined,
              { preventDefault: true },
            ),
          Button(h, { variant: "secondary", size: "sm" })
            .attr("type", "submit")
            .disabled(disabled || model.draft === null)
            .children("Apply"),
        );
    };
    return h.div
      .class("nb-param")
      .children(
        h.code.class("nb-param-name").children(name),
        field(),
        model.error !== null &&
          h.p.class("binding-error").attr("role", "alert").children(model.error),
      );
  },
});
