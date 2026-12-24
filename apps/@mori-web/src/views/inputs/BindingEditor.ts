/**
 * Edits an input declared by the current runtime.
 *
 * The app holds the person's changes in `Sent.ts`, so the last value stays on screen and
 * goes out also when this control or the page goes. Text the host refused stays in its
 * field.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Option, Schema } from "effect";
import { NumberControl } from "../../components/NumberControl.ts";
import * as Sent from "../notebook/Sent.ts";
import * as ValueWrites from "./ValueWrites.ts";
import { Revision } from "./Writes.ts";
import "./inputs.css";

/** Typed text and the revision it was typed over. */
const Draft = Schema.Struct({
  seen: Revision,
  text: Schema.String,
});

const Message = UiSchema.TaggedEnum({
  Edited: { text: Schema.String },
  Submitted: {},
  Discarded: {},
  Committed: { seen: Revision, value: Schema.Json },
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
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
  reads: { sent: Sent.Sent },
});

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/** A binding counts its own revisions, so the count names each of them. */
const revisionOf = ({ revision }: Snapshot.Binding): ValueWrites.Revision => ({
  name: String(revision),
  version: revision,
});

// An HTTP receipt can arrive before its stream event, or after a newer commit.
const latest = (binding: Snapshot.Binding, receipt: Snapshot.Binding | null) =>
  receipt !== null &&
  receipt.runtime_id === binding.runtime_id &&
  receipt.revision > binding.revision
    ? receipt
    : binding;

const placeOf = ({ runtime_id, id }: Snapshot.Binding): Sent.Place => ({
  _tag: "Binding",
  runtime: runtime_id,
  id,
});

/** The input as the page knows it, with what became of its last change. */
const stateOf = (work: Sent.Work, target: Notebook.Target, shown: Snapshot.Binding) => {
  const entry = Sent.at(work, target, placeOf(shown));
  const binding = latest(shown, entry?.binding ?? null);
  return {
    binding,
    value: ValueWrites.shown(entry?.writes ?? ValueWrites.initial, {
      value: { value: binding.value, cell: null },
      version: binding.revision,
    }).value,
    refused: entry?.refused ?? null,
    retired: entry?.retired === true,
  };
};

/** The text of a refused value, for the inputs that take text. */
const refusedText = (
  { control }: Snapshot.Binding,
  refused: { readonly value: Schema.Json } | null,
) =>
  refused === null || (control.kind !== "text" && control.kind !== "json")
    ? undefined
    : control.kind === "text" && typeof refused.value === "string"
      ? refused.value
      : JSON.stringify(refused.value, null, 2);

export const BindingEditor = Editor.make({
  init: () => ({ draft: null, error: null }),
  update: ($, message) => {
    const { target } = $.props;
    const { draft } = $.model;
    const { binding, refused, retired } = stateOf(
      $.reads.sent,
      target,
      $.props.binding,
    );
    const place = placeOf($.props.binding);
    const commit = (value: Schema.Json, seen: ValueWrites.Revision) =>
      $.props.writable && $.props.ready && !retired
        ? $.set({ draft: null, error: null }).send(
            Sent.Sent,
            Sent.SentMessage.ChangedValue({
              target,
              place,
              label: binding.id,
              value,
              whole: null,
              seen,
              run: false,
              save: false,
            }),
          )
        : $.model;

    return Message.match(message, {
      Edited: ({ text }) =>
        $.evolve({
          draft: { seen: draft?.seen ?? revisionOf(binding), text },
          error: null,
        }),
      Submitted: () => {
        const text = draft?.text ?? refusedText(binding, refused);
        if (text === undefined) {
          return $.model;
        }
        const value =
          binding.control.kind === "json" ? parseJson(text) : Option.some(text);
        return Option.isNone(value)
          ? $.evolve({ error: "Enter a valid JSON value." })
          : // Text that was refused for someone's change replaces that one on purpose.
            commit(
              value.value,
              draft === null || refused?.stale === true
                ? revisionOf(binding)
                : draft.seen,
            );
      },
      Discarded: () =>
        $.set({ draft: null, error: null }).send(
          Sent.Sent,
          Sent.SentMessage.LetGo({ target, place }),
        ),
      Committed: ({ seen, value }) => commit(value, seen),
    });
  },
  view: (h, model) => {
    const { binding, value, refused, retired } = stateOf(
      h.reads.sent,
      h.props.target,
      h.props.binding,
    );
    const disabled = !h.props.writable || retired;
    const { control, id } = binding;
    const seen = revisionOf(binding);
    const typed = model.draft?.text ?? refusedText(binding, refused);
    const error =
      model.error ??
      (refused === null
        ? null
        : !refused.stale
          ? refused.message
          : typed === undefined
            ? "This input changed. Try again using its latest value."
            : "Someone else changed this input. Apply again to replace their value, or press Escape to see it.");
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
                seen,
                disabled: retired,
                pending: !h.props.ready,
                variant: "binding",
              },
              onEmit: {
                Committed: ({ seen: began, value: next }) =>
                  Message.Committed({ seen: began, value: next }),
              },
            })
          );
        case "boolean":
          return h.input
            .attrs({ type: "checkbox", "aria-label": id })
            .checked(value === true)
            .disabled(disabled || !h.props.ready)
            .on("change", ({ checked }) => Message.Committed({ seen, value: checked }));
        default: {
          const text =
            typed ??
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
                key === "Enter" && (ctrl || meta)
                  ? Message.Submitted()
                  : key === "Escape" && typed !== undefined
                    ? Message.Discarded()
                    : undefined,
              { preventDefault: true },
            );
          return h.form
            .class("binding-entry")
            .on("submit", Message.Submitted())
            .children(
              entry,
              Button(h, { variant: "secondary", size: "sm" })
                .attr("type", "submit")
                .disabled(disabled || !h.props.ready || typed === undefined)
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
        error !== null &&
          h.p.class("binding-error").attr("role", "alert").children(error),
      );
  },
});
