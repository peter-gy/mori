/** A numeric field with local pointer previews and revision-checked commits. @module */
import { Mount, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import * as NumberGrid from "@mori/protocol/NumberGrid";
import { Effect, Queue, Schema, Stream } from "effect";
import "./number-control.css";

const Options = Schema.Struct({
  label: Schema.String,
  value: Schema.Finite,
  step: Schema.Finite.check(Schema.isGreaterThan(0)),
  min: Schema.optional(Schema.Finite),
  max: Schema.optional(Schema.Finite),
  version: Schema.String,
  disabled: Schema.Boolean,
  pending: Schema.Boolean,
});
type Options = typeof Options.Type;

const Events = UiSchema.TaggedEnum({
  Committed: { value: Schema.Finite, version: Schema.String },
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

const scale = (event: PointerEvent, base: Options) =>
  event.altKey && base.min === undefined ? 0.1 : event.shiftKey ? 10 : 1;

// A commit targets the version observed at gesture start even if a peer's update
// arrived during the gesture. The latest accepted value wins on cancellation.
const attach = Mount.makeStream(
  "NumberField",
  { args: Options },
  (input: HTMLInputElement, initial, changes) =>
    Stream.callback<typeof Events.Type>(
      Effect.fnUntraced(function* (queue) {
        const signal = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (lifetime) => Effect.sync(() => lifetime.abort()),
        );
        const listeners = { signal: signal.signal };
        const on = <K extends keyof HTMLElementEventMap>(
          type: K,
          listener: (event: HTMLElementEventMap[K]) => void,
        ) => input.addEventListener(type, listener, listeners);
        let current = initial;
        let edit: Edit | undefined;

        const sync = (next: Options) => {
          current = next;
          if (blocked(next)) {
            edit = undefined;
          }
          input.disabled = next.disabled;
          input.readOnly = next.pending;
          input.setAttribute("aria-label", next.label);
          input.min = next.min === undefined ? "" : String(next.min);
          input.max = next.max === undefined ? "" : String(next.max);
          input.step = next.min === undefined ? "any" : String(next.step);
          if (!edit) {
            input.value = String(next.value);
          }
        };
        const cancel = () => {
          edit = undefined;
          input.value = String(current.value);
        };
        const commit = (value: number, base: Options) => {
          cancel();
          if (!blocked(current) && Number.isFinite(value) && value !== base.value) {
            Queue.offerUnsafe(
              queue,
              Events.Committed({ value, version: base.version }),
            );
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
            edit.value = input.valueAsNumber;
            edit.scale = multiplier;
          }
          const distance = event.clientX - edit.x;
          if (!edit.moved && Math.abs(distance) < 4) {
            return;
          }
          edit.moved = true;
          const count = Math.trunc(distance / 6) * (multiplier === 10 ? 10 : 1);
          const step = multiplier === 0.1 ? base.step / 10 || base.step : base.step;
          input.valueAsNumber = NumberGrid.advance(
            edit.value,
            step,
            count,
            base.min,
            base.max,
          );
        });
        on("pointerup", (event) => {
          if (edit?.kind !== "drag" || edit.pointer !== event.pointerId) {
            return;
          }
          if (edit.moved) {
            commit(input.valueAsNumber, edit.base);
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
        });
        on("blur", () => {
          if (
            edit?.kind === "typing" &&
            input.validity.valid &&
            Number.isFinite(input.valueAsNumber)
          ) {
            commit(input.valueAsNumber, edit.base);
          } else {
            cancel();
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
            } else if (input.reportValidity() && Number.isFinite(input.valueAsNumber)) {
              commit(input.valueAsNumber, edit.base);
            }
            return;
          }
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            if (!input.reportValidity() || !Number.isFinite(input.valueAsNumber)) {
              return;
            }
            const base = edit?.base ?? current;
            const count = event.key === "ArrowUp" ? 1 : -1;
            commit(
              NumberGrid.advance(
                input.valueAsNumber,
                base.step,
                count,
                base.min,
                base.max,
              ),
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
  model: Schema.Struct({}),
  message: Events,
  events: Events,
}).make({
  init: () => ({}),
  update: {
    Committed: ($, value) => $.emit(Events.Committed(value)),
  },
  view: (h) =>
    h.input
      .class("number-control")
      .attrs({
        type: "number",
        "aria-description":
          "Drag horizontally or use the arrow keys to adjust. Type a value, then press Enter to apply or Escape to cancel.",
        inputmode: "decimal",
        "aria-label": h.props.label,
        "aria-busy": h.props.pending ? "true" : undefined,
        value: String(h.props.value),
        title: "Drag to adjust, or click to enter a value",
      })
      .disabled(h.props.disabled)
      .onMount(attach(h.props)),
});
