/** A slider over a bounded number that moves with the pointer. @module */
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import * as NumberGrid from "@mori/protocol/NumberGrid";
import { Effect, Schema, Stream } from "effect";
import { Revision } from "../views/inputs/Writes.ts";
import { offerNow } from "./offerNow.ts";
import "./slider.css";

const Options = Schema.Struct({
  label: Schema.String,
  value: Schema.Finite,
  min: Schema.Finite,
  max: Schema.Finite,
  step: Schema.Finite,
  /** The revision on screen, which every value of a gesture that began at it names. */
  seen: Revision,
  /** Whether the value can't change now. */
  blocked: Schema.Boolean,
});
type Options = typeof Options.Type;

export const SliderEvents = UiSchema.TaggedEnum({
  /** The gesture is at `value` and goes on. */
  Moved: { value: Schema.Finite, seen: Revision },
  /** The gesture ended at `value`, or was taken back to where it began. */
  Committed: { value: Schema.Finite, seen: Revision },
});
type SliderEvents = typeof SliderEvents.Type;

/** How far along the track `value` lies, from 0 to 1. */
const share = ({ min, max }: Options, value: number) =>
  max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;

/** The value on the grid nearest to a share of the track. */
export const valueAt = (
  { min, max, step }: Pick<Options, "min" | "max" | "step">,
  at: number,
) =>
  NumberGrid.advance(
    min,
    step,
    Math.round((Math.min(1, Math.max(0, at)) * (max - min)) / step),
    min,
    max,
  );

/** How far along the track `x` lies, whose ends are where the middle of the thumb stops. */
const shareAt = (slider: HTMLElement, x: number) => {
  const box = slider.getBoundingClientRect();
  const thumb = Number.parseFloat(getComputedStyle(slider).getPropertyValue("--thumb"));
  return (x - box.left - thumb / 2) / Math.max(1, box.width - thumb);
};

/** The steps a key moves, or the end of the track it goes to. */
const keys = new Map<string, number | "min" | "max">([
  ["ArrowRight", 1],
  ["ArrowUp", 1],
  ["ArrowLeft", -1],
  ["ArrowDown", -1],
  ["PageUp", 10],
  ["PageDown", -10],
  ["Home", "min"],
  ["End", "max"],
]);

/**
 * Follows a drag, a tap and the arrow keys.
 *
 * The thumb is drawn from a custom property that this writes as the pointer moves, so it
 * stays under the finger however long the page takes to answer. A finger that scrolls the
 * page across the track moves nothing: the value follows once the finger went sideways.
 */
const FollowSlider = Mount.makeStream(
  "FollowSlider",
  { args: Options },
  (slider: HTMLElement, initial, changes) =>
    Stream.callback<SliderEvents>(
      Effect.fnUntraced(function* (queue) {
        const lifetime = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) => Effect.sync(() => controller.abort()),
        );
        const offer = yield* offerNow(queue);
        const { signal } = lifetime;
        let current = initial;
        let gesture:
          | {
              readonly base: Options;
              /** The pointer that drags, or null for a key held down. */
              readonly pointer: number | null;
              readonly x: number;
              /** From the pointer to the middle of the thumb it took hold of. */
              readonly grip: number;
              value: number;
              moved: boolean;
            }
          | undefined;

        const show = (value: number) => {
          slider.style.setProperty("--at", String(share(current, value)));
          slider.setAttribute("aria-valuenow", String(value));
          slider.setAttribute("aria-valuetext", String(value));
        };
        const move = (value: number) => {
          if (gesture !== undefined && gesture.value !== value) {
            gesture.value = value;
            show(value);
            offer(SliderEvents.Moved({ value, seen: gesture.base.seen }));
          }
        };
        const end = (value: number | undefined) => {
          if (gesture === undefined) {
            return;
          }
          const { base, moved, value: last } = gesture;
          gesture = undefined;
          delete slider.dataset.dragging;
          const settled = value ?? last;
          show(settled);
          if (moved || settled !== base.value) {
            offer(SliderEvents.Committed({ value: settled, seen: base.seen }));
          }
        };
        const cancel = () => end(gesture?.base.value);
        const on = <K extends keyof HTMLElementEventMap>(
          type: K,
          listener: (event: HTMLElementEventMap[K]) => void,
        ) => slider.addEventListener(type, listener, { signal });

        // A finger may rest on the thumb. A cell around it would open its menu.
        slider.addEventListener("touchstart", (event) => event.stopPropagation(), {
          signal,
          passive: true,
        });
        on("pointerdown", (event) => {
          if (
            current.blocked ||
            gesture !== undefined ||
            !event.isPrimary ||
            event.button !== 0
          ) {
            return;
          }
          slider.setPointerCapture(event.pointerId);
          const box = slider.getBoundingClientRect();
          const off =
            (share(current, current.value) - shareAt(slider, event.clientX)) *
            box.width;
          gesture = {
            base: current,
            pointer: event.pointerId,
            x: event.clientX,
            grip: Math.abs(off) < 24 ? off : 0,
            value: current.value,
            moved: false,
          };
          if (event.pointerType === "mouse") {
            slider.dataset.dragging = "";
            gesture.moved = true;
            move(valueAt(current, shareAt(slider, event.clientX + gesture.grip)));
          }
        });
        on("pointermove", (event) => {
          if (gesture?.pointer !== event.pointerId) {
            return;
          }
          if (!gesture.moved && Math.abs(event.clientX - gesture.x) < 4) {
            return;
          }
          gesture.moved = true;
          slider.dataset.dragging = "";
          move(valueAt(gesture.base, shareAt(slider, event.clientX + gesture.grip)));
        });
        on("pointerup", (event) => {
          if (gesture?.pointer !== event.pointerId) {
            return;
          }
          // A tap goes to the place it touched.
          end(
            gesture.moved
              ? undefined
              : valueAt(gesture.base, shareAt(slider, event.clientX)),
          );
        });
        const lost = (event: PointerEvent) => {
          if (gesture?.pointer === event.pointerId) {
            cancel();
          }
        };
        on("pointercancel", lost);
        on("lostpointercapture", lost);
        on("keydown", (event) => {
          if (event.key === "Escape" && gesture !== undefined) {
            event.preventDefault();
            cancel();
            return;
          }
          const step = keys.get(event.key);
          if (
            step === undefined ||
            current.blocked ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            (gesture !== undefined && gesture.pointer !== null)
          ) {
            return;
          }
          event.preventDefault();
          gesture ??= {
            base: current,
            pointer: null,
            x: 0,
            grip: 0,
            value: current.value,
            moved: false,
          };
          const { min, max, step: size } = gesture.base;
          gesture.moved = true;
          move(
            typeof step === "number"
              ? NumberGrid.advance(
                  gesture.value,
                  size,
                  event.shiftKey ? step * 10 : step,
                  min,
                  max,
                )
              : valueAt(gesture.base, step === "min" ? 0 : 1),
          );
        });
        const released = () => {
          if (gesture?.pointer === null) {
            end(undefined);
          }
        };
        on("keyup", released);
        on("blur", released);
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            current = next;
            if (gesture === undefined) {
              show(next.value);
            }
          }),
        );
      }),
    ),
);

/** Moves a bounded number by hand, telling its owner each value on the way and the last. */
export const Slider = Html.component({
  name: "Slider",
  props: Options,
  model: Schema.Null,
  message: SliderEvents,
  events: SliderEvents,
}).make({
  init: () => null,
  update: {
    Moved: ($, moved) => $.emit(SliderEvents.Moved(moved)),
    Committed: ($, committed) => $.emit(SliderEvents.Committed(committed)),
  },
  view: (h) => {
    const { label, value, min, max, blocked } = h.props;
    return h.div
      .class("slider")
      .attrs({
        role: "slider",
        tabindex: "0",
        "aria-label": label,
        "aria-valuemin": String(min),
        "aria-valuemax": String(max),
        "aria-valuenow": String(value),
        "aria-valuetext": String(value),
        "aria-disabled": blocked ? "true" : undefined,
      })
      .style({ "--at": String(share(h.props, value)) })
      .onMount(FollowSlider(h.props))
      .children(
        h.span.class("slider-track").children(h.span.class("slider-fill")),
        h.span.class("slider-thumb"),
      );
  },
});
