/**
 * Edits an input declared by the current runtime.
 *
 * The control shows the person's latest value at once and sends one commit at a time, as
 * `ValueWrites.ts` describes, so moving it on while a commit is out keeps the last value.
 * Text the host refused stays in its field.
 *
 * @module
 */
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Option, Schema } from "effect";
import { askBeforeUnload } from "../../components/BeforeUnload.ts";
import { NumberControl } from "../../components/NumberControl.ts";
import * as ValueWrites from "./ValueWrites.ts";
import { Revision, Writes } from "./Writes.ts";
import "./inputs.css";

/** Typed text and the revision it was typed over, or null once the host refused that one. */
const Draft = Schema.Struct({
  seen: Schema.NullOr(Revision),
  text: Schema.String,
});

const Message = UiSchema.TaggedEnum({
  Edited: { text: Schema.String },
  Submitted: {},
  Discarded: {},
  Committed: { seen: Revision, value: Schema.Json },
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
    /** The text on its way, which goes back to the field if the host refuses it. */
    submitted: Schema.NullOr(Schema.String),
    writes: Writes,
    /** The binding as the last commit found it, which the stream may not show yet. */
    receipt: Schema.NullOr(Snapshot.Binding),
    error: Schema.NullOr(Schema.String),
    retired: Schema.Boolean,
  }),
  message: Message,
  restore: false,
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

export const BindingEditor = Editor.make({
  init: () => ({
    draft: null,
    submitted: null,
    writes: ValueWrites.initial,
    receipt: null,
    error: null,
    retired: false,
  }),
  update: ($, message) => {
    const { draft, writes, submitted } = $.model;
    const binding = latest($.props.binding, $.model.receipt);
    /** Sends the change a step asks for. */
    const follow = ({ state, write }: ValueWrites.Step) => {
      const step = $.evolve({ writes: state, error: null });
      return write === null
        ? step
        : step.run(
            Notebook.CommitBinding.make({
              target: $.props.target,
              id: binding.id,
              commit: {
                runtime_id: binding.runtime_id,
                revision: write.base.version,
                value: write.value,
              },
            }).pipe(
              Command.match({
                onSuccess: (result) => Message.Accepted({ binding: result }),
                onFailure: (error) => Message.Failed({ error }),
              }),
            ),
          );
    };
    const commit = (value: Schema.Json, seen: ValueWrites.Revision) =>
      follow(ValueWrites.change(writes, value, seen));
    const takes = $.props.writable && $.props.ready && !$.model.retired;

    return Message.match(message, {
      Edited: ({ text }) =>
        $.evolve({
          draft: { seen: draft?.seen ?? revisionOf(binding), text },
          error: null,
        }),
      Submitted: () => {
        if (draft === null || !takes) {
          return $.model;
        }
        const value =
          binding.control.kind === "json"
            ? parseJson(draft.text)
            : Option.some(draft.text);
        return Option.isNone(value)
          ? $.evolve({ error: "Enter a valid JSON value." })
          : commit(value.value, draft.seen ?? revisionOf(binding)).evolve({
              draft: null,
              submitted: draft.text,
            });
      },
      Discarded: () => $.evolve({ draft: null, error: null }),
      Committed: ({ seen, value }) => (takes ? commit(value, seen) : $.model),
      Accepted: ({ binding: receipt }) =>
        follow(
          ValueWrites.succeeded(writes, {
            value: receipt.value,
            revision: revisionOf(receipt),
          }),
        ).evolve({
          receipt,
          submitted: writes.next === null ? null : submitted,
        }),
      Failed: ({ error }) => {
        const stale = error.status === 412;
        const typed = draft !== null || submitted !== null;
        return $.evolve({
          writes: ValueWrites.failed(writes),
          receipt: error.binding ? latest(binding, error.binding) : $.model.receipt,
          // Text typed since the refused one went out is newer than it.
          draft:
            draft !== null
              ? { ...draft, seen: stale ? null : draft.seen }
              : submitted === null
                ? null
                : { seen: null, text: submitted },
          submitted: null,
          retired:
            error.binding === null ||
            (error.binding !== undefined &&
              error.binding.runtime_id !== binding.runtime_id),
          error: stale
            ? typed
              ? "Someone else changed this input. Apply again to replace their value, or press Escape to see it."
              : "This input changed. Try again using its latest value."
            : (error.detail ?? error.title),
        });
      },
    });
  },
  // The last value may still wait for the one that is out.
  subscriptions: ({ model }) => [model.writes.sending !== null && askBeforeUnload],
  view: (h, model) => {
    const binding = latest(h.props.binding, model.receipt);
    const disabled = !h.props.writable || model.retired;
    const { control, id, revision } = binding;
    const seen = revisionOf(binding);
    const value = ValueWrites.shown(model.writes, {
      value: binding.value,
      version: revision,
    });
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
                disabled: model.retired,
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
                key === "Enter" && (ctrl || meta)
                  ? Message.Submitted()
                  : key === "Escape" && model.draft !== null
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
