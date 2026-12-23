/**
 * Edits a literal in the source document and runs the revision the host accepts, when
 * the cell runs on an edit as `Snapshot.runsOnEdit` says. A manual cell, such as an
 * HTTP POST, keeps its edit and waits for someone to run it.
 *
 * @module
 */
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";
import { failure, notice } from "../../components/Notice.ts";
import { NumberControl } from "../../components/NumberControl.ts";
import { SaveDecisionProvider, decide } from "../../components/SaveDecision.ts";
import "./inputs.css";

const Scalar = Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]);

const Message = UiSchema.TaggedEnum({
  Committed: { value: Scalar, version: Schema.String },
  EditedText: { text: Schema.String, version: Schema.String },
  SubmittedText: {},
  SucceededEdit: { version: Schema.String, accepted: Notebook.Accepted },
  FailedEdit: { version: Schema.String, error: Notebook.OperationFailed },
  AdmittedRun: { etag: Schema.String },
  FailedRun: { etag: Schema.String, error: Notebook.OperationFailed },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
});

/** Renders a literal the host declared and guards its edits with the cell etag. */
export const SourceParameter = Html.component({
  name: "SourceParameter",
  props: Schema.Struct({
    target: Notebook.Target,
    cell: Snapshot.Cell,
    parameter: Snapshot.Parameter,
    writable: Schema.Boolean,
    /**
     * Whether the page shows the notebook as it is now. Until it does, the control
     * keeps what was typed and sends nothing.
     */
    ready: Schema.Boolean,
    /** Whether the page may run cells. A manual or disabled cell still waits. */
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
    const commit = (value: typeof Scalar.Type, version: string) => {
      if (
        !$.props.writable ||
        !$.props.ready ||
        $.model.sending ||
        $.model.awaitingStream === cell.etag ||
        cell.code === null
      ) {
        return $.model;
      }
      const code = Snapshot.withParameter(cell.code, parameter, value);
      if (code === undefined) {
        return $.evolve({ error: "This value does not fit the literal." });
      }
      if (code === cell.code) {
        return $.evolve({ draft: null, error: null });
      }
      return $.evolve({ sending: true, error: null }).run(
        Notebook.Edit.make({
          target,
          read: { cells: { [cell.id]: version }, order: null, appConfig: null },
          changes: [
            { kind: "set_parameter", cell: cell.id, name: parameter.name, value },
          ],
        }).pipe(
          Command.match({
            onSuccess: (accepted) => Message.SucceededEdit({ version, accepted }),
            onFailure: (error) => Message.FailedEdit({ version, error }),
          }),
        ),
      );
    };

    const save = (etag: string) =>
      $.props.save
        ? [
            Notebook.Save.make({ target, etag }).pipe(
              Command.match({
                onSuccess: () => Component.noop,
                onFailure: (error) => Message.FailedSave({ etag, error }),
              }),
            ),
          ]
        : [];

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
        return commit(draft.text, draft.version);
      },
      SucceededEdit: ({ version, accepted }) => {
        const etag = Notebook.acceptedEtag(accepted, cell.id);
        const next = $.evolve({
          sending: false,
          awaitingStream: etag === version ? null : version,
          draft: null,
        });
        // The host admits the run before the save, which can change cell revisions.
        return $.props.run && Snapshot.runsOnEdit(cell) && etag !== undefined
          ? next.run(
              Notebook.Run.make({ target, cells: [{ id: cell.id, etag }] }).pipe(
                Command.match({
                  onSuccess: () => Message.AdmittedRun({ etag: accepted.document }),
                  onFailure: (error) =>
                    Message.FailedRun({ etag: accepted.document, error }),
                }),
              ),
            )
          : next.run(...save(accepted.document));
      },
      AdmittedRun: ({ etag }) => $.run(...save(etag)),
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
      FailedRun: ({ etag, error }) =>
        $.send(ToastProvider, notice(failure(error))).run(...save(etag)),
      FailedSave: ({ etag, error }) =>
        $.send(SaveDecisionProvider, decide(target, etag, error)),
    });
  },
  view: (h, model) => {
    const { parameter, cell, writable, ready } = h.props;
    const { name, literal } = parameter;
    const version = cell.etag;
    const disabled = !writable || model.sending || model.awaitingStream === version;
    const field = () => {
      if (!writable) {
        return h.output
          .class("md-mono")
          .attr("aria-label", name)
          .children(literal.kind === "text" ? literal.value : String(literal.value));
      }
      if (literal.kind === "number") {
        const nudge = (direction: 1 | -1) => {
          const stepped = Snapshot.step(literal, direction);
          return h.button
            .class("nudge")
            .attrs({
              type: "button",
              "aria-label": (direction === 1 ? "Increase " : "Decrease ") + name,
            })
            .disabled(disabled || !ready || stepped === literal.value)
            .on("click", Message.Committed({ version, value: stepped }))
            .children(direction === 1 ? "+" : "−");
        };
        return h.span.class("nudge-group").children(
          nudge(-1),
          h.span.class("nudge-value").children(
            NumberControl(h, {
              props: {
                label: name,
                value: literal.value,
                version,
                disabled: !writable,
                pending: !ready || model.sending || model.awaitingStream === version,
                step: literal.integer
                  ? 1
                  : Number((Math.abs(literal.value) * 0.01 || 0.01).toPrecision(2)),
                variant: "nudge",
              },
              onEmit: { Committed: Message.Committed },
            }),
          ),
          nudge(1),
        );
      }
      if (literal.kind === "boolean") {
        return h.input
          .attrs({ type: "checkbox", "aria-label": name })
          .checked(literal.value)
          .disabled(disabled || !ready)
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
            .value(model.draft?.text ?? literal.value)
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
            .disabled(disabled || !ready || model.draft === null)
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
