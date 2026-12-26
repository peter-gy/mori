/** A numeric field with local pointer previews and revision-checked commits. @module */
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { sx } from "@mori/design/sx";
import { colors, fonts, radii, tones } from "@mori/design/tokens.stylex";
import * as Decimal from "@mori/protocol/Decimal";
import * as NumberGrid from "@mori/protocol/NumberGrid";
import * as Syntax from "@mori/protocol/Syntax";
import * as stylex from "@stylexjs/stylex";
import { Effect, Schema, Stream } from "effect";
import { Revision } from "../views/inputs/Writes.ts";
import { offerNow } from "./offerNow.ts";

const styles = stylex.create({
  input: {
    appearance: "textfield",
    boxSizing: "border-box",
    minWidth: "5ch",
    maxWidth: "100%",
    width: {
      default: "9ch",
      "@supports (field-sizing: content)": "auto",
    },
    paddingBlock: "4px",
    paddingInline: "6px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: colors.hairlineStrong,
    borderRadius: radii.sm,
    backgroundColor: {
      default: colors.surface,
      "@media (hover: hover) and (pointer: fine)": {
        default: colors.surface,
        ":hover": colors.hoverWash,
      },
    },
    color: {
      default: colors.ink,
      ":disabled": colors.inkMuted,
    },
    fontFamily: fonts.mono,
    fontSize: "inherit",
    lineHeight: "inherit",
    fontVariantNumeric: "tabular-nums",
    textAlign: "center",
    cursor: {
      default: "ew-resize",
      ":disabled": "default",
    },
    touchAction: "pan-y pinch-zoom",
    outline: {
      default: null,
      ":focus-visible": `2px solid ${colors.data}`,
    },
    outlineOffset: {
      default: null,
      ":focus-visible": "-1px",
    },
  },
  // Text that is no value of the control. The outline is as red as the border it covers.
  refused: {
    borderColor: tones.failed,
    color: tones.failed,
    outline: {
      default: null,
      ":focus-visible": `2px solid ${tones.failed}`,
    },
  },
  // The group's border is a line inside its box, so the field stops short of it.
  nudge: {
    height: {
      default: "26px",
      "@media (pointer: coarse)": "44px",
    },
    minWidth: {
      default: "5ch",
      "@media (pointer: coarse)": "52px",
    },
    backgroundColor: "transparent",
    paddingBlock: 0,
    borderColor: "transparent",
  },
  binding: {
    minWidth: {
      default: "7ch",
      "@media (pointer: coarse)": "8ch",
    },
    minHeight: {
      default: null,
      "@media (pointer: coarse)": "44px",
    },
    fontSize: {
      default: "inherit",
      "@media (pointer: coarse)": "17px",
    },
    fontWeight: 500,
    justifySelf: "end",
  },
});

const Options = Schema.Struct({
  label: Schema.String,
  value: Schema.Finite,
  step: Schema.Finite.check(Schema.isGreaterThan(0)),
  min: Schema.optional(Schema.Finite),
  max: Schema.optional(Schema.Finite),
  /** Whether a value between two steps will do. */
  continuous: Schema.optional(Schema.Boolean),
  /** The literal in the source that the value replaces, which may not hold every number. */
  literal: Schema.optional(Syntax.Literal),
  /** The revision on screen, which a commit names if its gesture began at it. */
  seen: Revision,
  disabled: Schema.Boolean,
  pending: Schema.Boolean,
  /**
   * Counts the values the controls beside the field set. Each takes the place of text the
   * field refused.
   */
  turn: Schema.optional(Schema.Number),
  variant: Schema.optional(Schema.Literals(["default", "nudge", "binding"])),
});
type Options = typeof Options.Type;

/** What the control asks of its owner once a gesture settles on a value. */
export const NumberControlEvents = UiSchema.TaggedEnum({
  Committed: { value: Schema.Finite, seen: Revision },
  /**
   * The typed text is no value of the control, and why. The field keeps the text until it
   * is corrected or dropped, which null reports.
   */
  Refused: { reason: Schema.NullOr(Schema.String) },
});

type Edit =
  | { kind: "typing"; base: Options }
  | {
      kind: "drag";
      base: Options;
      pointer: number;
      x: number;
      value: number;
      scale: number;
      moved: boolean;
    };

const blocked = (options: Options) => options.disabled || options.pending;

function decimal(text: string) {
  const point = text.trim().replace(",", ".");
  const value = Decimal.parse(point) === undefined ? Number.NaN : Number(point);
  return Number.isFinite(value) ? value : undefined;
}

const bound = (input: HTMLInputElement, name: string, value: number | undefined) =>
  value === undefined
    ? input.removeAttribute(name)
    : input.setAttribute(name, String(value));

// The decimal text, not the number, so assistive technology reads the literal's
// own digits. Chromium keeps range values as 32-bit floats.
function announce(input: HTMLInputElement, text: string) {
  input.setAttribute("aria-valuetext", text);
  const value = decimal(text);
  if (value !== undefined) {
    input.setAttribute("aria-valuenow", String(value));
  }
}

function show(input: HTMLInputElement, value: number) {
  input.value = String(value);
  announce(input, input.value);
}

/** Says that a literal in the source cannot hold a value. */
export const misfit = "This value does not fit the literal.";

/**
 * Reads typed text as a number on the control's grid. Answers a message for the
 * user when the text is not one. A comma counts as the decimal point, which some
 * decimal keypads offer instead of a period.
 */
export function parse(
  text: string,
  {
    min,
    max,
    step,
    continuous,
    literal,
  }: Pick<Options, "min" | "max" | "step" | "continuous" | "literal">,
): number | string {
  const value = decimal(text);
  const range =
    min !== undefined && max !== undefined
      ? `Enter a number from ${min} to ${max}.`
      : min !== undefined
        ? `Enter ${min} or more.`
        : max !== undefined
          ? `Enter ${max} or less.`
          : "Enter a number.";
  if (
    value === undefined ||
    (min !== undefined && value < min) ||
    (max !== undefined && value > max)
  ) {
    return range;
  }
  if (
    continuous !== true &&
    min !== undefined &&
    !NumberGrid.contains(value, min, step)
  ) {
    return `Enter a value in steps of ${step} from ${min}.`;
  }
  if (literal !== undefined && Syntax.spell(literal, value) === undefined) {
    return misfit;
  }
  return value;
}

const scale = (event: PointerEvent, base: Options) =>
  event.altKey && base.min === undefined ? 0.1 : event.shiftKey ? 10 : 1;

/**
 * Previews drags and typing on the field and emits completed gestures. A commit
 * targets the revision observed at gesture start even if a peer's update arrived
 * during the gesture. The latest accepted value wins on cancellation. Text that is no
 * value of the control commits nothing and stays, also once the field loses the focus.
 */
export const NumberField = Mount.makeStream(
  "NumberField",
  { args: Options },
  (input: HTMLInputElement, initial, changes) =>
    Stream.callback<typeof NumberControlEvents.Type>(
      Effect.fnUntraced(function* (queue) {
        const signal = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (lifetime) => Effect.sync(() => lifetime.abort()),
        );
        const offer = yield* offerNow(queue);
        const listeners = { signal: signal.signal };
        const on = <K extends keyof HTMLElementEventMap>(
          type: K,
          listener: (event: HTMLElementEventMap[K]) => void,
        ) => input.addEventListener(type, listener, listeners);
        let current = initial;
        let edit: Edit | undefined;
        let refused: string | null = null;
        const refuse = (reason: string | null) => {
          if (reason !== refused) {
            refused = reason;
            offer(NumberControlEvents.Refused({ reason }));
          }
        };
        /** Reads the field for `base`, and says at once why its text is no value. */
        const typed = (base: Options) => {
          const value = parse(input.value, base);
          refuse(typeof value === "number" ? null : value);
          return value;
        };

        const sync = (next: Options) => {
          const replaced = refused !== null && next.turn !== current.turn;
          current = next;
          if (next.disabled || replaced) {
            edit = undefined;
            refuse(null);
          }
          input.disabled = next.disabled;
          input.readOnly = next.pending;
          input.setAttribute("aria-label", next.label);
          bound(input, "aria-valuemin", next.min);
          bound(input, "aria-valuemax", next.max);
          if (!edit) {
            show(input, next.value);
          }
        };
        const cancel = () => {
          edit = undefined;
          refuse(null);
          show(input, current.value);
        };
        const commit = (value: number, base: Options) => {
          if (blocked(current) || !Number.isFinite(value) || value === base.value) {
            cancel();
          } else {
            // The field keeps the value, which the control's owner shows from now on.
            edit = undefined;
            show(input, value);
            offer(NumberControlEvents.Committed({ value, seen: base.seen }));
          }
        };
        const enterText = (base: Options) => {
          edit = { kind: "typing", base };
          input.focus({ preventScroll: true });
          input.select();
        };

        on("pointerdown", (event) => {
          if (blocked(current) || edit || !event.isPrimary || event.button !== 0) {
            return;
          }
          event.preventDefault();
          input.setPointerCapture(event.pointerId);
          if (event.pointerType === "mouse") {
            input.focus({ preventScroll: true });
          }
          edit = {
            kind: "drag",
            base: current,
            pointer: event.pointerId,
            x: event.clientX,
            value: current.value,
            scale: scale(event, current),
            moved: false,
          };
        });
        on("pointermove", (event) => {
          if (edit?.kind !== "drag" || edit.pointer !== event.pointerId) {
            return;
          }
          const base = edit.base;
          const multiplier = scale(event, base);
          if (edit.scale !== multiplier) {
            edit.x = event.clientX;
            edit.value = Number(input.value);
            edit.scale = multiplier;
          }
          const distance = event.clientX - edit.x;
          if (!edit.moved && Math.abs(distance) < 4) {
            return;
          }
          edit.moved = true;
          const count = Math.trunc(distance / 6) * (multiplier === 10 ? 10 : 1);
          const step = multiplier === 0.1 ? base.step / 10 || base.step : base.step;
          show(input, NumberGrid.advance(edit.value, step, count, base.min, base.max));
        });
        on("pointerup", (event) => {
          if (edit?.kind !== "drag" || edit.pointer !== event.pointerId) {
            return;
          }
          if (edit.moved) {
            commit(Number(input.value), edit.base);
          } else {
            enterText(edit.base);
          }
        });
        const cancelPointer = (event: PointerEvent) => {
          if (edit?.kind === "drag" && edit.pointer === event.pointerId) {
            cancel();
          }
        };
        on("pointercancel", cancelPointer);
        on("lostpointercapture", cancelPointer);
        window.addEventListener(
          "blur",
          () => {
            if (edit?.kind === "drag") {
              cancel();
            }
          },
          listeners,
        );
        on("input", () => {
          edit ??= { kind: "typing", base: current };
          announce(input, input.value);
          // A reason goes once the text is a value, and none comes before it is entered.
          if (refused !== null) {
            typed(edit.base);
          }
        });
        on("blur", () => {
          // Text typed before the control had to wait stays until it can be committed.
          if (current.pending && edit?.kind === "typing") {
            return;
          }
          if (edit?.kind !== "typing") {
            cancel();
            return;
          }
          const value = typed(edit.base);
          if (typeof value === "number") {
            commit(value, edit.base);
          }
        });
        on("keydown", (event) => {
          if (blocked(current)) {
            return;
          }
          if (event.key === "Escape") {
            if (!edit) {
              return;
            }
            event.preventDefault();
            cancel();
            return;
          }
          if (edit?.kind === "drag") {
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!edit) {
              enterText(current);
              return;
            }
            const value = typed(edit.base);
            if (typeof value === "number") {
              commit(value, edit.base);
            }
            return;
          }
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const base = edit?.base ?? current;
            const value = typed(base);
            if (typeof value !== "number") {
              return;
            }
            const count = event.key === "ArrowUp" ? 1 : -1;
            commit(
              NumberGrid.advance(value, base.step, count, base.min, base.max),
              base,
            );
          }
        });
        sync(initial);
        yield* Stream.runForEach(changes, (next) => Effect.sync(() => sync(next)));
      }),
    ),
);

/** Edits a source parameter or runtime binding and emits one commit per completed gesture. */
export const NumberControl = Html.component({
  name: "NotebookNumberControl",
  props: Options,
  model: Schema.Struct({
    /** Why the field's text is no value, or null. */
    refused: Schema.NullOr(Schema.String),
  }),
  message: NumberControlEvents,
  events: NumberControlEvents,
  restore: false,
}).make({
  init: () => ({ refused: null }),
  update: {
    Committed: ($, value) => $.emit(NumberControlEvents.Committed(value)),
    Refused: ($, { reason }) =>
      $.evolve({ refused: reason }).emit(NumberControlEvents.Refused({ reason })),
  },
  view: (h, { refused }) =>
    sx(
      h.input.style({ fieldSizing: "content" }),
      stylex.attrs(
        styles.input,
        refused !== null && styles.refused,
        h.props.variant === "nudge" && styles.nudge,
        h.props.variant === "binding" && styles.binding,
      ),
    )
      .attrs({
        type: "text",
        role: "spinbutton",
        "aria-invalid": refused === null ? undefined : "true",
        "aria-description":
          refused === null
            ? "Drag horizontally or use the arrow keys to adjust. Type a value, then press Enter to apply or Escape to cancel."
            : `${refused} Press Escape to return to ${h.props.value}.`,
        // A phone's keypad of digits has no minus sign.
        inputmode: (h.props.min ?? h.props.value) < 0 ? "text" : "decimal",
        enterkeyhint: "done",
        autocomplete: "off",
        spellcheck: "false",
        "aria-label": h.props.label,
        "aria-busy": h.props.pending ? "true" : undefined,
        "aria-valuenow": String(h.props.value),
        "aria-valuetext": String(h.props.value),
        "aria-valuemin": h.props.min === undefined ? undefined : String(h.props.min),
        "aria-valuemax": h.props.max === undefined ? undefined : String(h.props.max),
        value: String(h.props.value),
        title: "Drag to adjust, or click to enter a value",
      })
      .disabled(h.props.disabled)
      .onMount(NumberField(h.props)),
});
