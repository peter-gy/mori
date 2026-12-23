/** Edits an input declared by the current runtime. @module */
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Option, Schema } from "effect";
import { NumberControl } from "../../components/NumberControl.ts";
import "./inputs.css";

const Draft = Schema.Struct({ revision: Schema.Number, text: Schema.String });

const Message = UiSchema.TaggedEnum({
  Edited: { text: Schema.String },
  Submitted: {},
  Committed: { revision: Schema.Number, value: Schema.Json },
  Accepted: { binding: Snapshot.Binding },
  Failed: { error: Notebook.OperationFailed },
});

const Editor = Html.component({
  name: "BindingEditor",
  props: Schema.Struct({
    target: Notebook.Target,
    binding: Snapshot.Binding,
    writable: Schema.Boolean,
    /**
     * Whether the page shows the notebook as it is now. Until it does, the control
     * keeps what was typed and sends nothing.
     */
    ready: Schema.Boolean,
  }),
  model: Schema.Struct({
    draft: Schema.NullOr(Draft),
    sending: Schema.Boolean,
    accepted: Schema.NullOr(Snapshot.Binding),
    error: Schema.NullOr(Schema.String),
    retired: Schema.Boolean,
  }),
  message: Message,
  restore: false,
});

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

// An HTTP receipt can arrive before its stream event, or after a newer commit.
const latest = (binding: Snapshot.Binding, receipt: Snapshot.Binding | null) =>
  receipt !== null &&
  receipt.runtime_id === binding.runtime_id &&
  receipt.revision > binding.revision
    ? receipt
    : binding;

export const BindingEditor = Editor.make({
  init: () => ({
    draft: null,
    sending: false,
    accepted: null,
    error: null,
    retired: false,
  }),
  update: ($, message) => {
    const binding = latest($.props.binding, $.model.accepted);
    const commit = (revision: number, value: Schema.Json) =>
      !$.props.writable || !$.props.ready || $.model.sending || $.model.retired
        ? $.model
        : $.evolve({ sending: true, error: null }).run(
            Notebook.CommitBinding.make({
              target: $.props.target,
              id: binding.id,
              commit: { runtime_id: binding.runtime_id, revision, value },
            }).pipe(
              Command.match({
                onSuccess: (result) => Message.Accepted({ binding: result }),
                onFailure: (error) => Message.Failed({ error }),
              }),
            ),
          );
    return Message.match(message, {
      Edited: ({ text }) =>
        $.evolve({
          draft: { revision: $.model.draft?.revision ?? binding.revision, text },
          error: null,
        }),
      Submitted: () => {
        const draft = $.model.draft;
        if (draft === null) {
          return $.model;
        }
        if (binding.control.kind === "json") {
          const parsed = parseJson(draft.text);
          return Option.isSome(parsed)
            ? commit(draft.revision, parsed.value)
            : $.evolve({ error: "Enter a valid JSON value." });
        }
        return commit(draft.revision, draft.text);
      },
      Committed: ({ revision, value }) => commit(revision, value),
      Accepted: ({ binding: accepted }) =>
        $.evolve({ accepted, draft: null, sending: false, error: null }),
      Failed: ({ error }) =>
        $.evolve({
          draft: error.status === 412 ? null : $.model.draft,
          accepted: error.binding ? latest(binding, error.binding) : $.model.accepted,
          retired:
            error.binding === null ||
            (error.binding !== undefined &&
              error.binding.runtime_id !== binding.runtime_id),
          sending: false,
          error:
            error.status === 412
              ? "This input changed. Try again using its latest value."
              : (error.detail ?? error.title),
        }),
    });
  },
  view: (h, model) => {
    const binding = latest(h.props.binding, model.accepted);
    const disabled = !h.props.writable || model.sending || model.retired;
    const { control, id, revision, value } = binding;
    const field = () => {
      switch (control.kind) {
        case "number":
          if (!h.props.writable) {
            return h.output.attr("aria-label", id).children(String(value));
          }
          return (
            typeof value === "number" &&
            NumberControl(h, {
              key: id,
              props: {
                label: id,
                value,
                min: control.min,
                max: control.max,
                step: control.step,
                version: String(revision),
                disabled: model.retired,
                pending: !h.props.ready || model.sending,
                variant: "binding",
              },
              onEmit: {
                Committed: ({ version, value: next }) =>
                  Message.Committed({ revision: Number(version), value: next }),
              },
            })
          );
        case "boolean":
          return h.input
            .attrs({ type: "checkbox", "aria-label": id })
            .checked(value === true)
            .disabled(disabled || !h.props.ready)
            .on("change", ({ checked }) =>
              Message.Committed({ revision, value: checked }),
            );
        default: {
          const text =
            model.draft?.text ??
            (control.kind === "text" && typeof value === "string"
              ? value
              : JSON.stringify(value, null, 2));
          const edited = ({ value: input }: Html.ValuePayload) =>
            Message.Edited({ text: input });
          const entry = h.textarea
            .attrs({ rows: control.kind === "text" ? "1" : "3", "aria-label": id })
            .value(text)
            .disabled(disabled)
            .on("input", edited)
            .on(
              "keydown",
              ({ key, ctrl, meta }) =>
                key === "Enter" && (ctrl || meta) ? Message.Submitted() : undefined,
              { preventDefault: true },
            );
          return h.form
            .class("binding-entry")
            .on("submit", Message.Submitted())
            .children(
              entry,
              Button(h, { variant: "secondary", size: "sm" })
                .attr("type", "submit")
                .disabled(disabled || !h.props.ready || model.draft === null)
                .children("Apply"),
            );
        }
      }
    };
    return h.div
      .class("binding-row")
      .children(
        h.div
          .class("binding-label")
          .children(
            h.span.class("binding-name md-mono").children(id),
            control.kind === "number" &&
              h.span
                .class("binding-range")
                .children(`${control.min} to ${control.max} · step ${control.step}`),
          ),
        field(),
        model.error !== null &&
          h.p.class("binding-error").attr("role", "alert").children(model.error),
      );
  },
});
