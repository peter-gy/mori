/** Keeps the field someone types in above the on-screen keyboard. @module */
import { Effect } from "effect";

/**
 * Scrolls the focused field of `pane` into view when the pane gets lower, as it does once
 * the keyboard rises, until the scope closes. The pane's `scroll-padding` keeps the field
 * clear of the bars.
 *
 * The code editor is left alone, since it is as high as its code and only the line with
 * the caret has to show.
 */
export const keepField = (pane: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      let height = pane.clientHeight;
      const resized = new ResizeObserver(() => {
        const lower = pane.clientHeight < height;
        height = pane.clientHeight;
        if (lower) {
          pane
            .querySelector(":is(input, textarea, select):focus:not(.md-code-input)")
            ?.scrollIntoView({ block: "nearest", behavior: "instant" });
        }
      });
      resized.observe(pane);
      return resized;
    }),
    (resized) => Effect.sync(() => resized.disconnect()),
  );
