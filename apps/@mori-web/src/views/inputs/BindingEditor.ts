/**
 * Edits an input declared by the current runtime.
 *
 * A number is a slider with its value, its bounds and a button for a step at either end.
 * While a hand moves it, the value goes to the runtime as fast as the document follows:
 * one change and the run it starts at a time, always with the latest value. Letting go
 * sends the last value at once.
 *
 * The app holds the person's changes in `Sent.ts`, so the last value stays on screen and
 * goes out also when this control or the page goes. Text the host refused stays in its
 * field.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as NumberGrid from "@mori/protocol/NumberGrid";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Option, Schema } from "effect";
import { Nudge } from "../../components/Nudge.ts";
import { NumberControl } from "../../components/NumberControl.ts";
import { Slider } from "../../components/Slider.ts";
import * as Sent from "../notebook/Sent.ts";
import * as ValueWrites from "./ValueWrites.ts";
import { Revision } from "./Writes.ts";
import { Grow, literalText } from "./Grow.ts";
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
  /** A hand moves the number and has not let go. */
  Moved: { seen: Revision, value: Schema.Finite },
  Stepped: { direction: Schema.Literals([1, -1]) },
  Released: {},
  /** The number's field holds text that is no value, and why, or null once it is gone. */
  Refused: { reason: Schema.NullOr(Schema.String) },
  /** The notebook or the last change moved on, so the next value may go. */
  Followed: {},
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
    /** Whether a run is queued or active, which a value on the way waits for. */
    busy: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** Where a hand has moved the number, and the revision it began at. */
    held: Schema.NullOr(Schema.Struct({ value: Schema.Finite, seen: Revision })),
    /** Counts the values set by hand, each of which replaces text the field refused. */
    turn: Schema.Number,
    draft: Schema.NullOr(Draft),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
  reads: { sent: { provider: Sent.Sent, onChange: () => Message.Followed() } },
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
    /** Whether the page shows what became of the last change. */
    settled:
      entry === undefined ||
      (entry.writes.sending === null &&
        (entry.writes.taken?.revision.version ?? 0) <= shown.revision),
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
  init: () => ({ held: null, turn: 0, draft: null, error: null }),
  onPropsChange: () => Message.Followed(),
  update: ($, message) => {
    const { target } = $.props;
    const { draft, held } = $.model;
    const { binding, value, refused, retired, settled } = stateOf(
      $.reads.sent,
      target,
      $.props.binding,
    );
    const place = placeOf($.props.binding);
    const commit = (
      next: Schema.Json,
      seen: ValueWrites.Revision,
      still: typeof held = null,
    ) =>
      $.props.writable && $.props.ready && !retired
        ? $.set({
            held: still,
            turn: $.model.turn + 1,
            draft: null,
            error: null,
          }).send(
            Sent.Sent,
            Sent.SentMessage.ChangedValue({
              target,
              place,
              label: binding.label ?? binding.id,
              value: next,
              whole: null,
              seen,
              run: false,
              save: false,
            }),
          )
        : $.evolve({ held: null });
    /**
     * Sends where the hand is once the notebook followed the value before. After a
     * refusal the rest of the gesture waits for its end, and a new one starts over.
     */
    const follow = (now: NonNullable<typeof held>) =>
      settled &&
      (refused === null || held === null) &&
      !$.props.busy &&
      $.props.ready &&
      now.value !== value
        ? commit(now.value, now.seen, now)
        : $.evolve({ held: now, turn: (turn) => turn + 1 });
    /** Ends the gesture at `next`, which the runtime may hold already. */
    const release = (next: Schema.Json, seen: ValueWrites.Revision) =>
      held !== null && next === value ? $.evolve({ held: null }) : commit(next, seen);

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
        const parsed =
          binding.control.kind === "json" ? parseJson(text) : Option.some(text);
        return Option.isNone(parsed)
          ? $.evolve({ error: "Enter a valid JSON value." })
          : // Text that was refused for someone's change replaces that one on purpose.
            commit(
              parsed.value,
              draft === null || refused?.stale === true
                ? revisionOf(binding)
                : draft.seen,
            );
      },
      Discarded: () =>
        $.evolve({ draft: null, error: null }).send(
          Sent.Sent,
          Sent.SentMessage.LetGo({ target, place }),
        ),
      Committed: ({ seen, value: next }) => release(next, seen),
      Refused: ({ reason }) => $.evolve({ error: reason }),
      Moved: ({ seen, value: next }) => follow({ value: next, seen }),
      Stepped: ({ direction }) => {
        const { control } = binding;
        const from = held?.value ?? value;
        return control.kind !== "number" || typeof from !== "number"
          ? $.model
          : follow({
              value: NumberGrid.advance(
                from,
                control.step,
                direction,
                control.min,
                control.max,
              ),
              seen: held?.seen ?? revisionOf(binding),
            });
      },
      Released: () => (held === null ? $.model : release(held.value, held.seen)),
      Followed: () => (held === null ? $.model : follow(held)),
    });
  },
  view: (h, model) => {
    const { binding, value, refused, retired } = stateOf(
      h.reads.sent,
      h.props.target,
      h.props.binding,
    );
    const disabled = !h.props.writable || retired;
    const { control, label: said } = binding;
    /** What people call the value: the author's words, or its name in the code. */
    const called = said ?? binding.id;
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
        case "boolean":
          return h.input
            .class("input-switch")
            .attrs({ type: "checkbox", role: "switch", "aria-label": called })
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
            .attrs({
              rows: control.kind === "text" ? "1" : "3",
              "aria-label": called,
              ...literalText,
            })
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
              Grow(h, text, entry),
              Button(h, { variant: "secondary", size: "sm" })
                .attr("type", "submit")
                .disabled(disabled || !h.props.ready || typed === undefined)
                .children("Apply"),
            );
        }
      }
    };
    const problem =
      error !== null &&
      h.p.class("binding-error").attr("role", "alert").children(error);
    const name = h.span
      .class(said === undefined ? "binding-name md-mono" : "binding-name")
      .children(called);

    if (control.kind === "number" && typeof value === "number") {
      const { min, max, step } = control;
      const now = model.held?.value ?? value;
      const blocked = retired || !h.props.ready;
      const nudge = (direction: 1 | -1) => {
        const next = NumberGrid.advance(now, step, direction, min, max);
        return Nudge(h, {
          key: direction === 1 ? "up" : "down",
          props: { label: called, direction, disabled: blocked || next === now },
          onEmit: {
            Pressed: () => Message.Committed({ seen, value: next }),
            Held: () => Message.Stepped({ direction }),
            Released: () => Message.Released(),
          },
        });
      };
      return h.div
        .class("binding-row")
        .attr("data-kind", "number")
        .children(
          name,
          h.props.writable
            ? [
                NumberControl(h, {
                  key: "value",
                  props: {
                    label: called,
                    value: now,
                    min,
                    max,
                    step,
                    continuous: control.continuous === true,
                    seen,
                    disabled: retired,
                    pending: !h.props.ready,
                    turn: model.turn,
                    variant: "binding",
                  },
                  onEmit: { Committed: Message.Committed, Refused: Message.Refused },
                }),
                h.div.class("binding-slide").children(
                  nudge(-1),
                  Slider(h, {
                    props: { label: called, value: now, min, max, step, seen, blocked },
                    onEmit: { Moved: Message.Moved, Committed: Message.Committed },
                  }),
                  nudge(1),
                ),
              ]
            : h.output.attr("aria-label", called).children(String(value)),
          h.div
            .class("binding-range")
            .children(
              h.span.children(String(min)),
              h.span.children(`step ${step}`),
              h.span.children(String(max)),
            ),
          problem,
        );
    }
    // A press anywhere on the row turns a switch.
    return (control.kind === "boolean" ? h.label : h.div)
      .class("binding-row")
      .attr("data-kind", control.kind)
      .children(name, field(), problem);
  },
});
