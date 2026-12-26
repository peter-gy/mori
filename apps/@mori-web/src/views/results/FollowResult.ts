/**
 * Lets a pointer and the keyboard take hold of a number or of a point in a chart.
 *
 * @module
 */
import { Component, Mount, UiSchema } from "effect/ui";
import { Effect, Schema, Stream } from "effect";
import { offerNow } from "../../components/offerNow.ts";

/** What a person does to a result. */
export const Gesture = UiSchema.TaggedEnum({
  /** They moved it to `target` and hold on. */
  Moved: { target: Schema.Finite },
  /** They let go of it. */
  Released: {},
  /** They want everything back as it was. */
  Escaped: {},
  /** They pressed it without moving it. */
  Pressed: {},
  /** They point at another point of the chart. */
  Spotted: { series: Schema.Number, point: Schema.Number },
});
export type Gesture = typeof Gesture.Type;

/** Rounds a step to 1, 2, or 5 times a power of ten. */
const niceStep = (raw: number) => {
  const power = 10 ** Math.floor(Math.log10(raw));
  const share = raw / power;

  return (share < 1.5 ? 1 : share < 3.5 ? 2 : share < 7.5 ? 5 : 10) * power;
};

/** A multiple of `step`, without the digits that a multiplication adds. */
const onStep = (value: number, step: number) =>
  Number((Math.round(value / step) * step).toPrecision(12));

/** How far one key press moves a result that shows `value`, in steps of `unit`. */
const keyStep = (value: number, unit: number) =>
  Math.max(unit, niceStep(Math.max(Math.abs(value), unit * 100) / 100));

const directions = new Map([
  ["ArrowUp", 1],
  ["ArrowDown", -1],
  ["PageUp", 10],
  ["PageDown", -10],
]);

/** How far a pointer goes before it moves the result, in CSS pixels. */
const slack = 4;

const NumberOptions = Schema.Struct({
  value: Schema.Finite,
  /** The distance between two numbers that the result can show. */
  unit: Schema.Finite,
  blocked: Schema.Boolean,
});

const PointOptions = Schema.Struct({
  value: Schema.NullOr(Schema.Finite),
  unit: Schema.Finite,
  blocked: Schema.Boolean,
  /** The drawing's size in its own coordinates. */
  width: Schema.Number,
  height: Schema.Number,
  /** The points of each series, or null for a gap. */
  points: Schema.Array(
    Schema.Array(Schema.NullOr(Schema.Struct({ x: Schema.Number, y: Schema.Number }))),
  ),
  axis: Schema.Struct({
    low: Schema.Number,
    high: Schema.Number,
    bottom: Schema.Number,
    top: Schema.Number,
  }),
  spot: Schema.Struct({ series: Schema.Number, point: Schema.Number }),
});

/** What the two ways to move a result share: the keys, and the end of a gesture. */
const listen = (
  element: HTMLElement,
  signal: AbortSignal,
  offer: (gesture: Gesture) => void,
  now: () => {
    readonly value: number | null;
    readonly unit: number;
    readonly blocked: boolean;
  },
) => {
  /** The pointer that holds the result, or null for a key. */
  let held: { readonly pointer: number | null; target: number | null } | null = null;
  const on = <K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ) => element.addEventListener(type, listener, { signal });
  const move = (target: number) => {
    if (held !== null && held.target !== target && Number.isFinite(target)) {
      held.target = target;
      element.dataset["dragging"] = "";
      offer(Gesture.Moved({ target }));
    }
  };
  const end = (gesture: Gesture) => {
    const had = held;

    held = null;
    delete element.dataset["dragging"];
    if (had !== null && had.target !== null) {
      offer(gesture);
    }
  };
  const lost = (event: PointerEvent) => {
    if (held?.pointer === event.pointerId) {
      end(Gesture.Escaped());
    }
  };

  on("pointercancel", lost);
  on("lostpointercapture", lost);
  // Tab can take the focus away in the middle of a drag, and Escape still ends it.
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && held !== null && event.target !== element) {
        event.preventDefault();
        event.stopPropagation();
        end(Gesture.Escaped());
      }
    },
    { signal, capture: true },
  );
  on("keydown", (event) => {
    const { value, unit, blocked } = now();
    const direction = directions.get(event.key);

    if (event.key === "Escape") {
      if (held === null) {
        // A number that was typed may still be looked for.
        offer(Gesture.Escaped());
      } else {
        event.preventDefault();
        event.stopPropagation();
        end(Gesture.Escaped());
      }

      return;
    }
    if (
      direction === undefined ||
      value === null ||
      blocked ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      (held !== null && held.pointer !== null)
    ) {
      return;
    }
    event.preventDefault();
    held ??= { pointer: null, target: null };
    const step = keyStep(value, unit) * (event.shiftKey ? 10 : 1);

    move(onStep((held.target ?? value) + direction * step, step));
  });
  const released = () => {
    if (held?.pointer === null) {
      end(Gesture.Released());
    }
  };
  on("keyup", released);
  on("blur", released);

  return {
    on,
    move,
    end,
    holds: (pointer: number) => held?.pointer === pointer,
    hold: (event: PointerEvent) => {
      element.setPointerCapture(event.pointerId);
      held = { pointer: event.pointerId, target: null };
    },
    isMoving: () => held !== null && held.target !== null,
    isHeld: () => held !== null,
  };
};

const lifetime = Effect.acquireRelease(
  Effect.sync(() => new AbortController()),
  (controller) => Effect.sync(() => controller.abort()),
);

/** A finger may rest on a result. A cell around it would open its menu. */
const keepTouch = (element: HTMLElement, signal: AbortSignal) =>
  element.addEventListener("touchstart", (event) => event.stopPropagation(), {
    signal,
    passive: true,
  });

/** Takes the focus with everything selected, so typing replaces the number. */
export const TakeField = Mount.make("TakeField", {}, (field: HTMLInputElement) =>
  Effect.gen(function* () {
    const number = field
      .closest(".result")
      ?.querySelector<HTMLElement>(".result-number");

    // Its menu is the browser's, for pasting. The cell around it has one of its own.
    field.addEventListener("contextmenu", (event) => event.stopPropagation());
    field.focus({ preventScroll: true });
    field.select();
    // The number takes the focus back, unless someone went on to something else.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (
          document.activeElement === null ||
          document.activeElement === document.body
        ) {
          number?.focus({ preventScroll: true });
        }
      }),
    );

    return Component.noop;
  }),
);

/** Moves a number sideways, by a share of itself for each pixel. */
export const FollowNumber = Mount.makeStream(
  "FollowNumber",
  { args: NumberOptions },
  (element: HTMLElement, initial, changes) =>
    Stream.callback<Gesture>(
      Effect.fnUntraced(function* (queue) {
        const { signal } = yield* lifetime;
        const offer = yield* offerNow(queue);
        let current = initial;
        let from = { x: 0, value: 0, step: 1 };
        /** Whether the pointer has moved the number since it was pressed. */
        let dragged = false;
        const hand = listen(element, signal, offer, () => current);

        keepTouch(element, signal);
        hand.on("pointerdown", (event) => {
          if (
            current.blocked ||
            hand.isHeld() ||
            !event.isPrimary ||
            event.button !== 0
          ) {
            return;
          }
          if (event.pointerType === "mouse") {
            // Or a second press in the same place selects the text, and WebKit drags that.
            event.preventDefault();
            element.focus({ preventScroll: true });
          }
          const { value, unit } = current;

          from = {
            x: event.clientX,
            value,
            step: Math.max(unit, niceStep(Math.max(Math.abs(value), unit * 100) / 400)),
          };
          dragged = false;
          hand.hold(event);
        });
        const follow = (event: PointerEvent) => {
          const off = event.clientX - from.x;

          if (
            hand.holds(event.pointerId) &&
            (hand.isMoving() || Math.abs(off) >= slack)
          ) {
            dragged = true;
            hand.move(onStep(from.value + off * from.step, from.step));
          }
        };

        hand.on("pointermove", follow);
        hand.on("pointerup", (event) => {
          if (hand.holds(event.pointerId)) {
            hand.end(Gesture.Released());
          }
        });
        // Not at the release: a tap still sends its mouse events after that, and they would
        // land on the field that opens there.
        hand.on("click", () => {
          if (!dragged && !current.blocked) {
            offer(Gesture.Pressed());
          }
        });
        hand.on("keydown", (event) => {
          if ((event.key === "Enter" || event.key === " ") && !current.blocked) {
            event.preventDefault();
            offer(Gesture.Pressed());
          }
        });
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            current = next;
          }),
        );
      }),
    ),
);

/** How near a pointer has to be to a point, in CSS pixels. */
const reach = { mouse: 28, touch: 36 } as const;

/**
 * Moves the point of a chart that a handle stands on. A mouse takes hold of the point it
 * is near. A finger picks one with a tap first, and scrolls the page everywhere else.
 */
export const FollowPoint = Mount.makeStream(
  "FollowPoint",
  { args: PointOptions },
  (handle: HTMLElement, initial, changes) =>
    Stream.callback<Gesture>(
      Effect.fnUntraced(function* (queue) {
        const { signal } = yield* lifetime;
        const offer = yield* offerNow(queue);
        const chart = handle.parentElement ?? handle;
        let current = initial;
        /** The axis as the gesture began, and from the pointer to the point. */
        let from = { axis: initial.axis, grip: 0, y: 0 };
        const hand = listen(handle, signal, offer, () => current);

        /** Where an event is, in the drawing's coordinates, and how large those are. */
        const place = (event: MouseEvent) => {
          const box = chart.getBoundingClientRect();
          const scale = current.width / Math.max(1, box.width);

          return {
            x: (event.clientX - box.left) * scale,
            y: (event.clientY - box.top) * scale,
            scale,
          };
        };
        const spot = (event: MouseEvent, within: number) => {
          const { x, y, scale } = place(event);
          let best: { series: number; point: number } | null = null;
          let least = within * scale;

          for (const [series, points] of current.points.entries()) {
            for (const [point, at] of points.entries()) {
              const off = at === null ? least : Math.hypot(at.x - x, at.y - y);

              if (off < least) {
                best = { series, point };
                least = off;
              }
            }
          }
          chart.toggleAttribute("data-spotted", best !== null);
          if (
            best !== null &&
            (best.series !== current.spot.series || best.point !== current.spot.point)
          ) {
            offer(Gesture.Spotted(best));
          }

          return best;
        };
        const start = (event: PointerEvent, { series, point } = current.spot) => {
          const at = current.points[series]?.[point];

          if (current.blocked || hand.isHeld() || at === undefined || at === null) {
            return;
          }
          from = { axis: current.axis, grip: at.y - place(event).y, y: event.clientY };
          hand.hold(event);
        };

        keepTouch(handle, signal);
        chart.addEventListener(
          "pointermove",
          (event) => {
            if (event.pointerType === "mouse" && !hand.isHeld() && !current.blocked) {
              spot(event, reach.mouse);
            }
          },
          { signal, passive: true },
        );
        chart.addEventListener(
          "pointerleave",
          () => {
            if (!hand.isHeld()) {
              delete chart.dataset["spotted"];
            }
          },
          { signal },
        );
        chart.addEventListener(
          "pointerdown",
          (event) => {
            const best =
              event.pointerType === "mouse" && event.button === 0 && !current.blocked
                ? spot(event, reach.mouse)
                : null;

            if (best !== null) {
              event.preventDefault();
              handle.focus({ preventScroll: true });
              start(event, best);
            }
          },
          { signal },
        );
        chart.addEventListener(
          "click",
          (event) => {
            if (!current.blocked && spot(event, reach.touch) !== null) {
              handle.focus({ preventScroll: true });
            }
          },
          { signal },
        );
        hand.on("pointerdown", (event) => {
          if (event.pointerType !== "mouse" && event.isPrimary) {
            start(event);
          }
        });
        const follow = (event: PointerEvent) => {
          if (!hand.holds(event.pointerId)) {
            return;
          }
          const { low, high, top, bottom } = from.axis;
          const y = place(event).y + from.grip;
          const step = niceStep((high - low) / 400);

          if (hand.isMoving() || Math.abs(event.clientY - from.y) >= slack) {
            hand.move(
              onStep(low + ((bottom - y) / (bottom - top)) * (high - low), step),
            );
          }
        };

        hand.on("pointermove", follow);
        hand.on("pointerup", (event) => {
          if (hand.holds(event.pointerId)) {
            hand.end(Gesture.Released());
          }
        });
        hand.on("keydown", (event) => {
          const { series, point } = current.spot;
          const to =
            event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          const points = current.points[series] ?? [];
          let next = point + to;

          while (points[next] === null) {
            next += to;
          }
          if (to !== 0 && !hand.isHeld() && points[next] !== undefined) {
            event.preventDefault();
            offer(Gesture.Spotted({ series, point: next }));
          }
        });
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            current = next;
          }),
        );
      }),
    ),
);
