/**
 * Popups and dialogs as bottom sheets in a compact window.
 *
 * A component draws a `Menu`, `Select`, `Popover` or `Dialog` of `effect/ui/kit` with
 * the design's classes, `md-popup` and `md-dialog`, and `style.css` makes a sheet of it
 * in a window that {@link compact} matches. {@link layer} adds what styles can't: a sheet
 * follows a finger that pulls it down and closes when let go, and the system's Back
 * gesture closes a sheet instead of leaving the page. Both ask the component to close,
 * as Escape does, so one that refuses to stays open.
 *
 * @example
 * ```ts
 * import * as Sheets from "@mori/design/Sheets";
 *
 * BrowserHost.mount(App, props, root).pipe(
 *   Layer.provide(Sheets.layer(BrowserRouter.layer({ routes }))),
 * );
 * ```
 *
 * @module
 */
import { Effect, Layer, Stream } from "effect";
import { Router } from "effect/ui";
import * as BackStep from "./BackStep.ts";
import { compact } from "./Compact.ts";

/** A sheet that is open and not on its way out. */
const opened =
  ":is(.md-positioner:not([data-anchored]):popover-open > .md-popup, :popover-open .md-dialog):not([data-ending-style])";

/** The sheet on top: the one opened last, since each opens over the one before it. */
const top = () => [...document.querySelectorAll<HTMLElement>(opened)].at(-1);

/** Asks the component behind a sheet to close it. */
const dismiss = (sheet: HTMLElement) => {
  const focused = document.activeElement;
  const target = focused !== null && sheet.contains(focused) ? focused : sheet;
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
};

/** Whether content between `target` and the sheet is scrolled down, so a pull scrolls it. */
const scrolledIn = (sheet: HTMLElement, target: Element) => {
  for (let node: Element | null = target; node !== null; node = node.parentElement) {
    if (node.scrollTop > 0) {
      return true;
    }
    if (node === sheet) {
      return false;
    }
  }
  return false;
};

/** How far down a sheet a finger may grab it whatever its content does. */
const grip = 40;

/** The speed, in pixels per millisecond, at which a short pull closes a sheet. */
const flick = 0.5;

/** Lets a finger pull sheets down until `signal` aborts. */
const followFingers = (signal: AbortSignal) => {
  // WebKit forgets a signal made of two others, and its listeners stay for good, so a
  // pull has a signal of its own.
  let pull: AbortController | undefined;
  signal.addEventListener("abort", () => pull?.abort());
  // A sheet that left where a finger dropped it opens at its place the next time.
  document.addEventListener(
    "toggle",
    ({ newState }) => {
      if (newState === "closed") {
        for (const sheet of document.querySelectorAll<HTMLElement>(
          `:is(.md-popup, .md-dialog)[style*="--sheet-drag"]`,
        )) {
          sheet.style.removeProperty("--sheet-drag");
        }
      }
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "touchstart",
    (start) => {
      const [finger] = start.touches;
      if (
        start.touches.length !== 1 ||
        finger === undefined ||
        !globalThis.matchMedia(compact).matches
      ) {
        return;
      }
      const from = document.elementFromPoint(finger.clientX, finger.clientY);
      const sheet = from?.closest<HTMLElement>(opened) ?? null;
      if (
        from === null ||
        sheet === null ||
        from.closest("input, textarea, [data-swipe-ignore]") !== null
      ) {
        return;
      }
      const held = finger.clientY - sheet.getBoundingClientRect().top < grip;
      if (!held && scrolledIn(sheet, from)) {
        return;
      }
      const gesture = new AbortController();
      pull?.abort();
      pull = gesture;
      let pulling = false;
      // How far below its place the sheet is when the pull begins, as while it opens.
      let below = 0;
      let last = { y: finger.clientY, at: start.timeStamp, speed: 0 };
      const settle = () => {
        gesture.abort();
        delete sheet.dataset.dragging;
      };
      sheet.addEventListener(
        "touchmove",
        (move) => {
          const [now] = move.touches;
          if (now === undefined || move.touches.length !== 1) {
            sheet.style.removeProperty("--sheet-drag");
            return settle();
          }
          const y = now.clientY - finger.clientY;
          if (!pulling) {
            if (y <= Math.abs(now.clientX - finger.clientX)) {
              return y === 0 ? undefined : settle();
            }
            pulling = true;
            below = new DOMMatrixReadOnly(getComputedStyle(sheet).transform).m42;
            sheet.dataset.dragging = "";
          }
          move.preventDefault();
          const elapsed = Math.max(1, move.timeStamp - last.at);
          last = {
            y: now.clientY,
            at: move.timeStamp,
            speed: (now.clientY - last.y) / elapsed,
          };
          sheet.style.setProperty("--sheet-drag", `${Math.max(0, below + y)}px`);
        },
        { passive: false, signal: gesture.signal },
      );
      const release = (end: TouchEvent) => {
        settle();
        if (!pulling) {
          return;
        }
        const pulled = last.y - finger.clientY;
        const resting = end.timeStamp - last.at > 100;
        const closes =
          end.type === "touchend" &&
          (pulled > sheet.offsetHeight * 0.4 ||
            (!resting && last.speed > flick && pulled > 16));
        if (closes) {
          dismiss(sheet);
        }
        // The exit starts where the finger left the sheet. One that stays slides back.
        requestAnimationFrame(() => {
          if (sheet.dataset.endingStyle === undefined) {
            sheet.style.removeProperty("--sheet-drag");
          }
        });
      };
      sheet.addEventListener("touchend", release, { signal: gesture.signal });
      sheet.addEventListener("touchcancel", release, { signal: gesture.signal });
    },
    { capture: true, passive: true, signal },
  );
};

/**
 * Gives the sheets of the page a step in its history until `signal` aborts. The page
 * calls `arrive` for each `popstate`, before the router hears of it.
 */
const followBack = (router: Router.Router, signal: AbortSignal) => {
  let state = BackStep.none;
  const index = () => router.location().index;
  const reconcile = () => {
    const open = globalThis.matchMedia(compact).matches && top() !== undefined;
    const [next, action] = BackStep.follow(state, { open, index: index() });
    state = next;
    if (action === "push") {
      history.pushState(history.state, "");
    }
    if (action === "back") {
      history.back();
    }
  };
  const arrive = (event: PopStateEvent) => {
    const [next, arrival] = BackStep.arrive(state, {
      open: top() !== undefined,
      index: index(),
    });
    state = next;
    if (arrival === "navigated") {
      return;
    }
    // The router stays where it is, so it must not hear of the move.
    event.stopImmediatePropagation();
    if (arrival === "pass") {
      return history.back();
    }
    // The router may have replaced its address on the step, and the entry under it
    // still has the one before.
    const { url, hash } = router.location();
    if (location.pathname + location.search + location.hash !== url + hash) {
      history.replaceState(history.state, "", url + hash);
    }
    if (arrival === "close") {
      const sheet = top();
      if (sheet !== undefined) {
        dismiss(sheet);
      }
    }
    // A sheet that refused to close, or one below it, gets a step of its own.
    requestAnimationFrame(() => requestAnimationFrame(reconcile));
  };
  document.addEventListener("toggle", reconcile, { capture: true, signal });
  return { arrive, reconcile };
};

/**
 * Gives the page's sheets their gestures, with `router` as the browser's router.
 *
 * It takes the router's layer to listen for the browser's moves before the router does.
 * Chromium calls the `popstate` listeners of a window in the order they came, capturing
 * or not.
 */
export const layer = <A, E, R>(router: Layer.Layer<A | Router.Router, E, R>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const controller = new AbortController();
      const { signal } = controller;
      yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
      let arrive: ((event: PopStateEvent) => void) | undefined;
      globalThis.addEventListener("popstate", (event) => arrive?.(event), {
        capture: true,
        signal,
      });
      const gestures = Layer.effectDiscard(
        Effect.gen(function* () {
          const built = yield* Router.Router;
          followFingers(signal);
          const steps = followBack(built, signal);
          arrive = steps.arrive;
          // A page that goes takes its sheets with it, which no event reports, and Back
          // may have arrived on a step that a navigation left behind.
          yield* built.settled.pipe(
            Stream.runForEach(() => Effect.sync(steps.reconcile)),
            Effect.forkScoped,
          );
        }),
      );
      return gestures.pipe(Layer.provideMerge(router));
    }),
  );
