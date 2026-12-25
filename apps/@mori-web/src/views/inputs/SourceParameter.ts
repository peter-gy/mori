/**
 * Edits a literal in the source document, and runs and saves the revision the host
 * accepts when the cell runs on an edit, as `Snapshot.runsOnEdit` says. A manual cell,
 * such as an HTTP POST, keeps its edit and waits for someone to run it.
 *
 * A step button held down only previews. The value goes out once it is let go, since each
 * change is an edit of the document.
 *
 * The app holds the person's changes in `Sent.ts`, so the last value stays on screen and
 * goes out also when this control or the page goes.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";
import { Nudge } from "../../components/Nudge.ts";
import { misfit, NumberControl } from "../../components/NumberControl.ts";
import * as Sent from "../notebook/Sent.ts";
import * as ValueWrites from "./ValueWrites.ts";
import { Revision } from "./Writes.ts";
import { Grow, literalText } from "./Grow.ts";
import "./inputs.css";

const Scalar = Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]);

/** Typed text that is not sent yet. */
const Draft = Schema.Struct({
  text: Schema.String,
  /** The literal it was typed over. */
  from: Schema.String,
  /** The cell's revision then. */
  seen: Revision,
});

const Message = UiSchema.TaggedEnum({
  Committed: { value: Scalar, seen: Revision },
  EditedText: { text: Schema.String },
  SubmittedText: {},
  DiscardedText: {},
  /** The number's field holds text that is no value, and why, or null once it is gone. */
  Refused: { reason: Schema.NullOr(Schema.String) },
  /** A step button is held down, and then let go. */
  Stepped: { direction: Schema.Literals([1, -1]) },
  Released: {},
});

const revisionOf = (cell: Snapshot.Cell): ValueWrites.Revision => ({
  name: cell.etag,
  version: cell.version,
});

export const placeOf = (
  cell: Snapshot.Cell,
  { name }: Snapshot.Parameter,
): Sent.Place => ({
  _tag: "Parameter",
  cell: cell.id,
  name,
});

/** The text to show: what was typed, then what the host refused, then the literal. */
const textOf = (
  draft: typeof Draft.Type | null,
  refused: { readonly value: Schema.Json } | null,
  value: typeof Scalar.Type,
) =>
  draft?.text ?? (typeof refused?.value === "string" ? refused.value : String(value));

/** A parameter's value as the person left it, and what became of their last change. */
export const stateOf = (
  work: Sent.Work,
  {
    target,
    cell,
    parameter,
    ready,
  }: {
    readonly target: Notebook.Target;
    readonly cell: Snapshot.Cell;
    readonly parameter: Snapshot.Parameter;
    readonly ready: boolean;
  },
) => {
  const place = placeOf(cell, parameter);
  const entry = Sent.at(work, target, place);
  const hosted = { value: parameter.literal.value, cell: null };
  const { value } = ValueWrites.shown(entry?.writes ?? ValueWrites.initial, {
    value: hosted,
    version: cell.version,
  });
  const waits = Sent.waits(work, target, place, cell);

  return {
    value: Schema.is(Scalar)(value) ? value : parameter.literal.value,
    refused: entry?.refused ?? null,
    waits,
    ready: ready && !waits,
  };
};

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
    /** The number a held button has reached, and the cell's revision as it began. */
    held: Schema.NullOr(Schema.Struct({ value: Schema.Finite, seen: Revision })),
    /** Counts the values set by hand, each of which replaces text the field refused. */
    turn: Schema.Number,
    draft: Schema.NullOr(Draft),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
  reads: { sent: Sent.Sent },
}).make({
  init: () => ({ held: null, turn: 0, draft: null, error: null }),
  update: ($, message) => {
    const { target, cell, parameter, run, save } = $.props;
    const { draft, held } = $.model;
    const place = placeOf(cell, parameter);
    const { value, refused, ready } = stateOf($.reads.sent, $.props);

    const commit = (next: typeof Scalar.Type, seen: ValueWrites.Revision) => {
      if (!$.props.writable || !ready || cell.code === null) {
        return $.evolve({ held: null });
      }
      const code = Snapshot.withParameter(cell.code, parameter, next);
      return code === undefined
        ? $.evolve({ held: null, error: misfit })
        : $.set({
            held: null,
            turn: $.model.turn + 1,
            draft: null,
            error: null,
          }).send(
            Sent.Sent,
            Sent.SentMessage.ChangedValue({
              target,
              place,
              label: parameter.name,
              value: next,
              whole: { code, name: cell.name, config: cell.config },
              seen,
              run: run && Snapshot.runsOnEdit(cell),
              save,
            }),
          );
    };

    return Message.match(message, {
      Committed: ({ value: next, seen }) => commit(next, seen),
      EditedText: ({ text }) =>
        $.evolve({
          draft:
            draft === null
              ? { text, from: String(value), seen: revisionOf(cell) }
              : { ...draft, text },
          error: null,
        }),
      SubmittedText: () => {
        const text = draft?.text ?? refused?.value;
        if (typeof text !== "string") {
          return $.model;
        }
        // An etag covers the whole cell, so it may move while the literal stays. Text
        // that was refused for someone's change replaces that one on purpose.
        const seen =
          draft === null || draft.from === value || refused?.stale === true
            ? revisionOf(cell)
            : draft.seen;
        return commit(text, seen);
      },
      DiscardedText: () =>
        $.evolve({ draft: null, error: null }).send(
          Sent.Sent,
          Sent.SentMessage.LetGo({ target, place }),
        ),
      Stepped: ({ direction }) => {
        const { literal } = parameter;
        const from = held?.value ?? value;
        return literal.kind !== "number" || typeof from !== "number"
          ? $.model
          : $.evolve({
              turn: (turn) => turn + 1,
              held: {
                value: Snapshot.step({ ...literal, value: from }, direction),
                seen: held?.seen ?? revisionOf(cell),
              },
            });
      },
      Released: () => (held === null ? $.model : commit(held.value, held.seen)),
      Refused: ({ reason }) => $.evolve({ error: reason }),
    });
  },
  view: (h, model) => {
    const { parameter, cell, writable } = h.props;
    const { name, literal } = parameter;
    const seen = revisionOf(cell);
    const { value, refused, waits, ready } = stateOf(h.reads.sent, h.props);
    const edited = model.draft !== null || typeof refused?.value === "string";
    const field = () => {
      if (!writable) {
        return h.output
          .class("md-mono")
          .attr("aria-label", name)
          .children(String(value));
      }
      if (literal.kind === "number" && typeof value === "number") {
        const now = model.held?.value ?? value;
        const nudge = (direction: 1 | -1) => {
          const stepped = Snapshot.step({ ...literal, value: now }, direction);
          return Nudge(h, {
            key: direction === 1 ? "up" : "down",
            props: { label: name, direction, disabled: !ready || stepped === now },
            onEmit: {
              Pressed: () => Message.Committed({ seen, value: stepped }),
              Held: () => Message.Stepped({ direction }),
              Released: () => Message.Released(),
            },
          });
        };
        return h.span.class("nudge-group").children(
          nudge(-1),
          h.span.class("nudge-value").children(
            NumberControl(h, {
              props: {
                label: name,
                value: now,
                seen,
                disabled: !writable,
                pending: !ready,
                step: literal.integer
                  ? 1
                  : Number((Math.abs(now) * 0.01 || 0.01).toPrecision(2)),
                turn: model.turn,
                literal,
                variant: "nudge",
              },
              onEmit: { Committed: Message.Committed, Refused: Message.Refused },
            }),
          ),
          nudge(1),
        );
      }
      if (literal.kind === "boolean") {
        return h.input
          .class("input-switch")
          .attrs({ type: "checkbox", role: "switch", "aria-label": name })
          .checked(value === true)
          .disabled(!ready)
          .on("change", ({ checked }) => Message.Committed({ value: checked, seen }));
      }
      const text = textOf(model.draft, refused, value);
      return h.form
        .class("binding-entry")
        .on("submit", Message.SubmittedText())
        .children(
          Grow(
            h,
            text,
            h.textarea
              .attrs({ rows: "1", "aria-label": name, ...literalText })
              .value(text)
              .on("input", ({ value: typed }) => Message.EditedText({ text: typed }))
              .on(
                "keydown",
                ({ key, ctrl, meta }) =>
                  key === "Enter" && (ctrl || meta)
                    ? Message.SubmittedText()
                    : key === "Escape" && edited
                      ? Message.DiscardedText()
                      : undefined,
                { preventDefault: true },
              ),
          ),
          Button(h, { variant: "secondary", size: "sm" })
            .attr("type", "submit")
            .disabled(!ready || !edited)
            .children("Apply"),
        );
    };
    const error =
      model.error ??
      (refused === null
        ? null
        : !refused.stale
          ? refused.message
          : typeof refused.value === "string"
            ? "Someone else changed this cell. Apply again to replace their value, or press Escape to see it."
            : "This cell changed. Try again using its latest value.");
    return (literal.kind === "boolean" ? h.label : h.div)
      .class("nb-param")
      .attr("data-kind", literal.kind)
      .attr(
        "title",
        waits ? "Waits until the page shows your last change of this cell" : undefined,
      )
      .children(
        h.code.class("nb-param-name").children(name),
        field(),
        error !== null &&
          h.p.class("binding-error").attr("role", "alert").children(error),
      );
  },
});
