/**
 * Bars that make room while a person reads.
 *
 * In a compact window the header and the view bar lie over the view, which has padding
 * of their height. {@link SlideBars} marks the workspace with `data-bars="away"` while
 * a person scrolls its view down, and the styles move the bars out with a transform, so
 * the content stays where it is.
 *
 * They are away for as long as that view is there to be scrolled back. A view that opens
 * has them in place, also when the page scrolls it to a cell or to where it was left.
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

/** Where a pane is, and where its content's edges are. */
const extentOf = (pane: Element): Extent => ({
  top: pane.scrollTop,
  height: pane.scrollHeight,
  visible: pane.clientHeight,
});

/** Slides the bars of the workspace it is mounted on. */
export const SlideBars = Mount.make("SlideBars", {}, (node: HTMLElement) =>
  Effect.gen(function* () {
    /** The view scrolled last, and how far a person has read it. */
    let last: { readonly pane: Element; readonly reading: Reading } | null = null;
    /** The view a person last touched, wheeled or pressed a key in. */
    let handled: Element | undefined;

    const show = (away: boolean) => {
      if (away === (node.dataset.bars === "away")) {
        return;
      }
      if (away) {
        node.dataset.bars = "away";
      } else {
        delete node.dataset.bars;
      }
      watch(away);
    };
    const bringBack = () => {
      if (last !== null) {
        last = { ...last, reading: { ...last.reading, run: 0, away: false } };
      }
      show(false);
    };
    // A view that left, or whose content now fits, can't be scrolled to bring the bars
    // back. An element that leaves the page changes its size to nothing.
    const resized = new ResizeObserver(() => {
      if (last === null || !last.pane.isConnected) {
        bringBack();
        return;
      }
      const { pane } = last;
      last = { pane, reading: scrolled(last.reading, extentOf(pane)) };
      show(last.reading.away);
    });
    const watch = (away: boolean) => {
      resized.disconnect();
      if (away && last !== null) {
        for (const element of [last.pane, ...last.pane.children]) {
          resized.observe(element);
        }
      }
    };

    const paneOf = (event: Event) => {
      const path = event.composedPath();
      return [...node.querySelectorAll(".pane-body")].find((pane) =>
        path.includes(pane),
      );
    };
    const onHand = (event: Event) => {
      handled = paneOf(event) ?? handled;
    };
    // An output's frame keeps its events to itself and marks its node for a pointer.
    const marked = new MutationObserver((marks) => {
      handled =
        [...node.querySelectorAll(".pane-body")].find((pane) =>
          marks.some(({ target }) => pane.contains(target)),
        ) ?? handled;
    });
    marked.observe(node, { subtree: true, attributeFilter: ["data-pointer"] });
    const onScroll = (event: Event) => {
      const pane = paneOf(event);
      if (pane === undefined || event.target !== pane) {
        return;
      }
      const extent = extentOf(pane);
      const before = last?.pane === pane ? last.reading : start;
      const reading = scrolled(
        handled === pane ? before : { ...before, top: extent.top, run: 0 },
        extent,
      );
      last = { pane, reading };
      if (reading.away !== before.away) {
        show(reading.away);
      }
    };
    // Someone who moves through the bars with a keyboard has to see them.
    const onFocus = () => {
      if (node.querySelector(":is(.ws-bar, .view-bar):focus-within") !== null) {
        bringBack();
      }
    };
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    for (const type of ["pointerdown", "wheel", "keydown"]) {
      node.addEventListener(type, onHand, options);
    }
    node.addEventListener("scroll", onScroll, options);
    node.addEventListener("focusin", onFocus, options);
    // Whoever stops typing goes on to the header or another view.
    node.addEventListener("focusout", bringBack, options);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        controller.abort();
        resized.disconnect();
        marked.disconnect();
      }),
    );
    return Component.noop;
  }),
);
