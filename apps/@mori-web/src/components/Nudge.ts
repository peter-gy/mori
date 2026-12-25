/** The buttons beside a number, which step again and again while held down. @module */
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Effect, Schema, Stream } from "effect";
import { offerNow } from "./offerNow.ts";

/** How long a press rests before it repeats, and how long between two steps. */
const rest = 400;
const pace = 90;
/** The pace once the hold has taken a dozen steps. */
const fast = 40;

/**
 * Answers `step` for each step of a held press, and `end` when it lets go.
 *
 * A short press is the button's own click, which the caller handles. A press held long
 * enough to repeat clicks nothing, so its last step is where the value stays.
 */
const HoldToRepeat = Mount.makeStream(
  "HoldToRepeat",
  { args: { disabled: Schema.Boolean } },
  (button: HTMLElement, initial, changes) =>
    Stream.callback<"step" | "end">(
      Effect.fnUntraced(function* (queue) {
        const lifetime = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) => Effect.sync(() => controller.abort()),
        );
        const offer = yield* offerNow(queue);
        const { signal } = lifetime;
        let { disabled } = initial;
        let steps = 0;
        let pointer: number | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let swallow = false;

        const stop = () => {
          clearTimeout(timer);
          pointer = undefined;
          if (steps > 0) {
            steps = 0;
            offer("end");
          }
        };
        const repeat = () => {
          if (disabled) {
            stop();
            return;
          }
          steps += 1;
          swallow = true;
          offer("step");
          timer = setTimeout(repeat, steps < 12 ? pace : fast);
        };
        signal.addEventListener("abort", stop);
        button.addEventListener(
          "pointerdown",
          (event) => {
            swallow = false;
            if (!disabled && event.isPrimary && event.button === 0) {
              pointer = event.pointerId;
              timer = setTimeout(repeat, rest);
            }
          },
          { signal },
        );
        // The button may be disabled by then and hear nothing itself.
        for (const type of ["pointerup", "pointercancel"] as const) {
          window.addEventListener(
            type,
            (event) => {
              if (event.pointerId === pointer) {
                stop();
              }
            },
            { signal },
          );
        }
        window.addEventListener("blur", stop, { signal });
        // The app listens for clicks above the button, so this one has to be caught at
        // the window. A key's click has no detail and always counts.
        window.addEventListener(
          "click",
          (event) => {
            if (swallow && event.detail > 0 && event.composedPath().includes(button)) {
              swallow = false;
              event.stopImmediatePropagation();
            }
          },
          { signal, capture: true },
        );
        // A finger that rests steps on. A cell around the button would open its menu.
        button.addEventListener("touchstart", (event) => event.stopPropagation(), {
          signal,
          passive: true,
        });
        // A finger that rests would open the browser's menu.
        button.addEventListener(
          "contextmenu",
          (event) => {
            if (pointer !== undefined) {
              event.preventDefault();
            }
          },
          { signal },
        );
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            disabled = next.disabled;
          }),
        );
      }),
    ),
);

export const NudgeEvents = UiSchema.TaggedEnum({
  /** A click, from a pointer or a key. */
  Pressed: {},
  /** Another step of a press that is held down. */
  Held: {},
  /** The held press let go. */
  Released: {},
});

/** A button that raises a number, or lowers it for a `direction` of -1. */
export const Nudge = Html.component({
  name: "Nudge",
  props: Schema.Struct({
    /** What the number is called. */
    label: Schema.String,
    direction: Schema.Literals([1, -1]),
    disabled: Schema.Boolean,
  }),
  model: Schema.Null,
  message: NudgeEvents,
  events: NudgeEvents,
}).make({
  init: () => null,
  update: {
    Pressed: ($) => $.emit(NudgeEvents.Pressed()),
    Held: ($) => $.emit(NudgeEvents.Held()),
    Released: ($) => $.emit(NudgeEvents.Released()),
  },
  view: (h) => {
    const { label, direction, disabled } = h.props;
    return h.button
      .class("nudge")
      .attrs({
        type: "button",
        "aria-label": (direction === 1 ? "Increase " : "Decrease ") + label,
      })
      .disabled(disabled)
      .on("click", NudgeEvents.Pressed())
      .onMount(
        HoldToRepeat({ disabled }).pipe(
          Mount.map((step) =>
            step === "step" ? NudgeEvents.Held() : NudgeEvents.Released(),
          ),
        ),
      )
      .children(direction === 1 ? "+" : "−");
  },
});
