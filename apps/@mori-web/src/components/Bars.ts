/**
 * Bars that make room while a person reads.
 *
 * In a compact window the header and the view bar lie over the view, which has padding
 * of their height. {@link SlideBars} marks the workspace with `data-bars="away"` while
 * its view scrolls down, and the styles move the bars out with a transform, so the
 * content stays where it is.
 *
 * @module
 */
import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

/** What a scroll leaves behind for the next one. */
export interface Reading {
  /** Where the view was scrolled to. */
  readonly top: number;
  /** How far it has moved in its present direction, downward positive. */
  readonly run: number;
  readonly away: boolean;
}

/** Where a view starts, with its bars in place. */
export const start: Reading = { top: 0, run: 0, away: false };

/** How far a finger moves before the bars go, and before they come back. */
const slack = { down: 24, up: 12 };

/** Where the content's edges are, which bars must not cover. */
interface Extent {
  readonly top: number;
  readonly height: number;
  readonly visible: number;
}

/**
 * Whether the bars are away after a scroll to `extent.top`.
 *
 * They stay within a bar's height of either end, and through the bounce past it, since
 * the view's padding would show in their place.
 */
export const scrolled = (last: Reading, { top, height, visible }: Extent): Reading => {
  const move = top - last.top;
  const run = Math.sign(move) === Math.sign(last.run) ? last.run + move : move;
  const edge = 56;
  if (top <= edge || top + visible >= height - edge) {
    return { top, run: 0, away: false };
  }
  return {
    top,
    run,
    away: run > slack.down ? true : run < -slack.up ? false : last.away,
  };
};

/** Slides the bars of the workspace it is mounted on. */
export const SlideBars = Mount.make("SlideBars", {}, (node: HTMLElement) =>
  Effect.gen(function* () {
    /** The view scrolled last, and how far a person has read it. */
    let last: { readonly pane: Element; readonly reading: Reading } | null = null;
    const show = (away: boolean) => {
      if (away) {
        node.dataset.bars = "away";
      } else {
        delete node.dataset.bars;
      }
    };
    const onScroll = ({ target }: Event) => {
      const pane = [...node.querySelectorAll(".pane-body")].find(
        (body) => body === target,
      );
      if (pane === undefined) {
        return;
      }
      const before = last?.pane === pane ? last.reading : start;
      const reading = scrolled(before, {
        top: pane.scrollTop,
        height: pane.scrollHeight,
        visible: pane.clientHeight,
      });
      last = { pane, reading };
      if (reading.away !== before.away) {
        show(reading.away);
      }
    };
    const bringBack = () => {
      if (last !== null) {
        last = { ...last, reading: { ...last.reading, run: 0, away: false } };
      }
      show(false);
    };
    // Someone who moves through the bars with a keyboard has to see them.
    const onFocus = () => {
      if (node.querySelector(":is(.ws-bar, .view-bar):focus-within") !== null) {
        bringBack();
      }
    };
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    node.addEventListener("scroll", onScroll, options);
    node.addEventListener("focusin", onFocus, options);
    // Whoever stops typing goes on to the header or another view.
    node.addEventListener("focusout", bringBack, options);
    yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
    return Component.noop;
  }),
);
